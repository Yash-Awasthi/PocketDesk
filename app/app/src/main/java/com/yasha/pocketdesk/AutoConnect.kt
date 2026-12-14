// SPDX-License-Identifier: GPL-3.0-or-later
package com.yasha.pocketdesk

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * The phone hub only works while the app is linked to the PC, so the PC last connected to is
 * linked again when the app starts and after the phone restarts, without opening the app.
 */
object AutoConnect {
    private val main by lazy { android.os.Handler(android.os.Looper.getMainLooper()) }

    /** Reads the saved PC off the main thread (Keystore), then dials on it; [done] runs either way. */
    fun run(ctx: Context, done: () -> Unit = {}) {
        if (Link.client.status != Status.Disconnected) return done()
        val app = ctx.applicationContext
        Thread({
            val entry = try {
                val url = app.getSharedPreferences("pocketdesk", Context.MODE_PRIVATE).getString("last_pc", null)
                url?.let { u -> runCatching { ServerBook(app).load() }.getOrNull()?.firstOrNull { it.url == u } }
            } catch (_: Exception) { null }
            main.post {
                // The user may have connected by hand while the book was read.
                if (entry != null && Link.client.status == Status.Disconnected) {
                    Link.client.connect(entry.url, entry.token, entry.pinnedFingerprint, entry.fallback)
                }
                done()
            }
        }, "autoconnect").start()
    }
}

/** The user disconnected on purpose: no reconnecting by itself until they connect again. */
fun forgetAutoConnect(ctx: Context) = ctx.getSharedPreferences("pocketdesk", Context.MODE_PRIVATE).edit().remove("last_pc").apply()

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        // Kept alive until the dial starts; the receiver's process could be reclaimed right after onReceive.
        val pending = goAsync()
        AutoConnect.run(context.applicationContext) { pending.finish() }
    }
}
