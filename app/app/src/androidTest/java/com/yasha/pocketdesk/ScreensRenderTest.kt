package com.yasha.pocketdesk

import android.Manifest
import android.os.Build
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.yasha.pocketdesk.ui.ChatScreen
import com.yasha.pocketdesk.ui.ConnectScreen
import com.yasha.pocketdesk.ui.DeckScreen
import com.yasha.pocketdesk.ui.SessionsScreen
import com.yasha.pocketdesk.ui.SshScreen
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The five screens a phone lands on, composed for real so layout mistakes fail here instead of on a
 * handset.
 */
@RunWith(AndroidJUnit4::class)
class ScreensRenderTest {

    @get:Rule
    val compose = createComposeRule()

    /**
     * Android 17 asks for local network access the first time a screen is composed, because the LAN dial
     * times out silently without it.
     */
    @Before
    fun grantLocalNetwork() {
        if (Build.VERSION.SDK_INT < 37) return
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.uiAutomation.grantRuntimePermission(
            instrumentation.targetContext.packageName,
            Manifest.permission.ACCESS_LOCAL_NETWORK,
        )
    }

    private fun render(screen: @Composable () -> Unit) {
        compose.setContent { MaterialTheme { screen() } }
        compose.waitForIdle()
    }

    /** Waits for [text] to appear, then asserts it is really on screen. */
    private fun assertShown(text: String) {
        val deadline = System.currentTimeMillis() + 20_000
        var last: Throwable? = null
        while (System.currentTimeMillis() < deadline) {
            try {
                if (compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()) {
                    compose.onNodeWithText(text).assertIsDisplayed()
                    return
                }
            } catch (e: IllegalStateException) {
                // "No compose hierarchies found": the host activity has not drawn its first frame yet.
                last = e
            }
            Thread.sleep(200)
        }
        throw AssertionError("\"$text\" never appeared" + (last?.let { " (last: ${it.message})" } ?: ""))
    }

    @Test
    fun connectScreenOffersBothWaysIn() {
        render { ConnectScreen(WsClient(), onConnected = {}) }
        assertShown("Scan QR")
        assertShown("Phone to phone")
    }

    @Test
    fun sessionsScreenOffersANewSession() {
        render { SessionsScreen(WsClient(), openTerminal = {}) }
        assertShown("New session")
    }

    @Test
    fun chatScreenSaysWhenThereAreNoChats() {
        render { ChatScreen(WsClient(), openTerminal = {}) }
        assertShown("Chats")
        assertShown("No active chats")
    }

    @Test
    fun sshScreenDrawsItsToolbar() {
        render { SshScreen(WsClient(), onClose = {}) }
        assertShown("SSH")
    }

    @Test
    fun deckScreenDrawsItsToolbar() {
        render { DeckScreen(WsClient(), onClose = {}) }
        assertShown("Deck")
    }

    @Test
    fun anUnconnectedClientReportsDisconnectedAndTheScreenStillDraws() {
        val client = WsClient()
        render { SessionsScreen(client, openTerminal = {}) }
        assertTrue(
            "expected a disconnected status, got ${client.status}",
            client.status.toString().contains("isconnect", ignoreCase = true),
        )
        assertTrue(
            "the screen drew more than an empty frame",
            compose.onAllNodesWithText("New session").fetchSemanticsNodes().isNotEmpty(),
        )
    }
}
