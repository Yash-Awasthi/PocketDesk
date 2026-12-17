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
    @Volatile private var maxDatagram = -1L
    @Volatile private var lease: Node.Lease? = null

    fun start(onOpen: () -> Unit) {
        scope.launch {
            try {
                val addr = EndpointTicket.fromString(ticket).endpointAddr()
                // An unreachable PC or dead network never fails on its own; the timeout hands over to the reconnect.
                val epLease = Node.acquire(addr.relayUrl())
                val accepted = synchronized(this@IrohLink) {
                    if (closed.get()) false else { lease = epLease; true }
                }
                if (!accepted) {
                    epLease.release()
                    return@launch
                }
                val c = kotlinx.coroutines.withTimeout(CONNECT_TIMEOUT_MS) { epLease.endpoint.connect(addr, ALPN) }
                conn = c
                maxDatagram = -1L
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
                        runCatching {
                            c.paths().firstOrNull { it.isSelected }?.let { onPath("${if (it.isRelay) "relayed" else "direct"} ${it.rttMs} ms") }
                        }
                        kotlinx.coroutines.delay(3000)
                    }
                }
                scope.launch {
                    val reason = runCatching { c.closed() }.getOrDefault("")
                    finish(Regex("\\b(4\\d{3})\\b").find(reason)?.value?.toInt(), reason)
                }
                onOpen()
                val r = bi.recv()
                val recv = FrameReader(MAX_MESSAGE, { n -> r.read(n.toUInt()) }, { n -> r.readExact(n.toUInt()) })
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
        if (maxDatagram < 0) maxDatagram = runCatching { c.maxDatagramSize()?.toLong() }.getOrNull() ?: 0L
        val max = maxDatagram
        if (max <= 0 || data.size.toLong() > max) return false
        val ok = runCatching { c.sendDatagram(data); true }.getOrDefault(false)
        if (!ok) maxDatagram = -1L
        return ok
    }

    private val uploads = Channel<ByteArray>(Channel.UNLIMITED)
    private val uploading = AtomicBoolean(false)
    /** Video bytes queued but not yet written, so a slow link can skip to the next keyframe. */
    val uploadBacklog = java.util.concurrent.atomic.AtomicLong()

    /**
     * One phone-screen packet [slot * 4 + kind, ...annexB] to the PC, the way the daemon sends its
     * desktop: per slot, a keyframe opens a new uni stream (u32 GOP number, then the held config),...
     */
    fun sendVideo(pkt: ByteArray): Boolean {
        if (closed.get()) return false
        if (uploading.compareAndSet(false, true)) {
            scope.launch {
                var gop = 0
                val configs = HashMap<Int, ByteArray>()
                val streams = HashMap<Int, computer.iroh.SendStream>()
                try {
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
                } finally {
                    for (s in streams.values) {
                        runCatching { s.finish() }
                        runCatching { s.close() }
                    }
                    uploading.set(false)
                }
            }
        }
        return uploads.trySend(pkt).isSuccess.also { if (it) uploadBacklog.addAndGet(pkt.size.toLong()) }
    }

    private fun releaseLease() {
        val l = synchronized(this) {
            val x = lease
            lease = null
            x
        }
        l?.release()
    }

    fun close() {
        if (!closed.compareAndSet(false, true)) return
        runCatching { conn?.close(1000L, "bye".toByteArray()) }
        releaseLease()
        outbox.close()
        uploads.close()
        scope.cancel()
    }

    /** GOP and packet count read so far; the daemon turns it into the real delay behind QUIC and relay buffers. */
    @Volatile private var progress = 0L to 0L

    private suspend fun acceptVideo(c: Connection) {
        var current: Pair<RecvStream, Job>? = null
        var currentGop = 0L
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
                    val reader = FrameReader(MAX_MESSAGE, { n -> s.read(n.toUInt()) }, { n -> s.readExact(n.toUInt()) })
                    val gop = java.nio.ByteBuffer.wrap(reader.readBytes(4)).int.toLong() and 0xffffffffL
                    if (gop != 0L) {
                        val job = coroutineContext[Job]!!
                        val newest = lock.withLock {
                            // Newer GOP streams have higher priority, so an older header can arrive second; it must not win.
                            if (gop <= currentGop) return@withLock false
                            current?.let { (old, oldJob) -> oldJob.cancel(); runCatching { old.stop(0uL) } }
                            current = s to job
                            currentGop = gop
                            true
                        }
                        if (!newest) { runCatching { s.stop(0uL) }; return@launch }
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
        runCatching { conn?.close(1006L, reason.take(80).toByteArray()) }
        releaseLease()
        outbox.close()
        uploads.close()
        scope.cancel()
        onClosed(code, reason)
    }

    /** Endpoints share one persisted secret, so the PC always sees the same device key. */
    object Node {
        internal class Entry(val endpoint: Endpoint, var refs: Int = 0, var stale: Boolean = false)
        class Lease internal constructor(
            val endpoint: Endpoint,
            private val node: Node,
            private val entry: Entry,
        ) {
            private val released = AtomicBoolean(false)
            fun release() {
                if (released.compareAndSet(false, true)) node.release(entry)
            }
        }

        private val eps = HashMap<String, Entry>()
        private val lock = Mutex()
        private val nodeScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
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

        suspend fun acquire(relay: String?): Lease = lock.withLock {
            if (stale) {
                stale = false
                for (k in eps.keys.toList()) {
                    val e = eps.remove(k) ?: continue
                    e.stale = true
                    if (e.refs <= 0) runCatching { e.endpoint.shutdown() }
                }
            }
            val k = relay ?: ""
            val e = eps[k] ?: Entry(
                Endpoint.bind(
                    // n0's relays come with its address lookup, which follows the PC across relay changes.
                    if (relay == null || ".n0.iroh.link" in relay) EndpointOptions(preset = presetN0(), secretKey = key, alpns = listOf(ALPN))
                    else EndpointOptions(preset = presetMinimal(), secretKey = key, alpns = listOf(ALPN), relayMode = RelayMode.customFromUrls(listOf(relay))),
                ),
            ).also { eps[k] = it }
            e.refs++
            Lease(e.endpoint, this, e)
        }

        private fun release(entry: Entry) {
            nodeScope.launch {
                var shutdown = false
                lock.withLock {
                    entry.refs = (entry.refs - 1).coerceAtLeast(0)
                    if (entry.refs == 0 && entry.stale) shutdown = true
                }
                if (shutdown) runCatching { entry.endpoint.shutdown() }
            }
        }
    }

    companion object {
        val ALPN = "pocketdesk/1".toByteArray()
        private const val MAX_MESSAGE = 8 shl 20
        private const val CONNECT_TIMEOUT_MS = 15_000L
    }
}
