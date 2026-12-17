package com.yasha.pocketdesk

import java.io.ByteArrayOutputStream

/** u32 big-endian length-prefixed frames, as both sides of the iroh link write them. */
internal fun appendU32(out: ByteArrayOutputStream, v: Int) {
    out.write(v ushr 24)
    out.write(v ushr 16)
    out.write(v ushr 8)
    out.write(v)
}

internal fun appendFrame(out: ByteArrayOutputStream, msg: ByteArray) {
    appendU32(out, msg.size)
    out.write(msg)
}

internal fun packFrames(msgs: List<ByteArray>): ByteArray {
    var size = 0
    for (m in msgs) size += 4 + m.size
    val out = ByteArrayOutputStream(size)
    for (m in msgs) appendFrame(out, m)
    return out.toByteArray()
}

/**
 * Length-prefixed frames read in large chunks instead of one native read per field. [read] returns up to
 * n bytes (empty at end of stream); [readExact] returns exactly n or throws.
 */
internal class FrameReader(
    private val max: Int,
    private val read: suspend (Int) -> ByteArray,
    private val readExact: suspend (Int) -> ByteArray,
    chunk: Int = 64 * 1024,
) {
    private val buf = ByteArray(chunk)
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
        val data = read(space)
        if (data.isEmpty()) return false
        data.copyInto(buf, end)
        end += data.size
        return true
    }

    private suspend fun readInto(out: ByteArray, offset: Int, length: Int) {
        var got = 0
        while (got < length) {
            // A keyframe larger than the buffer would take one read per chunk; read its tail in one call.
            if (start == end && length - got >= buf.size) {
                readExact(length - got).copyInto(out, offset + got)
                return
            }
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
