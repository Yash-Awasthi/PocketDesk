package com.yasha.pocketdesk

import android.content.Context
import java.util.concurrent.atomic.AtomicLong

/** The JVM actual of the iroh link layer. */
class IrohLink(
    private val ticket: String,
    private val onText: (String) -> Unit,
    private val onVideo: (ByteArray) -> Unit,
    private val onClosed: (code: Int?, reason: String) -> Unit,
    private val onPath: (String) -> Unit = {},
) {
    /** Bytes queued but not yet written; always zero without a transport. */
    val uploadBacklog = AtomicLong()

    private val closed = java.util.concurrent.atomic.AtomicBoolean(false)

    fun start(onOpen: () -> Unit) {
        // No endpoint on the JVM. Report the close so the reconnect policy sees a normal
        // offline failure instead of a link that silently never opens.
        if (closed.compareAndSet(false, true)) onClosed(null, "iroh is not available on the JVM test runtime")
    }

    fun send(text: String): Boolean = false

    fun sendDatagram(data: ByteArray): Boolean = false

    fun sendVideo(pkt: ByteArray): Boolean = false

    fun close() {
        closed.set(true)
    }

    object Node {
        fun init(context: Context) = Unit

        fun networkChanged() = Unit
    }
}
