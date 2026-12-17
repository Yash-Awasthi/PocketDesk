package com.yasha.pocketdesk

import android.content.Context
import computer.iroh.Connection
import computer.iroh.Endpoint
import computer.iroh.EndpointOptions
import computer.iroh.EndpointTicket
import computer.iroh.RecvStream
import computer.iroh.RelayMode
import computer.iroh.SecretKey
import computer.iroh.presetMinimal
import computer.iroh.presetN0
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Off-LAN transport over iroh: the phone dials the PC by the key in its pairing ticket, over a
 * hole-punched direct QUIC path or an end-to-end encrypted relay.
 */
class IrohLink(
    private val ticket: String,
    private val onText: (String) -> Unit,
    private val onVideo: (ByteArray) -> Unit,
    /** Called once. The code is the daemon's close code (4xxx = refused) when it sent one. */
    private val onClosed: (code: Int?, reason: String) -> Unit,
    /** The selected path every few seconds, e.g. "direct 42 ms" or "relayed 80 ms". */
    private val onPath: (String) -> Unit = {},
) {
    // Any loop failing (a timed-out connection throws from every pending call) ends the link and
    // hands over to the reconnect; uncaught, it would kill the whole app.
    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob() +
        kotlinx.coroutines.CoroutineExceptionHandler { _, t -> finish(null, t.message ?: "connection lost") })
    private val outbox = Channel<ByteArray>(Channel.UNLIMITED)
    private val closed = AtomicBoolean(false)
    @Volatile private var conn: Connection? = null

    fun start(onOpen: () -> Unit) {
        scope.launch {
            try {
                val addr = EndpointTicket.fromString(ticket).endpointAddr()
                // An unreachable PC or dead network never fails on its own; the timeout hands over to the reconnect.
                val c = kotlinx.coroutines.withTimeout(CONNECT_TIMEOUT_MS) { Node.endpoint(addr.relayUrl()).connect(addr, ALPN) }
                conn = c
                val bi = c.openBi()
                val send = bi.send()
                scope.launch {
                    for (first in outbox) {
                        val msgs = ArrayList<ByteArray>()
                        msgs.add(first)
                        while (true) {
                            val next = outbox.tryReceive().getOrNull() ?: break
                            msgs.add(next)
                        }
                        send.writeAll(packFrames(msgs))
                    }
                }
                scope.launch { acceptVideo(c) }
                scope.launch {
                    while (true) {
                        c.paths().firstOrNull { it.isSelected }?.let { onPath("${if (it.isRelay) "relayed" else "direct"} ${it.rttMs} ms") }
                        kotlinx.coroutines.delay(3000)
                    }
                }
                scope.launch {
                    val reason = runCatching { c.closed() }.getOrDefault("")
                    finish(Regex("\\b(4\\d{3})\\b").find(reason)?.value?.toInt(), reason)
                }
                onOpen()
                val recv = FrameReader(bi.recv(), MAX_MESSAGE)
                // Control is UTF-8 JSON (starts with '{'); a leading byte 3 marks an audio packet instead.
                while (true) {
                    val m = recv.readFrame() ?: throw java.io.EOFException("stream closed")
                    if (m.isNotEmpty() && m[0].toInt() == 3) onVideo(m) else onText(String(m, Charsets.UTF_8))
                }
            } catch (t: Throwable) {
                finish(null, t.message ?: "connection failed")
            }
        }
    }

    fun send(text: String): Boolean = !closed.get() && outbox.trySend(text.toByteArray(Charsets.UTF_8)).isSuccess

    /** One unreliable input datagram, when the connection is up and the message fits its datagram limit. */
    fun sendDatagram(data: ByteArray): Boolean {
        if (closed.get()) return false
        val c = conn ?: return false
        val max = runCatching { c.maxDatagramSize()?.toLong() }.getOrNull() ?: return false
        if (max <= 0 || data.size.toLong() > max) return false
        return runCatching { c.sendDatagram(data); true }.getOrDefault(false)
    }

    private val uploads = Channel<ByteArray>(Channel.UNLIMITED)
    private var uploading = false
    /** Video bytes queued but not yet written, so a slow link can skip to the next keyframe. */
    val uploadBacklog = java.util.concurrent.atomic.AtomicLong()

    /**
     * One phone-screen packet [slot * 4 + kind, ...annexB] to the PC, the way the daemon sends its
     * desktop: per slot, a keyframe opens a new uni stream (u32 GOP number, then the held config),...
     */
    fun sendVideo(pkt: ByteArray): Boolean {
        if (closed.get()) return false
        if (!uploading) {
            uploading = true
            scope.launch {
                var gop = 0
                val configs = HashMap<Int, ByteArray>()
                val streams = HashMap<Int, computer.iroh.SendStream>()
                for (first in uploads) {
                    val batch = ArrayList<ByteArray>()
                    batch.add(first)
                    uploadBacklog.addAndGet(-first.size.toLong())
                    while (true) {
                        val next = uploads.tryReceive().getOrNull() ?: break
                        batch.add(next)
                        uploadBacklog.addAndGet(-next.size.toLong())
                    }
                    val pending = HashMap<Int, ByteArrayOutputStream>()
                    val strict = HashSet<Int>()
                    suspend fun flush(slot: Int) {
                        val out = pending.remove(slot) ?: return
                        val s = streams[slot] ?: return
                        val bytes = out.toByteArray()
                        if (slot in strict) s.writeAll(bytes) else runCatching { s.writeAll(bytes) }
                    }
                    for (p in batch) {
                        val slot = p[0].toInt() shr 2
                        when (p[0].toInt() and 3) {
                            0 -> configs[slot] = p
                            1 -> {
                                if (slot in pending) flush(slot)
                                strict.remove(slot)
                                // Finished, then its native handle freed: a keyframe a second would otherwise leak one each.
                                streams.remove(slot)?.let { old -> runCatching { old.finish() }; runCatching { old.close() } }
                                conn?.openUni()?.also { s ->
                                    val out = ByteArrayOutputStream()
                                    appendU32(out, ++gop)
                                    configs[slot]?.let { appendFrame(out, it) }
                                    appendFrame(out, p)
                                    pending[slot] = out
                                    strict.add(slot)
                                    streams[slot] = s
                                }
                            }
                            else -> if (slot in streams) {
                                appendFrame(pending.getOrPut(slot) { ByteArrayOutputStream() }, p)
                            }
                        }
                    }
                    for (slot in pending.keys.toList()) flush(slot)
                }
            }
        }
        return uploads.trySend(pkt).isSuccess.also { if (it) uploadBacklog.addAndGet(pkt.size.toLong()) }
    }

    fun close() {
        if (!closed.compareAndSet(false, true)) return
        runCatching { conn?.close(1000L, "bye".toByteArray()) }
        outbox.close()
        uploads.close()
        scope.cancel()
    }

    /** GOP and packet count read so far; the daemon turns it into the real delay behind QUIC and relay buffers. */
    @Volatile private var progress = 0L to 0L

    private suspend fun acceptVideo(c: Connection) {
        var current: Pair<RecvStream, Job>? = null
        val lock = Mutex()
        scope.launch {
            var sent = progress
            while (true) {
                kotlinx.coroutines.delay(250)
                val p = progress
                if (p != sent && p.first > 0) { send("""{"type":"video_ack","g":${p.first},"f":${p.second}}"""); sent = p }
            }
        }
        while (true) {
            val s = c.acceptUni()
            scope.launch {
                try {
                    val reader = FrameReader(s, MAX_MESSAGE)
                    val gop = java.nio.ByteBuffer.wrap(reader.readBytes(4)).int.toLong() and 0xffffffffL
                    if (gop != 0L) {
                        val job = coroutineContext[Job]!!
                        lock.withLock {
                            current?.let { (old, oldJob) -> oldJob.cancel(); runCatching { old.stop(0uL) } }
                            current = s to job
                        }
                        progress = gop to 0L
                        var n = 0L
                        while (true) {
                            val m = reader.readFrame() ?: break
                            onVideo(m)
                            progress = gop to ++n
                        }
                    } else {
                        // 0 is the long-lived audio stream; it never replaces the active GOP stream or video progress.
                        while (true) {
                            val m = reader.readFrame() ?: break
                            onVideo(m)
                        }
                    }
                } catch (_: Throwable) {
                } finally {
                    // One stream per GOP, about one a second: the native handle is freed here, not left to a GC
                    // that rarely runs, or a long session piles up streams until the phone runs out of memory.
                    runCatching { s.close() }
                }
            }
        }
    }

    private fun finish(code: Int?, reason: String) {
        if (!closed.compareAndSet(false, true)) return
        outbox.close()
        scope.cancel()
        onClosed(code, reason)
    }

    /** Endpoints share one persisted secret, so the PC always sees the same device key. */
    object Node {
        private val eps = HashMap<String, Endpoint>()
        private val lock = Mutex()
        private lateinit var prefs: android.content.SharedPreferences

        // Read on first dial, on the IO thread: Keystore and native key generation stay off app start.
        private val key: ByteArray by lazy {
            Vault.get(prefs, "iroh_key")?.let { java.util.Base64.getDecoder().decode(it) } ?: SecretKey.generate().toBytes().also {
                Vault.put(prefs, "iroh_key", java.util.Base64.getEncoder().encodeToString(it))
            }
        }

        fun init(context: Context) {
            prefs = context.getSharedPreferences("pocketdesk", Context.MODE_PRIVATE)
            computer.iroh.IrohAndroid.installAndroidContext(context)
        }

        @Volatile private var stale = false

        /** Android denies iroh the netlink socket it watches interfaces with, so a network change is told to it. */
        fun networkChanged() { stale = true }

        suspend fun endpoint(relay: String?): Endpoint = lock.withLock {
            if (stale) {
                stale = false
                eps.values.forEach { runCatching { it.shutdown() } }
                eps.clear()
            }
            val k = relay ?: ""
            eps[k] ?: Endpoint.bind(
                // n0's relays come with its address lookup, which follows the PC across relay changes.
                if (relay == null || ".n0.iroh.link" in relay) EndpointOptions(preset = presetN0(), secretKey = key, alpns = listOf(ALPN))
                else EndpointOptions(preset = presetMinimal(), secretKey = key, alpns = listOf(ALPN), relayMode = RelayMode.customFromUrls(listOf(relay))),
            ).also { eps[k] = it }
        }
    }

    companion object {
        val ALPN = "pocketdesk/1".toByteArray()
        private const val MAX_MESSAGE = 8 shl 20
        private const val CONNECT_TIMEOUT_MS = 15_000L
    }
}

private const val READ_CHUNK = 64 * 1024

private fun appendU32(out: ByteArrayOutputStream, v: Int) {
    out.write(v ushr 24)
    out.write(v ushr 16)
    out.write(v ushr 8)
    out.write(v)
}

private fun appendFrame(out: ByteArrayOutputStream, msg: ByteArray) {
    appendU32(out, msg.size)
    out.write(msg)
}

private fun packFrames(msgs: List<ByteArray>): ByteArray {
    var size = 0
    for (m in msgs) size += 4 + m.size
    val out = ByteArrayOutputStream(size)
    for (m in msgs) appendFrame(out, m)
    return out.toByteArray()
}

/** Length-prefixed frames read in large chunks instead of one native read per field. */
private class FrameReader(private val stream: RecvStream, private val max: Int) {
    private val buf = ByteArray(READ_CHUNK)
    private var start = 0
    private var end = 0

    private suspend fun fill(): Boolean {
        if (start == end) {
            start = 0
            end = 0
        } else if (end == buf.size) {
            buf.copyInto(buf, 0, start, end)
            end -= start
            start = 0
        }
        val space = buf.size - end
        if (space <= 0) return false
        val data = stream.read(space.toUInt())
        if (data.isEmpty()) return false
        data.copyInto(buf, end)
        end += data.size
        return true
    }

    private suspend fun readInto(out: ByteArray, offset: Int, length: Int) {
        var got = 0
        while (got < length) {
            if (start == end && !fill()) throw java.io.EOFException("stream ended mid-frame")
            val n = minOf(end - start, length - got)
            buf.copyInto(out, offset + got, start, start + n)
            start += n
            got += n
        }
    }

    suspend fun readBytes(n: Int): ByteArray {
        val out = ByteArray(n)
        readInto(out, 0, n)
        return out
    }

    private fun readLength(): Int =
        ((buf[start].toInt() and 0xff) shl 24) or
            ((buf[start + 1].toInt() and 0xff) shl 16) or
            ((buf[start + 2].toInt() and 0xff) shl 8) or
            (buf[start + 3].toInt() and 0xff)

    /** Reads one frame, or null at a clean end of stream. Oversized frames throw before buffering. */
    suspend fun readFrame(): ByteArray? {
        while (end - start < 4) {
            if (!fill()) {
                if (end == start) return null
                throw java.io.EOFException("stream ended mid-frame")
            }
        }
        val len = readLength()
        require(len in 0..max) { "bad message length $len" }
        start += 4
        val out = ByteArray(len)
        readInto(out, 0, len)
        if (start == end) {
            start = 0
            end = 0
        }
        return out
    }
}
