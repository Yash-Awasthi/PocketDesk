package com.yasha.pocketdesk

import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Messages from the PC arrive on the transport's thread and are applied on the main one, in order; a
 * malformed one is skipped instead of ending the app, and pointer reports collapse to the newest.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class WsClientInboundTest {

    private fun fromSocket(ws: WsClient, vararg lines: String) {
        Thread { for (l in lines) ws.handle(l) }.apply { start(); join() }
    }

    private fun idleMain() = shadowOf(Looper.getMainLooper()).idle()

    @Test
    fun `a socket-thread message waits for the main thread`() {
        val ws = WsClient()
        fromSocket(ws, """{"type":"desktop_notice","notice":"hello"}""")
        assertEquals("", ws.desktopNotice)
        idleMain()
        assertEquals("hello", ws.desktopNotice)
    }

    @Test
    fun `messages keep their order`() {
        val ws = WsClient()
        fromSocket(ws, """{"type":"desktop_notice","notice":"first"}""", """{"type":"desktop_notice","notice":"second"}""")
        idleMain()
        assertEquals("second", ws.desktopNotice)
    }

    @Test
    fun `a malformed message is skipped and the next one still applies`() {
        val ws = WsClient()
        // Not base64: decoding it threw on the socket thread before.
        ws.handle("""{"type":"fs_thumb","path":"C:/a.png","jpeg":"%%%"}""")
        ws.handle("""{"type":"desktop_notice","notice":"after"}""")
        assertNull(ws.thumbs["C:/a.png"])
        assertEquals("after", ws.desktopNotice)
    }

    @Test
    fun `pointer reports collapse to the newest`() {
        val ws = WsClient()
        val burst = (0 until 200).map { """{"type":"desktop_cursor","x":$it,"y":1}""" }.toTypedArray()
        fromSocket(ws, *burst)
        // Count the main-thread tasks run before a marker posted after the burst: one per report would be 200.
        var markerRan = false
        android.os.Handler(Looper.getMainLooper()).post { markerRan = true }
        var tasks = 0
        while (!markerRan && tasks < 500) { shadowOf(Looper.getMainLooper()).runOneTask(); tasks++ }
        assertTrue("200 reports ran as $tasks main-thread tasks", tasks <= 5)
        assertEquals(199, ws.desktopCursor?.x)
    }

    @Test
    fun `garbage text is ignored`() {
        val ws = WsClient()
        ws.handle("not json")
        ws.handle("[1,2,3]")
        idleMain()
        assertEquals("", ws.desktopNotice)
    }
}
