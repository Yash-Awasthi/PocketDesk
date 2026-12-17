package com.yasha.pocketdesk.ui

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.yasha.pocketdesk.FsEntry
import com.yasha.pocketdesk.RhEvent
import com.yasha.pocketdesk.SessionSummary
import com.yasha.pocketdesk.ToolInfo
import com.yasha.pocketdesk.WsClient
import com.yasha.pocketdesk.childPath
import com.yasha.pocketdesk.sanitizeDisplayName

@Composable
fun SessionsScreen(
    ws: WsClient,
    openTerminal: (String) -> Unit,
    foldAt: Dp? = null,
    send: (String) -> Boolean = { ws.sendRaw(it) },
) {
    // A session is a PTY: a GUI application has no terminal to attach to.
    val installed = ws.tools.filter { it.installed == true && !it.manifest.isGui }
    var tool by remember { mutableStateOf<ToolInfo?>(null) }
    LaunchedEffect(installed) {
        if (tool == null || installed.none { it.manifest.id == tool?.manifest?.id }) {
            tool = installed.firstOrNull()
        }
    }

    var cwd by remember { mutableStateOf("") }
    var worktree by remember { mutableStateOf(false) }
    var browsing by remember { mutableStateOf(false) }
    LaunchedEffect(browsing) {
        if (browsing) ws.browse(cwd.ifBlank { null })
    }

    // The restart row belongs to the last session whose PTY exited, and only while the daemon
    // still holds it: a live session never grows one.
    var ended by remember { mutableStateOf<Pair<String, Int>?>(null) }
    var restartPhase by remember { mutableStateOf<RestartPhase?>(null) }
    LaunchedEffect(Unit) {
        ws.events.collect { ev ->
            when (ev) {
                is RhEvent.Created -> openTerminal(ev.id)
                is RhEvent.Exit -> {
                    ended = ev.id to ev.code
                    restartPhase = RestartPhase.Ready
                }
                is RhEvent.Failure ->
                    if (restartPhase == RestartPhase.Requested) restartPhase = restartOutcome(ev.message)
                else -> {}
            }
        }
    }
    // A resumed session comes back in the live list; that is the answer to the request.
    LaunchedEffect(ws.sessions) {
        val id = ended?.first ?: return@LaunchedEffect
        if (restartPhase == RestartPhase.Requested && ws.sessions.any { it.id == id })
            restartPhase = RestartPhase.Resumed
    }

    // The detail pane follows the list, so a session that ends stops being shown.
    var selected by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(ws.sessions) {
        if (ws.sessions.none { it.id == selected }) selected = ws.sessions.firstOrNull()?.id
    }
    val chosen = ws.sessions.firstOrNull { it.id == selected }
    val startSession: () -> Unit = { ws.createSession(tool!!.manifest.id, cwd.trim(), worktree) }
    val restart: (String) -> Unit = { id ->
        restartPhase = RestartPhase.Requested
        send(sessionResumeMessage(id))
    }
    val pick = { t: ToolInfo -> tool = t }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val layout = sessionsLayout(maxWidth, foldAt)
        if (layout.twoPane) {
            Row(Modifier.fillMaxSize()) {
                LazyColumn(
                    Modifier.testTag("sessions.list").width(layout.listWidth).fillMaxHeight().padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    item { Text("Live sessions", style = MaterialTheme.typography.titleLarge) }
                    restartItems(ended, restartPhase, restart)
                    sessionItems(ws, openTerminal, selected, { selected = it })
                    recordingItems(ws)
                }
                VerticalDivider(Modifier.fillMaxHeight())
                LazyColumn(
                    Modifier.testTag("sessions.detail").weight(1f).fillMaxHeight().padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    item { Text("New session", style = MaterialTheme.typography.titleLarge) }
                    item { SessionForm(installed, tool, pick, cwd, { cwd = it }, worktree, { worktree = it }, { browsing = true }, startSession) }
                    item { Text("Session detail", style = MaterialTheme.typography.titleLarge) }
                    item { SessionDetail(chosen, openTerminal) { ws.kill(it) } }
                }
            }
        } else {
            LazyColumn(
                Modifier.testTag("sessions.list").width(layout.start + layout.listWidth).fillMaxHeight().padding(start = layout.start).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                item { Text("New session", style = MaterialTheme.typography.titleLarge) }
                item { SessionForm(installed, tool, pick, cwd, { cwd = it }, worktree, { worktree = it }, { browsing = true }, startSession) }
                item { Text("Live sessions", style = MaterialTheme.typography.titleLarge) }
                restartItems(ended, restartPhase, restart)
                sessionItems(ws, openTerminal, null, null)
                recordingItems(ws)
            }
        }
    }
    LaunchedEffect(Unit) { ws.recordingsList() }
    ws.playing?.let { (name, cast) -> RecordingPlayer(name, cast) { ws.playing = null } }

    if (browsing) {
        DirPickerDialog(
            ws = ws,
            onSelect = {
                cwd = it
                browsing = false
            },
            onDismiss = { browsing = false },
        )
    }
}

/** The new-session controls, shared by the compact column and the detail pane. */
@Composable
private fun SessionForm(
    installed: List<ToolInfo>,
    tool: ToolInfo?,
    onPick: (ToolInfo) -> Unit,
    cwd: String,
    onCwd: (String) -> Unit,
    worktree: Boolean,
    onWorktree: (Boolean) -> Unit,
    onBrowse: () -> Unit,
    onStart: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        ToolPicker(installed, tool, onPick)
        OutlinedTextField(
            value = cwd,
            onValueChange = onCwd,
            modifier = Modifier.fillMaxWidth(),
            label = { Text("Project folder") },
            placeholder = { Text("blank = home directory") },
            singleLine = true,
        )
        WorktreeSwitch(worktree, onWorktree)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = onBrowse, enabled = tool != null) { Text("Browse") }
            Button(onClick = onStart, enabled = tool != null) { Text("Start session") }
        }
    }
}

/** The restart row after a session's PTY exits; a live session never gets one. */
private fun LazyListScope.restartItems(
    ended: Pair<String, Int>?,
    phase: RestartPhase?,
    onRestart: (String) -> Unit,
) {
    if (ended == null || phase == null) return
    item(key = "restart:" + ended.first) {
        SessionRestartCard(ended.first, ended.second, phase, onRestart)
    }
}

/** The live-session rows, with a selection only where a detail pane can show it. */
private fun LazyListScope.sessionItems(
    ws: WsClient,
    openTerminal: (String) -> Unit,
    selectedId: String?,
    select: ((String) -> Unit)?,
) {
    if (ws.sessions.isEmpty()) {
        item { Text("None", style = MaterialTheme.typography.bodySmall) }
        return
    }
    items(ws.sessions, key = { it.id }) { s ->
        SessionCard(
            s = s,
            selected = s.id == selectedId,
            onSelect = select?.let { pick -> { pick(s.id) } },
            onAttach = { openTerminal(s.id) },
            onKill = { ws.kill(s.id) },
        )
    }
}

@Composable
private fun SessionCard(
    s: SessionSummary,
    selected: Boolean,
    onSelect: (() -> Unit)?,
    onAttach: () -> Unit,
    onKill: () -> Unit,
) {
    val card = if (onSelect == null) Modifier.fillMaxWidth() else Modifier.fillMaxWidth().clickable(onClick = onSelect)
    val colors =
        if (selected) CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer)
        else CardDefaults.cardColors()
    Card(card, colors = colors) {
        Row(
            Modifier.padding(horizontal = 12.dp, vertical = 4.dp).heightIn(min = MinTouchTarget),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(s.harnessId, style = MaterialTheme.typography.titleMedium)
                Text(
                    s.cwd,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            TextButton(onClick = onAttach, modifier = Modifier.sizeIn(minWidth = MinTouchTarget, minHeight = MinTouchTarget).testTag("sessions.attach")) { Text("Attach") }
            IconButton(onClick = onKill, modifier = Modifier.sizeIn(minWidth = MinTouchTarget, minHeight = MinTouchTarget).testTag("sessions.kill")) {
                Icon(Icons.Filled.Close, contentDescription = "Kill")
            }
        }
    }
}

/** What the detail pane shows for the selected session, or that there is none. */
@Composable
private fun SessionDetail(s: SessionSummary?, openTerminal: (String) -> Unit, onKill: (String) -> Unit) {
    if (s == null) {
        Text("No session selected", style = MaterialTheme.typography.bodySmall)
        return
    }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(s.harnessId, style = MaterialTheme.typography.titleMedium)
        Text(s.cwd, style = MaterialTheme.typography.bodyMedium)
        Text(
            "session ${s.id}",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(
                onClick = { openTerminal(s.id) },
                modifier = Modifier.sizeIn(minWidth = MinTouchTarget, minHeight = MinTouchTarget).testTag("sessions.detail.attach"),
            ) { Text("Attach") }
            OutlinedButton(
                onClick = { onKill(s.id) },
                modifier = Modifier.sizeIn(minWidth = MinTouchTarget, minHeight = MinTouchTarget).testTag("sessions.detail.kill"),
            ) { Text("Kill session") }
        }
    }
}

private fun LazyListScope.recordingItems(ws: WsClient) {
    item {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Recordings", style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
            TextButton(onClick = { ws.recordingsList() }) { Text("Refresh") }
        }
    }
    if (ws.recordings.isEmpty()) {
        item { Text("None. Turn on session recording from the PocketDesk tray icon on the PC.", style = MaterialTheme.typography.bodySmall) }
    }
    items(ws.recordings, key = { "rec:$it" }) { name ->
        Card(Modifier.fillMaxWidth().clickable { ws.recordingGet(name) }) {
            Text(name, Modifier.padding(12.dp), style = MaterialTheme.typography.bodyMedium)
        }
    }
}
@Composable
private fun ToolPicker(installed: List<ToolInfo>, selected: ToolInfo?, onPick: (ToolInfo) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        OutlinedButton(onClick = { open = true }, Modifier.fillMaxWidth()) {
            Text(selected?.manifest?.name ?: if (installed.isEmpty()) "No tools installed" else "Pick a tool")
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            installed.forEach { t ->
                DropdownMenuItem(text = { Text(t.manifest.name) }, onClick = {
                    onPick(t)
                    open = false
                })
            }
        }
    }
}

private fun humanBytes(n: Long?): String = n?.let(::sizeText) ?: ""

@Composable
internal fun DirPickerDialog(ws: WsClient, onSelect: (String) -> Unit, onDismiss: () -> Unit) {
    val listing = ws.dirListing
    val ctx = LocalContext.current
    var transfer by remember { mutableStateOf<String?>(null) }
    var pendingDownload by remember { mutableStateOf<FsEntry?>(null) }


    val uploadLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.GetContent(),
    ) { uri: Uri? ->
        val dir = listing?.path ?: return@rememberLauncherForActivityResult
        if (uri == null) return@rememberLauncherForActivityResult
        val display = freeName(queryDisplayName(ctx, uri), listing.items.map { it.name })
        val remote = childPath(dir, display)
        transfer = "uploading $display..."
        ws.uploadFile(
            remotePath = remote,
            openSource = { ctx.contentResolver.openInputStream(uri) },
            sizeHint = null,
            onProgress = { sent -> transfer = "uploading $display... ${humanBytes(sent)}" },
            onDone = { err ->
                transfer = if (err != null) "upload failed: $err" else "uploaded $display"
                ws.browse(dir)
            },
        )
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(listing?.path ?: "...", style = MaterialTheme.typography.titleSmall) },
        text = {
            Column {
                when (listing) {
                    null -> Text("Loading...")
                    else -> {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            TextButton(onClick = { listing.parent?.let { ws.browse(it) } }) { Text(".. up") }
                            TextButton(onClick = { uploadLauncher.launch("*/*") }) { Text("Upload here") }
                        }
                        transfer?.let {
                            Text(
                                it,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        LazyColumn(Modifier.height(320.dp)) {
                            items(listing.items, key = { it.name }) { e ->
                                TextButton(onClick = {
                                    if (e.isDir) ws.browse(childPath(listing.path, e.name)) else pendingDownload = e
                                }) {
                                    Text(
                                        if (e.isDir) e.name else "${e.name}  (${humanBytes(e.size)})",
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { listing?.let { onSelect(it.path) } }, enabled = listing != null) {
                Text("Use this folder")
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Close") } },
    )

    pendingDownload?.let { entry ->
        val remote = listing?.let { childPath(it.path, entry.name) } ?: return@let
        AlertDialog(
            onDismissRequest = { pendingDownload = null },
            title = { Text("Download ${entry.name}?") },
            text = { Text("${humanBytes(entry.size)} will be saved to your device's Downloads.") },
            confirmButton = {
                TextButton(onClick = {
                    pendingDownload = null
                    transfer = "downloading ${entry.name}..."
                    saveToDownloads(ctx, entry.name) { out, finish ->
                        ws.downloadFile(
                            remotePath = remote,
                            sink = out::write,
                            onProgress = { sent, total ->
                                transfer = "downloading ${entry.name}... ${humanBytes(sent)}/${humanBytes(total)}"
                            },
                            onDone = { err ->
                                finish(err)
                                transfer = if (err != null) "download failed: $err" else "saved ${entry.name}"
                            },
                        )
                    }?.let { transfer = "download failed: $it" }
                }) { Text("Download") }
            },
            dismissButton = { TextButton(onClick = { pendingDownload = null }) { Text("Cancel") } },
        )
    }
}

/** [name], or "name (n).ext" with the first n not in [taken]: an upload never replaces a file already on the PC. */
internal fun freeName(name: String, taken: Collection<String>): String {
    val lower = taken.mapTo(HashSet()) { it.lowercase() }
    if (name.lowercase() !in lower) return name
    val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
    return generateSequence(1) { it + 1 }.map { "${name.substring(0, dot)} ($it)${name.substring(dot)}" }.first { it.lowercase() !in lower }
}

internal fun queryDisplayName(ctx: Context, uri: Uri): String {
    val raw = ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
        if (c.moveToFirst()) {
            val idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (idx >= 0) c.getString(idx) else null
        } else null
    } ?: uri.lastPathSegment ?: "upload.bin"
    return sanitizeDisplayName(raw, "upload.bin")
}

/** Opens a sink in the public Downloads collection and hands back a finish() that closes it. */
internal inline fun saveToDownloads(ctx: Context, fileName: String, crossinline use: (java.io.OutputStream, (String?) -> Unit) -> Unit): String? {
    val values = android.content.ContentValues().apply {
        put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, fileName)
        put(android.provider.MediaStore.MediaColumns.MIME_TYPE, "application/octet-stream")
    }
    val uri = ctx.contentResolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
        ?: return "could not create download entry"
    val out = ctx.contentResolver.openOutputStream(uri)
    if (out == null) {
        ctx.contentResolver.delete(uri, null, null)
        return "could not open output stream"
    }
    use(out) { err ->
        try {
            out.close()
        } catch (_: java.io.IOException) {
        }
        if (err != null) ctx.contentResolver.delete(uri, null, null)
    }
    return null
}

/** Saves PC files to the phone's Downloads one after another, reporting progress and the outcome through [status]. */
internal fun saveAllToDownloads(ctx: Context, ws: WsClient, items: List<Pair<String, String>>, status: (String) -> Unit, i: Int = 0) {
    if (i == items.size) { status("Saved ${items.size} to Downloads"); return }
    val (path, name) = items[i]
    saveToDownloads(ctx, name) { out, finish ->
        ws.downloadFile(path, out::write,
            onProgress = { n, _ -> status("Saving $name (${i + 1}/${items.size}) · ${sizeText(n)}") },
            onDone = { err -> finish(err); if (err != null) status("Saving $name failed: $err") else saveAllToDownloads(ctx, ws, items, status, i + 1) })
    }?.let { status("Saving $name failed: $it") }
}
