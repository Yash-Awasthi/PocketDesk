package com.yasha.pocketdesk

import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Upload source IO stays off the main thread, replacement still finishes the old transfer, and speaker state matches replies. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class WsClientTransferTest {

    private fun idleMain() = shadowOf(Looper.getMainLooper()).idle()

    private fun waitFor(what: String, timeoutMs: Long = 5000, ok: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (!ok() && System.currentTimeMillis() < deadline) {
            idleMain()
            Thread.sleep(10)
        }
        assertTrue("timed out waiting for $what", ok())
    }

    @Test
    fun `upload opens and reads the source off the main thread`() {
        val ws = WsClient()
        val mainThread = Looper.getMainLooper().thread
        val threads = CopyOnWriteArrayList<Thread>()
        val openGate = CountDownLatch(1)
        var done: String? = "pending"
        val started = System.currentTimeMillis()
        ws.uploadFile(
            "~/slow.bin",
            openSource = {
                threads.add(Thread.currentThread())
                openGate.await(5, TimeUnit.SECONDS)
                object : ByteArrayInputStream(ByteArray(1024)) {
                    override fun read(b: ByteArray): Int {
                        threads.add(Thread.currentThread())
                        return super.read(b)
                    }
                } as InputStream
            },
            sizeHint = 1024,
            onProgress = {},
            onDone = { done = it },
        )
        // The main thread was not blocked by the slow provider or the 192 KB read.
        assertTrue("uploadFile blocked main", System.currentTimeMillis() - started < 1500)
        assertEquals("pending", done)
        openGate.countDown()
        waitFor("upload to finish offline") { done != "pending" }
        assertEquals("not connected", done)
        assertTrue("expected at least open and read", threads.size >= 2)
        assertTrue("source IO ran on the main thread: $threads", threads.none { it === mainThread })
    }

    @Test
    fun `replacing a transfer still finishes the old upload`() {
        val ws = WsClient()
        val gate = CountDownLatch(1)
        var first: String? = "pending"
        var second: String? = "pending"
        ws.uploadFile("~/same.bin", { gate.await(5, TimeUnit.SECONDS); ByteArrayInputStream(ByteArray(8)) }, 8, {}) { first = it }
        ws.uploadFile("~/same.bin", { gate.await(5, TimeUnit.SECONDS); ByteArrayInputStream(ByteArray(8)) }, 8, {}) { second = it }
        assertEquals("replaced", first)
        assertEquals("pending", second)
        gate.countDown()
        waitFor("second upload to finish offline") { second != "pending" }
        assertEquals("not connected", second)
    }

    @Test
    fun `ackEachChunk download requests the next chunk only after the sink consumed it`() {
        val ws = WsClient()
        val sent = mutableListOf<String>()
        ws.testSend = { sent.add(it); true }
        val chunks = mutableListOf<String>()
        var done: String? = "pending"
        ws.downloadFile("~/a.bin", { chunks.add(String(it)) }, { _, _ -> }, { done = it }, ackEachChunk = true)
        assertEquals(1, sent.size)
        assertTrue(sent[0].contains("\"type\":\"fread\""))
        ws.handle("""{"type":"fchunk","path":"~/a.bin","offset":0,"size":6,"data":"${Base64.getEncoder().encodeToString("abc".toByteArray())}","eof":false}""")
        idleMain()
        assertEquals(listOf("abc"), chunks)
        assertEquals("next chunk requested before the sink consumed it", 1, sent.size)
        ws.downloadNextChunk("~/a.bin")
        idleMain()
        assertEquals(2, sent.size)
        ws.handle("""{"type":"fchunk","path":"~/a.bin","offset":3,"size":6,"data":"${Base64.getEncoder().encodeToString("def".toByteArray())}","eof":true}""")
        idleMain()
        assertEquals("def", chunks.last())
        assertNull(done)
        assertEquals(2, sent.size)
    }

    @Test
    fun `an upload sends its chunk and finishes after the ack and EOF`() {
        val ws = WsClient()
        val sent = mutableListOf<String>()
        ws.testSend = { sent.add(it); true }
        var progress = 0L
        var done: String? = "pending"
        ws.uploadFile("~/up.bin", { ByteArrayInputStream("hello".toByteArray()) }, 5, { progress = it }) { done = it }
        waitFor("first fwrite") { sent.any { it.contains("\"type\":\"fwrite\"") } }
        assertTrue(sent.any { it.contains(Base64.getEncoder().encodeToString("hello".toByteArray())) })
        assertEquals("pending", done)
        assertEquals(5L, progress)
        ws.handle("""{"type":"fwritten","path":"~/up.bin","size":5}""")
        idleMain()
        waitFor("upload EOF") { done != "pending" }
        assertNull(done)
    }

    @Test
    fun `a refused pc_audio reply resets the speaker`() {
        val ws = WsClient()
        var resets = 0
        ws.onPcAudioReset = { resets++ }
        ws.setPcAudio(true)
        assertTrue(ws.pcAudioOn)
        ws.handle("""{"type":"pc_audio","ok":false,"error":"on a Mac the sound comes with the screen"}""")
        idleMain()
        assertFalse(ws.pcAudioOn)
        assertEquals(1, resets)
    }

    @Test
    fun `a disconnect resets the speaker`() {
        val ws = WsClient()
        var resets = 0
        ws.onPcAudioReset = { resets++ }
        ws.setPcAudio(true)
        ws.close()
        assertFalse(ws.pcAudioOn)
        assertEquals(1, resets)
    }

    @Test
    fun `welcome re-sends pc_audio while the speaker is on`() {
        val ws = WsClient()
        val sent = mutableListOf<String>()
        ws.testSend = { sent.add(it); true }
        ws.setPcAudio(true)
        val afterEnable = sent.count { it.contains("\"pc_audio\"") }
        assertEquals(1, afterEnable)
        ws.handle("""{"type":"welcome","clientId":"c1","sessions":[],"manifests":[],"chats":[]}""")
        idleMain()
        val audio = sent.filter { it.contains("\"pc_audio\"") }
        assertEquals(2, audio.size)
        assertTrue(audio.last().contains("\"on\":true"))
    }
}
