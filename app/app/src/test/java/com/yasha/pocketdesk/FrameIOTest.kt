package com.yasha.pocketdesk

import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows

class FrameIOTest {

    /** A stream that hands out [chunks]-sized reads; readExact counts its calls. */
    private class Fake(private val bytes: ByteArray, private val chunks: IntArray) {
        var pos = 0
        var i = 0
        var exactCalls = 0
        fun read(limit: Int): ByteArray {
            val n = minOf(limit, chunks[i++ % chunks.size], bytes.size - pos)
            return bytes.copyOfRange(pos, pos + n).also { pos += n }
        }
        fun readExact(n: Int): ByteArray {
            exactCalls++
            if (bytes.size - pos < n) throw java.io.EOFException()
            return bytes.copyOfRange(pos, pos + n).also { pos += n }
        }
    }

    private fun reader(f: Fake, max: Int = 1 shl 20, chunk: Int = 16) =
        FrameReader(max, { f.read(it) }, { f.readExact(it) }, chunk)

    private fun frames(vararg s: String) = packFrames(s.map { it.toByteArray() })

    @Test
    fun `frames split across reads or packed into one read come out whole`() = runBlocking {
        for (chunks in listOf(intArrayOf(1), intArrayOf(3), intArrayOf(5, 2), intArrayOf(1000))) {
            val r = reader(Fake(frames("a", "hello", "", "xyz"), chunks))
            val got = generateSequence { runBlocking { r.readFrame() } }.map { String(it) }.toList()
            assertEquals(listOf("a", "hello", "", "xyz"), got, chunks.joinToString())
        }
    }

    @Test
    fun `a frame larger than the buffer reads its tail in one call`() = runBlocking {
        val big = ByteArray(100) { 9 }
        val f = Fake(packFrames(listOf(big, "after".toByteArray())), intArrayOf(4))
        val r = reader(f)
        assertArrayEquals(big, r.readFrame())
        assertEquals(1, f.exactCalls)
        assertEquals("after", String(r.readFrame()!!))
    }

    @Test
    fun `the stream ending mid-frame throws and a clean end returns null`() = runBlocking {
        val cut = frames("hello").copyOfRange(0, 6)
        assertThrows<java.io.EOFException> { runBlocking { reader(Fake(cut, intArrayOf(2))).readFrame() } }
        assertNull(reader(Fake(ByteArray(0), intArrayOf(4))).readFrame())
    }

    @Test
    fun `an oversized length is refused before its body is read`() = runBlocking {
        val f = Fake(byteArrayOf(0, 0, 3, -24), intArrayOf(4))
        assertThrows<IllegalArgumentException> { runBlocking { reader(f, max = 999).readFrame() } }
        assertEquals(0, f.exactCalls)
    }
}
