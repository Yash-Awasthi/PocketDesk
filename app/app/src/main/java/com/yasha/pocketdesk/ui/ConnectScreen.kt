package com.yasha.pocketdesk.ui

import com.yasha.pocketdesk.Wake
import kotlinx.coroutines.launch
import android.Manifest
import android.content.SharedPreferences
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Card
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.yasha.pocketdesk.Link
import com.yasha.pocketdesk.Pairing
import com.yasha.pocketdesk.RhEvent
import com.yasha.pocketdesk.ServerBook
import com.yasha.pocketdesk.ServerEntry
import com.yasha.pocketdesk.Status
import com.yasha.pocketdesk.WsClient
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** One shortcut on a saved PC's card: a surface that can be opened as soon as the phone links to it. */
enum class QuickAction(val id: String, val label: String) {
    Chat("chat", "New chat"),
    Terminal("terminal", "New terminal"),
    Files("files", "Files"),
    Desktop("desktop", "Desktop");

    companion object {
        fun fromId(id: String?): QuickAction? = entries.firstOrNull { it.id == id }
    }
}

private val DEFAULT_QUICK_ACTIONS = listOf(QuickAction.Chat, QuickAction.Terminal, QuickAction.Files, QuickAction.Desktop)

/** The grid's saved shape: every action's order, hidden ones included, and the hidden ids. */
@Serializable
internal data class QuickActionsLayout(val order: List<String>, val hidden: List<String> = emptyList()) {
    fun actions(): List<QuickAction> = order.mapNotNull(QuickAction::fromId)

    /** The actions drawn on the card, in order. */
    fun visible(): List<QuickAction> = actions().filter { it.id !in hidden }

    /** [action] moved [delta] places, held inside the ends. */
    fun moved(action: QuickAction, delta: Int): QuickActionsLayout {
        val from = order.indexOf(action.id)
        if (from < 0) return this
        val to = (from + delta).coerceIn(0, order.lastIndex)
        if (to == from) return this
        return copy(order = order.toMutableList().apply { add(to, removeAt(from)) })
    }

    fun toggled(action: QuickAction): QuickActionsLayout =
        copy(hidden = if (action.id in hidden) hidden - action.id else hidden + action.id)

    companion object {
        /** The order every PC card starts with. */
        fun default(): QuickActionsLayout = QuickActionsLayout(DEFAULT_QUICK_ACTIONS.map { it.id })

        /** Ids an update no longer knows are dropped and new actions are appended, so the grid survives either. */
        fun normalized(saved: QuickActionsLayout?): QuickActionsLayout {
            val known = saved?.order?.mapNotNull(QuickAction::fromId)?.distinct() ?: emptyList()
            val order = known + DEFAULT_QUICK_ACTIONS.filter { it !in known }
            val hidden = saved?.hidden?.filter { QuickAction.fromId(it) != null }?.distinct() ?: emptyList()
            return QuickActionsLayout(order.map { it.id }, hidden)
        }
    }
}

/** Reads and writes the card grid in the app's preferences; a missing or damaged value is the default order. */
internal class QuickActionsStore(private val prefs: SharedPreferences) {
    fun load(): QuickActionsLayout = QuickActionsLayout.normalized(
        prefs.getString(KEY, null)?.let { runCatching { Json.decodeFromString<QuickActionsLayout>(it) }.getOrNull() },
    )

    fun save(layout: QuickActionsLayout) =
        prefs.edit().putString(KEY, Json.encodeToString(QuickActionsLayout.normalized(layout))).apply()

    fun reset() = prefs.edit().remove(KEY).apply()

    companion object { const val KEY = "quick_actions" }
}

/** The editable grid of shortcuts on one saved PC's card. */
@Composable
internal fun QuickActionsGrid(
    entry: ServerEntry,
    store: QuickActionsStore,
    enabled: Boolean,
    onAction: (QuickAction, ServerEntry) -> Unit,
    externalLayout: QuickActionsLayout? = null,
    onLayoutChange: ((QuickActionsLayout) -> Unit)? = null,
) {
    var local by remember(store) { mutableStateOf(store.load()) }
    val layout = externalLayout ?: local
    var editing by remember { mutableStateOf(false) }
    fun update(next: QuickActionsLayout) {
        if (onLayoutChange != null) onLayoutChange(next)
        else {
            local = next
            store.save(next)
        }
    }

    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp).padding(bottom = 12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Quick actions", style = MaterialTheme.typography.labelLarge, modifier = Modifier.weight(1f))
            TextButton(
                onClick = { editing = !editing },
                modifier = Modifier.heightIn(min = 48.dp).testTag("quick-actions-edit"),
            ) { Text(if (editing) "Done" else "Edit") }
        }
        if (editing) {
            for (action in layout.actions()) {
                val index = layout.order.indexOf(action.id)
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        if (action.id in layout.hidden) action.label + " (hidden)" else action.label,
                        modifier = Modifier.weight(1f),
                    )
                    IconButton(
                        onClick = { update(layout.moved(action, -1)) },
                        enabled = index > 0,
                        modifier = Modifier.size(48.dp).testTag("action-up-" + action.id),
                    ) { Icon(Icons.Filled.KeyboardArrowUp, contentDescription = "Move " + action.label + " up") }
                    IconButton(
                        onClick = { update(layout.moved(action, 1)) },
                        enabled = index < layout.order.lastIndex,
                        modifier = Modifier.size(48.dp).testTag("action-down-" + action.id),
                    ) { Icon(Icons.Filled.KeyboardArrowDown, contentDescription = "Move " + action.label + " down") }
                    TextButton(
                        onClick = { update(layout.toggled(action)) },
                        modifier = Modifier.heightIn(min = 48.dp).testTag("action-toggle-" + action.id),
                    ) { Text(if (action.id in layout.hidden) "Show" else "Hide") }
                }
            }
            TextButton(
                onClick = { update(QuickActionsLayout.default()) },
                modifier = Modifier.heightIn(min = 48.dp).testTag("quick-actions-reset"),
            ) { Text("Reset") }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                for (pair in layout.visible().chunked(2)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (action in pair) {
                            FilledTonalButton(
                                onClick = { onAction(action, entry) },
                                enabled = enabled,
                                modifier = Modifier.weight(1f).heightIn(min = 48.dp).testTag("quick-action-" + action.id),
                            ) { Text(action.label) }
                        }
                        if (pair.size == 1) Spacer(Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

@Composable
fun ConnectScreen(
    ws: WsClient,
    onConnected: () -> Unit,
    /** Opens the surface of a quick action once the phone has linked to that PC. */
    onQuickAction: (QuickAction, ServerEntry) -> Unit = { _, _ -> },
) {
    val ctx = LocalContext.current
    val book = remember { ServerBook(ctx) }
    val prefs = remember { ctx.getSharedPreferences("pocketdesk", android.content.Context.MODE_PRIVATE) }
    val quickStore = remember(prefs) { QuickActionsStore(prefs) }
    var quickLayout by remember(prefs) { mutableStateOf(quickStore.load()) }
    var pendingQuick by remember { mutableStateOf<Pair<ServerEntry, QuickAction>?>(null) }
    var servers by remember { mutableStateOf(book.load()) }
    var editing by remember { mutableStateOf<ServerEntry?>(null) }
    var adding by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf<ServerEntry?>(null) }
    var trustFp by remember { mutableStateOf<String?>(null) }
    PairCodeDialog(ws)
    ConnectionPasswordDialog(ws)

    var pendingConnect by remember { mutableStateOf<ServerEntry?>(null) }
    // Dials only after the prompt: on Android 17 the LAN url silently times out until local network access is granted.
    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) {
        pendingConnect?.let { ws.connect(it.url, it.token, it.pinnedFingerprint, it.fallback) }
        pendingConnect = null
    }

    fun persist(change: (List<ServerEntry>) -> List<ServerEntry>) {
        servers = book.update(change)
    }

    fun startConnect(entry: ServerEntry, quick: QuickAction? = null) {
        // A quick action lands on its surface once this PC answers; a plain Connect takes the default tab.
        pendingQuick = quick?.let { entry to it }
        // Remembered so the app reconnects by itself after a restart (AutoConnect).
        prefs.edit().putString("last_pc", entry.url).apply()
        val wanted = buildList {
            if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
            if (Build.VERSION.SDK_INT >= 37) add(Manifest.permission.ACCESS_LOCAL_NETWORK)
        }
        if (wanted.isEmpty()) return ws.connect(entry.url, entry.token, entry.pinnedFingerprint, entry.fallback)
        pendingConnect = entry
        permissionLauncher.launch(wanted.toTypedArray())
    }

    androidx.compose.runtime.LaunchedEffect(Unit) {
        if (Build.VERSION.SDK_INT >= 37) permissionLauncher.launch(arrayOf(Manifest.permission.ACCESS_LOCAL_NETWORK))
    }

    fun scanQr() {
        val opts = com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions.Builder()
            .setBarcodeFormats(com.google.mlkit.vision.barcode.common.Barcode.FORMAT_QR_CODE)
            .build()
        com.google.mlkit.vision.codescanner.GmsBarcodeScanning.getClient(ctx, opts).startScan()
            .addOnSuccessListener { code ->
                val paired = Pairing.parse(code.rawValue ?: "")
                if (paired.isEmpty()) android.widget.Toast.makeText(ctx, com.yasha.pocketdesk.Pairing.REJECTED, android.widget.Toast.LENGTH_LONG).show()
                else Link.pendingPair = paired
            }
            .addOnFailureListener { e ->
                android.widget.Toast.makeText(ctx, "Scanner unavailable: ${e.message}", android.widget.Toast.LENGTH_LONG).show()
            }
    }

    androidx.compose.runtime.LaunchedEffect(ws.status) {
        if (ws.status == Status.Connected) {
            val w = ws.wakeInfo
            if (w != null) persist { list -> list.map { if (it.url == ws.serverUrl && it.wake != w) it.copy(wake = w) else it } }
            val quick = pendingQuick
            pendingQuick = null
            if (quick != null) onQuickAction(quick.second, quick.first) else onConnected()
        } else if (ws.status == Status.Disconnected) {
            // A failed link must not fire the action on a later automatic reconnect.
            pendingQuick = null
        }
    }
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    androidx.compose.runtime.LaunchedEffect(Unit) {
        ws.events.collect { ev ->
            if (ev is RhEvent.TrustNeeded) trustFp = ev.fingerprint
        }
    }

    trustFp?.let { fp ->
        AlertDialog(
            onDismissRequest = { },
            title = { Text("⚠ Unverified certificate") },
            text = {
                Text(
                    "This address was typed by hand, so the connection is not pinned. " +
                        "Any device on the network could be presenting this certificate instead of your daemon — " +
                        "trusting it blindly opens you to a man-in-the-middle.\n\n" +
                        "SHA-256 fingerprint:\n" +
                        fp.chunked(2).joinToString(" ") + "\n\n" +
                        "Only trust it if this matches the fingerprint printed by the daemon on your PC. " +
                        "For a verified connection instead, pair with the QR code.",
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    persist { list -> list.map { if (it.url == ws.activeUrl || it.url == ws.serverUrl) it.copy(pinnedFingerprint = fp) else it } }
                    ws.resolveTrust(true)
                    trustFp = null
                }) { Text("Trust and connect") }
            },
            dismissButton = {
                TextButton(onClick = {
                    ws.resolveTrust(false)
                    trustFp = null
                }) { Text("Reject") }
            },
        )
    }

    // A link can come from any app or web page, so it is shown before anything is saved.
    val pairing = Link.pendingPair
    if (pairing.isNotEmpty()) {
        AlertDialog(
            onDismissRequest = { Link.pendingPair = emptyList() },
            title = { Text("Pair with ${pairing.first().name}?") },
            text = {
                Text(
                    pairing.joinToString("\n") { it.url } +
                        (pairing.first().pinnedFingerprint?.let { "\n\nCertificate:\n" + it.chunked(2).joinToString(" ") } ?: "") +
                        // A changed pin for a saved address is what a man-in-the-middle link looks like.
                        (if (servers.any { s -> s.pinnedFingerprint != null && pairing.any { it.url == s.url && it.pinnedFingerprint != s.pinnedFingerprint } })
                            "\n\nWARNING: this replaces the certificate saved for this address. Accept only if you regenerated it on your PC."
                        else "") +
                        "\n\nOnly accept a link you just scanned from your own PC.",
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    val urls = pairing.map { it.url }.toSet()
                    persist { list -> list.filter { it.url !in urls } + pairing }
                    Link.pendingPair = emptyList()
                    startConnect(pairing.first())
                }) { Text("Pair and connect") }
            },
            dismissButton = { TextButton(onClick = { Link.pendingPair = emptyList() }) { Text("Cancel") } },
        )
    }

    Scaffold(
        floatingActionButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                androidx.compose.material3.ExtendedFloatingActionButton(onClick = { com.yasha.pocketdesk.Peer.open = true }) { Text("Phone to phone") }
                androidx.compose.material3.ExtendedFloatingActionButton(onClick = { scanQr() }) { Text("Scan QR") }
                FloatingActionButton(onClick = { adding = true }) {
                    Icon(Icons.Filled.Add, contentDescription = "Add server")
                }
            }
        },
    ) { pad ->
        Column(Modifier.fillMaxSize().padding(pad).padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("PocketDesk", style = MaterialTheme.typography.headlineMedium)
            if (servers.isEmpty()) {
                Text(
                    "No PCs saved yet. On the PC run: cd daemon && npm start\n\n" +
                        "Open https://localhost:8765/pair on the PC and tap Scan QR. The saved PC " +
                        "works on the same Wi-Fi and, through iroh, from any other network.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(servers, key = { it.url }) { s ->
                    Card(Modifier.fillMaxWidth()) {
                        Column {
                            Row(
                                Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(s.name, style = MaterialTheme.typography.titleMedium)
                                    Text(
                                        s.url.substringAfter("://").removeSuffix("/ws") + (if (s.fallback != null) " · anywhere" else ""),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                s.wake?.let { w ->
                                    TextButton(onClick = {
                                        scope.launch {
                                            val n = Wake.send(w)
                                            android.widget.Toast.makeText(ctx,
                                                if (n > 0) "Wake sent. A PC on this network starts in about 20 s." else "Could not send on this network",
                                                android.widget.Toast.LENGTH_LONG).show()
                                        }
                                    }) { Text("Wake") }
                                }
                                IconButton(onClick = { editing = s }) {
                                    Icon(Icons.Filled.Settings, contentDescription = "Edit")
                                }
                                IconButton(onClick = { deleting = s }) {
                                    Icon(Icons.Filled.Delete, contentDescription = "Delete")
                                }
                                TextButton(onClick = { startConnect(s) }, enabled = ws.status == Status.Disconnected) {
                                    Text(if (ws.status == Status.Connecting || ws.status == Status.AwaitingTrust) "..." else "Connect")
                                }
                            }
                            QuickActionsGrid(
                                entry = s,
                                store = quickStore,
                                enabled = ws.status == Status.Disconnected,
                                onAction = { action, target -> startConnect(target, action) },
                                externalLayout = quickLayout,
                                onLayoutChange = { next ->
                                    quickLayout = next
                                    quickStore.save(next)
                                },
                            )
                        }
                    }
                }
            }
            // A PC that stopped answering keeps the app retrying; this frees the list again.
            if (ws.status == Status.Connecting || ws.status == Status.Reconnecting) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(if (ws.status == Status.Connecting) "Connecting…" else "Reconnecting…",
                        style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                    TextButton(onClick = { ws.close() }) { Text("Stop") }
                }
            }
            ws.lastError?.let {
                Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            }
        }
    }

    // The saved token cannot be recovered on the phone, so removing one means pairing from the PC again.
    deleting?.let { s ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("Remove ${s.name}?") },
            text = {
                Text("The phone forgets this PC's address, token and certificate. " +
                    "To use it again, pair from the QR code on the PC.")
            },
            confirmButton = {
                TextButton(onClick = { persist { list -> list - s }; deleting = null }) {
                    Text("Remove", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Cancel") } },
        )
    }

    val showForm = adding || editing != null
    if (showForm) {
        ServerFormDialog(
            initial = editing,
            onSave = { entry ->
                val old = editing
                persist { list -> if (old != null) list.map { if (it == old) entry else it } else list + entry }
                adding = false
                editing = null
            },
            onDismiss = {
                adding = false
                editing = null
            },
        )
    }
}

@Composable
private fun ServerFormDialog(initial: ServerEntry?, onSave: (ServerEntry) -> Unit, onDismiss: () -> Unit) {
    var name by remember { mutableStateOf(initial?.name ?: "") }
    var url by remember { mutableStateOf(initial?.url ?: "") }
    var token by remember { mutableStateOf(initial?.token ?: "") }
    // A pasted pairing link goes through the same confirmation as a scanned one.
    androidx.compose.runtime.LaunchedEffect(url) {
        val paired = Pairing.parse(url)
        if (paired.isNotEmpty()) {
            Link.pendingPair = paired
            onDismiss()
        }
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (initial == null) "Add server" else "Edit server") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("Name") }, singleLine = true)
                OutlinedTextField(
                    value = url,
                    onValueChange = { url = it },
                    label = { Text("URL") },
                    placeholder = { Text("wss://192.168.1.10:8765/ws · iroh://… · pocketdesk://pair#…") },
                    singleLine = true,
                )
                OutlinedTextField(value = token, onValueChange = { token = it }, label = { Text("Token") }, singleLine = true)
            }
        },
        confirmButton = {
            TextButton(
                enabled = name.isNotBlank() && (url.startsWith("wss://") || url.startsWith("iroh://")) && token.isNotBlank(),
                onClick = {
                    val u = url.trim()
                    val same = initial != null && u == initial.url
                    onSave(ServerEntry(name.trim(), u, token.trim(),
                        if (same) initial?.pinnedFingerprint else null,
                        if (same) initial?.fallback else null,
                        initial?.wake))
                },
            ) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
