package com.yasha.pocketdesk

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/** A daemon manifest. */
data class Manifest(
    val id: String,
    val name: String,
    val bin: String?,
    val adapter: String = ADAPTER_TERMINAL,
    val chat: Boolean = false,
    /** Account commands the manifest declares: status, login, logout. */
    val auth: Set<String> = emptySet(),
) {
    val isGui: Boolean get() = adapter == ADAPTER_GUI

    companion object {
        const val ADAPTER_TERMINAL = "terminal"
        const val ADAPTER_GUI = "gui"
    }
}

data class ToolInfo(
    val manifest: Manifest,
    val installed: Boolean?,
    val version: String?,
    val installing: Boolean,
)

data class SessionSummary(val id: String, val harnessId: String, val cwd: String)

/** An application found on the PC that ships no manifest. */
data class AppEntry(val name: String, val path: String, val kind: String) {
    val isGui: Boolean get() = kind == "gui"
}

sealed interface ChatItem {
    data class User(val text: String) : ChatItem
    data class Assistant(val text: String) : ChatItem
    /** [toolId] ties a call shown when it started to the same call once its input is complete. */
    data class Tool(val name: String, val detail: String, val toolId: String? = null) : ChatItem
    data class ToolResult(val text: String) : ChatItem
    data class System(val text: String) : ChatItem
}

data class ChatSummary(
    val id: String,
    val harnessId: String,
    val cwd: String,
    val state: String,
    val preview: String,
)

/** A conversation an agent saved on the PC; [app] is where it ran (CLI, VS Code, Cursor, ...), [gui] the manifest that opens that app. */
data class HistoryEntry(
    val agent: String,
    val app: String,
    val id: String,
    val title: String,
    val cwd: String,
    val updated: Long,
    val resumable: Boolean,
    val gui: String?,
) {
    /** Written to in the last two minutes: most likely still open on the PC, where resuming it would fork the session. */
    fun inUse(now: Long = System.currentTimeMillis()) = now - updated < 120_000
}

/** What a chat's agent reported at session start: its model, permission mode and slash commands, plus the daemon's own commands. */
data class ChatInfo(val model: String?, val permissionMode: String?, val commands: List<String>, val pocketdesk: List<Pair<String, String>>)

/** An agent's skills and custom commands (name, description) and its editable settings files. */
data class AgentPanel(val agent: String, val skills: List<Pair<String, String>>, val commands: List<Pair<String, String>>, val files: List<AgentFile>)
data class AgentFile(val name: String, val exists: Boolean, val size: Long)
/** The text of one skill, command or settings file; [kind] is skill, command or file. */
data class AgentDoc(val agent: String, val kind: String, val name: String, val content: String)

/** An agent's login on the PC and the accounts saved there for switching; never a token. */
data class AgentAccounts(val agent: String, val signedIn: Boolean, val email: String?, val saved: List<SavedAccount>)
data class SavedAccount(val id: String, val label: String, val email: String?, val current: Boolean)

data class FsEntry(val name: String, val isDir: Boolean, val size: Long?, val mtime: Long? = null)

/** Outcome of a mkdir, rename or delete on the PC. */
data class FsResult(val op: String, val path: String, val ok: Boolean, val error: String?)

/** An agent's tool call waiting for a decision from the phone. [input] is the tool's raw arguments. */
data class Proposal(
    val id: String,
    val kind: String,
    val summary: String,
    val tool: String,
    val input: JsonObject,
    val cwd: String,
    val agentSession: String,
    val owner: String,
)

/** Name matches below a folder on the PC. */
data class FsFound(val root: String, val query: String, val items: List<PcFile>, val truncated: Boolean)

data class FbSkill(val name: String, val description: String, val dir: String)

/** A Freebuff account saved on the PC; its session token never leaves the PC. */
data class FbAccount(val email: String, val name: String, val current: Boolean)
data class FbConfig(val name: String, val size: Long, val mtime: String)

/** One captured desktop frame: base64 JPEG, full virtual-screen geometry. */
data class DesktopFrame(val base64: String, val width: Int, val height: Int)

/** One capture method the PC measured, as it advertises it; only proven methods are listed. */
data class CaptureChoice(val id: String, val label: String, val note: String, val current: Boolean)

/** A file or folder on the PC clipboard. */
data class PcFile(val path: String, val name: String, val size: Long?, val dir: Boolean)

/** PC clipboard content; [requested] is false when the PC copied something on its own. */
data class PcClip(val kind: String, val text: String?, val png: String?, val files: List<PcFile>, val requested: Boolean)

/** A screen the PC can show: itself, a phone on it, another PC, or one of that PC's own (id "pc:<id>/adb:<serial>"). */
data class DesktopSource(val id: String, val name: String, val os: String?, val kind: String, val online: Boolean)

/** One Ctrl+C seen by clippy: what was typed since the last capture, and the system clipboard. */
data class ClippyCapture(val window: String, val text: String, val typed: String, val at: String) {
    /** The text worth pasting: the typed buffer first, because a game's copy may never reach Windows. */
    val body: String get() = typed.ifBlank { text }
}

/** clippy state as the daemon reports it. */
data class ClippyState(
    val running: Boolean = false,
    val installed: Boolean = false,
    val dir: String = "",
    val history: List<ClippyCapture> = emptyList(),
)

/** The PC pointer in picture pixels; [shape] is a CSS cursor name such as "arrow" or "text". */
data class DesktopCursor(val x: Int, val y: Int, val shape: String, val fx: Double? = null, val fy: Double? = null)

data class FsListing(val path: String, val parent: String?, val items: List<FsEntry>, val home: String? = null)


/** The daemon's own SSH listeners, addressed by protocol prefix. */
val SSH_SERVERS = listOf("bastion", "sshserver")

const val LINE_BREAK = "\n"

/** One saved SSH/SFTP/VNC target. `keyId` selects key auth; absent means password. */
data class SshProfile(
    val id: String,
    val name: String,
    val host: String,
    val port: Int,
    val username: String,
    val keyId: String?,
)

data class SshKey(val id: String, val name: String, val type: String, val fingerprint: String)

data class KnownHost(val keyId: String, val type: String, val fingerprint: String)

/** Start/stop state of one of the daemon's own SSH listeners. */
data class ServerStat(val running: Boolean, val port: Int?, val activeSessions: Int, val totalUsers: Int)

data class DoctorCheck(val name: String, val ok: Boolean, val detail: String, val hint: String?)

data class GitFile(val state: String, val path: String)

data class GitStatus(val ok: Boolean, val branch: String, val upstream: String?, val files: List<GitFile>, val error: String?)

sealed interface RhEvent {
    data class Created(val id: String) : RhEvent
    data class Exit(val id: String, val harnessId: String, val code: Int) : RhEvent
    data class Failure(val message: String) : RhEvent
    data class TrustNeeded(val fingerprint: String) : RhEvent

    /** A GUI app started on the PC; the phone follows it on the desktop view. */
    data class GuiOpened(val name: String) : RhEvent

    /** A host key seen for the first time, or one that no longer matches. */
    data class HostKeySeen(val host: String, val fingerprint: String, val changed: Boolean) : RhEvent

    /** Result of a profile_connect attempt — the SSH screen reports both ways. */
    data class SshConnect(val ok: Boolean, val detail: String) : RhEvent

    data class ApprovalNeeded(val proposal: Proposal) : RhEvent
    data class ApprovalGone(val id: String) : RhEvent

    data class PowerDone(val action: String, val ok: Boolean, val error: String?) : RhEvent

    /** A phone_* request from the PC side; [PhoneShare] acts on it with the app context. */
    data class Phone(val type: String, val msg: JsonObject) : RhEvent
}

// Typed reads that yield null for a missing or wrongly typed field instead of throwing on a malformed message.
fun str(o: JsonObject, key: String): String? = (o[key] as? JsonPrimitive)?.contentOrNull
fun bool(o: JsonObject, key: String): Boolean? = (o[key] as? JsonPrimitive)?.booleanOrNull
fun num(o: JsonObject, key: String): Long? = (o[key] as? JsonPrimitive)?.longOrNull

object Proto {

    private fun obj(build: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit) =
        buildJsonObject(build).toString()

    val CAPS = listOf("audio_stream", "input_datagram")
    const val PROTOCOL_VERSION = 4

    fun hello(token: String, totp: String? = null, password: String? = null) = obj {
        put("type", "hello"); put("token", token); totp?.let { put("totp", it) }
        password?.takeIf { it.isNotEmpty() }?.let { put("password", it) }
        put("protocolVersion", PROTOCOL_VERSION)
        put("name", android.os.Build.MODEL); put("platform", "android")
        put("caps", JsonArray(CAPS.map { JsonPrimitive(it) }))
    }
    fun detect() = obj { put("type", "detect") }
    fun phoneShareStart(w: Int, h: Int, control: Boolean) = obj {
        put("type", "phone_share_start"); put("w", w); put("h", h); put("control", control)
    }
    fun phoneShareStop() = obj { put("type", "phone_share_stop") }
    fun phoneFsResult(rid: Long, reply: JsonObject) = obj {
        put("type", "phone_fs_result"); put("rid", rid)
        for ((k, v) in reply) put(k, v)
    }
    /** [apps] are (package, label, live pane slot or null). */
    fun phoneApps(active: Pair<String, String>?, apps: List<Triple<String, String, Int?>>) = obj {
        put("type", "phone_apps")
        active?.let { (pkg, label) -> put("active", buildJsonObject { put("pkg", pkg); put("label", label) }) }
        put("apps", kotlinx.serialization.json.buildJsonArray {
            for ((pkg, label, slot) in apps) add(buildJsonObject { put("pkg", pkg); put("label", label); slot?.let { put("slot", it) } })
        })
    }
    fun install(id: String) = obj { put("type", "install"); put("id", id) }
    fun guiOpen(id: String, cwd: String) = obj {
        put("type", "gui_open"); put("harness", id); put("cwd", cwd)
    }

    fun auth(op: String, harness: String, cwd: String) = obj {
        put("type", "auth_$op"); put("harness", harness); put("cwd", cwd)
    }

    fun guiOpenPath(path: String, cwd: String) = obj {
        put("type", "gui_open"); put("path", path); put("cwd", cwd)
    }

    fun create(harness: String, cwd: String, worktree: Boolean = false) = obj {
        put("type", "create"); put("harness", harness); put("cwd", cwd)
        if (worktree) put("worktree", true)
    }

    fun createPath(path: String, cwd: String) = obj {
        put("type", "create"); put("path", path); put("cwd", cwd)
    }

    fun appsDiscover(q: String, refresh: Boolean, guiOnly: Boolean = false) = obj {
        put("type", "apps_discover"); put("q", q); put("refresh", refresh); if (guiOnly) put("kind", "gui")
    }

    fun attach(id: String) = obj { put("type", "attach"); put("id", id) }
    fun attachSince(id: String, since: Long) = obj {
        put("type", "attach"); put("id", id); put("since", since)
    }
    fun detach(id: String) = obj { put("type", "detach"); put("id", id) }
    fun input(id: String, dataB64: String) = obj {
        put("type", "in"); put("id", id); put("data", dataB64)
    }


    fun kill(id: String) = obj { put("type", "kill"); put("id", id) }

    // ── Desktop control (AnyDesk-style watch + full input) ──
    fun desktopStart(quality: Int) = obj { put("type", "desktop_start"); put("quality", quality) }
    fun desktopStartVideo(preset: String, monitor: Int, viewOnly: Boolean, codecs: List<String> = emptyList(), audio: Boolean = false, source: String = "local") = obj {
        put("type", "desktop_start"); put("video", true); put("preset", preset); put("monitor", monitor)
        if (source != "local") put("source", source)
        if (viewOnly) put("viewOnly", true)
        if (codecs.isNotEmpty()) put("codecs", JsonArray(codecs.map { JsonPrimitive(it) }))
        if (audio) put("audio", true)
    }
    fun desktopMonitors() = obj { put("type", "desktop_monitors") }
    // Selecting how a game window is captured. "auto" walks the ladder and reports
    // which rung worked; the rest pin one method so a mode that works is repeatable.
    fun desktopCapture(mode: String? = null) = obj {
        put("type", "desktop_capture")
        if (mode != null) put("mode", mode)
    }
    // Runs the same control/gate/reverse comparison the desk probe runs, against the
    // window the PC picked, and answers with the measured numbers.
    fun desktopCaptureCheck(mode: String? = null) = obj {
        put("type", "desktop_capture_check")
        if (mode != null) put("mode", mode)
    }
    fun desktopNav(key: String) = obj { put("type", "desktop_nav"); put("key", key) }
    fun sourcesList(of: String? = null) = obj { put("type", "sources_list"); if (of != null) put("of", of) }
    fun desktopPing(t: Long) = obj { put("type", "desktop_ping"); put("t", t) }
    fun desktopPong(t: Long, server: Long) = obj { put("type", "desktop_pong"); put("t", t); put("server", server) }
    fun clipboardGet() = obj { put("type", "clipboard_get") }
    fun clipboardSet(text: String?, png: String? = null, files: List<String>? = null, paste: Boolean = false) = obj {
        put("type", "clipboard_set")
        if (text != null) put("text", text)
        if (png != null) put("png", png)
        if (files != null) put("files", JsonArray(files.map { JsonPrimitive(it) }))
        if (paste) put("paste", true)
    }
    fun desktopStop() = obj { put("type", "desktop_stop") }
    fun desktopMouse(
        x: Int?, y: Int?, click: String?, wheel: Int?, press: String? = null, button: String? = null, hwheel: Int? = null,
        frac: Pair<Double, Double>? = null,
    ) = obj {
        put("type", "desktop_mouse")
        if (x != null && y != null) { put("x", x); put("y", y) }
        if (frac != null) { put("fx", frac.first); put("fy", frac.second) }
        if (click != null) put("click", click)
        if (wheel != null) put("wheel", wheel)
        if (hwheel != null) put("hwheel", hwheel)
        if (press != null) put("press", press)
        if (button != null) put("button", button)
    }
    fun desktopKey(vk: Int, modifiers: List<String>, press: String? = null) = obj {
        put("type", "desktop_key"); put("key", vk)
        put("modifiers", JsonArray(modifiers.map { JsonPrimitive(it) }))
        if (press != null) put("press", press)
    }
    fun desktopType(text: String) = obj { put("type", "desktop_type"); put("text", text) }
    // clippy: Ctrl+C capture from apps whose copy never reaches the Windows clipboard.
    fun clippyStart() = obj { put("type", "clippy_start") }
    fun clippyStop() = obj { put("type", "clippy_stop") }
    fun clippyStatus() = obj { put("type", "clippy_status") }
    fun clippyInstall() = obj { put("type", "clippy_install") }
    fun clippySetDir(dir: String) = obj { put("type", "clippy_setdir"); put("dir", dir) }
    fun clippyLatest() = obj { put("type", "clippy_latest") }
    fun clippyPaste(paste: Boolean, at: String? = null) = obj {
        put("type", "clippy_paste"); if (paste) put("paste", true); if (at != null) put("at", at)
    }
    fun remoteMove(dx: Float, dy: Float) = obj { put("type", "remote_input"); put("kind", "move"); put("dx", dx); put("dy", dy) }
    fun remoteClick(button: String) = obj { put("type", "remote_input"); put("kind", "click"); put("button", button) }
    fun remotePress(button: String, down: Boolean) = obj { put("type", "remote_input"); put("kind", "press"); put("button", button); put("press", if (down) "down" else "up") }
    fun remoteWheel(wheel: Int, hwheel: Int) = obj { put("type", "remote_input"); put("kind", "wheel"); put("wheel", wheel); put("hwheel", hwheel) }
    fun remoteText(text: String) = obj { put("type", "remote_input"); put("kind", "text"); put("text", text) }
    fun deckKey(vk: Int, mods: List<String> = emptyList()) = obj {
        put("type", "deck_key"); put("key", vk)
        put("modifiers", JsonArray(mods.map { JsonPrimitive(it) }))
    }

    // ── Freebuff control (fb_*) ──
    fun fbStatus() = obj { put("type", "fb_status") }
    fun fbSkillList() = obj { put("type", "fb_skill_list") }
    fun fbSkillGet(name: String) = obj { put("type", "fb_skill_get"); put("name", name) }
    fun fbSkillRun(name: String, harness: String, args: String?) = obj {
        put("type", "fb_skill_run"); put("name", name); put("harness", harness)
        if (args != null) put("args", args)
    }
    fun fbConfigList() = obj { put("type", "fb_config_list") }
    fun fbConfigGet(name: String) = obj { put("type", "fb_config_get"); put("name", name) }
    fun fbConfigSet(name: String, patchJson: String) = obj {
        put("type", "fb_config_set"); put("name", name)
        put("patch", Json.parseToJsonElement(patchJson))
    }
    fun fbAuthStatus() = obj { put("type", "fb_auth_status") }
    fun fbAuthLogout() = obj { put("type", "fb_auth_logout"); put("confirm", "CLEAR") }
    fun fbAccounts() = obj { put("type", "fb_accounts") }
    fun fbAccountSwitch(email: String) = obj { put("type", "fb_account_switch"); put("email", email) }
    fun fbAccountForget(email: String) = obj { put("type", "fb_account_forget"); put("email", email) }
    fun fbAppOpen() = obj { put("type", "fb_app_open") }
    fun fbAppQuit() = obj { put("type", "fb_app_quit") }

    // ── Model selection ──
    fun modelList(chatId: String) = obj { put("type", "model_list"); put("id", chatId) }
    fun chatModelSet(chatId: String, model: String?) = obj {
        put("type", "chat_model_set"); put("id", chatId)
        if (model != null) put("model", model)
    }

    fun chatSession(harness: String, cwd: String, prompt: String?, worktree: Boolean = false) = obj {
        put("type", "chatsession"); put("harness", harness); put("cwd", cwd)
        if (worktree) put("worktree", true)
        if (!prompt.isNullOrBlank()) put("prompt", prompt)
    }

    /** [model] and [mode] apply to this message only; a model of "" asks for the CLI's default. */
    fun chatMsg(id: String, text: String, model: String? = null, mode: String? = null) = obj {
        put("type", "chatmsg"); put("id", id); put("text", text)
        model?.let { put("model", it) }
        mode?.let { put("mode", it) }
    }

    fun chatCancel(id: String) = obj { put("type", "chatcancel"); put("id", id) }
    fun fs(path: String?, hidden: Boolean = false, rid: Long? = null) = obj { put("type", "fs"); put("path", path ?: ""); if (hidden) put("hidden", true); rid?.let { put("rid", it) } }
    fun fsOp(op: String, path: String, to: String? = null) = obj {
        put("type", "fs_op"); put("op", op); put("path", path); to?.let { put("to", it) }
    }
    fun approve(id: String, all: Boolean) = obj { put("type", "approve"); put("id", id); if (all) put("all", true) }
    fun reject(id: String) = obj { put("type", "reject"); put("id", id) }
    fun proposalList() = obj { put("type", "proposal_list") }
    fun accountsList(agent: String) = obj { put("type", "accounts_list"); put("agent", agent) }
    fun accountSave(agent: String, label: String) = obj { put("type", "account_save"); put("agent", agent); put("label", label) }
    fun accountSwitch(agent: String, id: String) = obj { put("type", "account_switch"); put("agent", agent); put("id", id) }
    fun accountForget(agent: String, id: String) = obj { put("type", "account_forget"); put("agent", agent); put("id", id) }
    fun agentPanel(agent: String) = obj { put("type", "agent_panel"); put("agent", agent) }
    fun agentDoc(agent: String, kind: String, name: String) = obj { put("type", "agent_doc"); put("agent", agent); put("kind", kind); put("name", name) }
    fun agentFileSet(agent: String, name: String, content: String) = obj {
        put("type", "agent_file_set"); put("agent", agent); put("name", name); put("content", content)
    }
    fun historyList() = obj { put("type", "history_list") }
    fun recordingsList() = obj { put("type", "recordings_list") }
    fun recordingGet(name: String) = obj { put("type", "recording_get"); put("name", name) }
    fun historyGet(agent: String, id: String) = obj { put("type", "history_get"); put("agent", agent); put("id", id) }
    fun historyResume(agent: String, id: String, terminal: Boolean) = obj {
        put("type", "history_resume"); put("agent", agent); put("id", id); if (terminal) put("mode", "terminal")
    }
    fun pcPower(action: String) = obj { put("type", "pc_power"); put("action", action) }
    fun pcAudio(on: Boolean) = obj { put("type", "pc_audio"); put("on", on) }
    fun chatPermission(id: String, mode: String) = obj { put("type", "chat_permission"); put("id", id); put("mode", mode) }
    fun fsZip(path: String) = obj { put("type", "fs_zip"); put("path", path) }
    fun fsThumb(path: String, size: Int) = obj { put("type", "fs_thumb"); put("path", path); put("size", size) }
    fun fsSearch(path: String, query: String) = obj { put("type", "fs_search"); put("path", path); put("q", query) }
    fun fread(path: String, offset: Long) = obj {
        put("type", "fread"); put("path", path); put("offset", offset)
    }

    fun fwrite(path: String, chunkB64: String, append: Boolean) = obj {
        put("type", "fwrite"); put("path", path); put("data", chunkB64); put("append", append)
    }


    // ── SSH: profiles, keys, known hosts, the daemon's own listeners ──
    fun profileList() = obj { put("type", "profile_list") }
    fun profileCreate(name: String, host: String, port: Int, username: String, keyId: String?) = obj {
        put("type", "profile_create"); put("name", name); put("host", host); put("port", port)
        put("username", username); put("authMethod", if (keyId != null) "key" else "password")
        put("protocols", JsonArray(listOf(JsonPrimitive("ssh"), JsonPrimitive("sftp"), JsonPrimitive("vnc"))))
        if (keyId != null) put("keyId", keyId)
    }
    fun profileDelete(id: String) = obj { put("type", "profile_delete"); put("id", id) }
    fun profileConnect(id: String, protocol: String, secret: String?, usesKey: Boolean) = obj {
        put("type", "profile_connect"); put("id", id); put("protocol", protocol)
        if (!secret.isNullOrEmpty()) put(if (usesKey) "passphrase" else "password", secret)
    }
    fun sshKeyList() = obj { put("type", "sshkey_list") }
    fun sshKeyGenerate(algo: String, name: String, passphrase: String?) = obj {
        put("type", "sshkey_generate"); put("algo", algo); put("name", name)
        if (!passphrase.isNullOrEmpty()) put("passphrase", passphrase)
    }
    fun sshKeyDelete(id: String) = obj { put("type", "sshkey_delete"); put("id", id) }
    fun hostKeyList() = obj { put("type", "hostkey_list") }
    fun mprotoStatus() = obj { put("type", "mproto_status") }
    fun serverStart(kind: String, port: Int, host: String) = obj {
        put("type", kind + "_start"); put("port", port); put("host", host)
    }
    fun serverStop(kind: String) = obj { put("type", kind + "_stop") }
    fun serverStats(kind: String) = obj { put("type", kind + "_stats") }

    // ── Tools: doctor + git ──
    fun doctor() = obj { put("type", "doctor") }
    fun gitStatus(cwd: String) = obj { put("type", "git_status"); put("cwd", cwd) }
    fun gitLog(cwd: String, limit: Int) = obj { put("type", "git_log"); put("cwd", cwd); put("limit", limit) }
    fun gitDiff(cwd: String) = obj { put("type", "git_diff"); put("cwd", cwd) }

    fun parseTools(el: JsonElement?): List<ToolInfo> {
        // welcome sends `manifests`; rescan broadcasts send `items`.
        val o = el as? JsonObject ?: return emptyList()
        val arr = (o["items"] as? JsonArray) ?: (o["manifests"] as? JsonArray) ?: return emptyList()
        return arr.mapNotNull { e ->
            val o = e as? JsonObject ?: return@mapNotNull null
            val m = o["manifest"] as? JsonObject ?: return@mapNotNull null
            val id = str(m, "id") ?: return@mapNotNull null
            ToolInfo(
                manifest = Manifest(
                    id = id,
                    name = str(m, "name") ?: id,
                    bin = str(m, "bin"),
                    adapter = str(m, "adapter") ?: Manifest.ADAPTER_TERMINAL,
                    // The daemon treats a chat adapter as present only when the
                    // manifest carries the runtime args for it.
                    chat = (m["chat"] as? JsonObject)?.containsKey("args") == true,
                    auth = (m["auth"] as? JsonObject)?.keys ?: emptySet(),
                ),
                installed = bool(o, "installed"),
                version = str(o, "version"),
                installing = bool(o, "installing") ?: false,
            )
        }
    }

    fun parseApps(el: JsonElement?): List<AppEntry> {
        val arr = (el as? JsonObject)?.get("items") as? JsonArray ?: return emptyList()
        return arr.mapNotNull { e ->
            val o = e as? JsonObject ?: return@mapNotNull null
            AppEntry(
                name = str(o, "name") ?: return@mapNotNull null,
                path = str(o, "path") ?: return@mapNotNull null,
                kind = str(o, "kind") ?: "cli",
            )
        }
    }

    fun parseSessions(el: JsonElement?): List<SessionSummary> {
        // welcome sends `sessions`; refreshes broadcast `items`.
        val o = el as? JsonObject ?: return emptyList()
        val arr = (o["items"] as? JsonArray) ?: (o["sessions"] as? JsonArray) ?: return emptyList()
        return arr.mapNotNull { e ->
            val o = e as? JsonObject ?: return@mapNotNull null
            if (str(o, "kind") == "chat") return@mapNotNull null
            SessionSummary(
                id = str(o, "id") ?: return@mapNotNull null,
                harnessId = str(o, "harnessId") ?: "",
                cwd = str(o, "cwd") ?: "",
            )
        }
    }

    fun parseChats(el: JsonElement?): List<ChatSummary> {
        // welcome sends `sessions` (mixed kinds); refreshes broadcast `items`.
        val o = el as? JsonObject ?: return emptyList()
        val arr = (o["items"] as? JsonArray) ?: (o["sessions"] as? JsonArray) ?: return emptyList()
        return arr.mapNotNull { e ->
            val o = e as? JsonObject ?: return@mapNotNull null
            if (str(o, "kind") != "chat") return@mapNotNull null
            ChatSummary(
                id = str(o, "id") ?: return@mapNotNull null,
                harnessId = str(o, "harnessId") ?: "",
                cwd = str(o, "cwd") ?: "",
                state = str(o, "state") ?: "idle",
                preview = str(o, "preview") ?: "",
            )
        }
    }

    fun parseChatReplay(arr: JsonElement?): List<ChatItem> {
        val items = arr as? JsonArray ?: return emptyList()
        return items.mapNotNull { e ->
            val o = e as? JsonObject ?: return@mapNotNull null
            when (str(o, "role")) {
                "user" -> ChatItem.User(str(o, "text") ?: "")
                "assistant" -> ChatItem.Assistant(str(o, "text") ?: "")
                "tool" -> ChatItem.Tool(name = str(o, "name") ?: "", detail = str(o, "detail") ?: "", toolId = str(o, "toolId"))
                "toolresult" -> ChatItem.ToolResult(str(o, "text") ?: "")
                "system" -> ChatItem.System(str(o, "text") ?: "")
                else -> null
            }
        }
    }

    fun parseFs(el: JsonElement?): FsListing? {
        val o = el as? JsonObject ?: return null
        if (o["error"] != null) return null
        val items = (o["items"] as? JsonArray)
            ?.mapNotNull { e ->
                val it = e as? JsonObject ?: return@mapNotNull null
                FsEntry(
                    name = str(it, "name") ?: return@mapNotNull null,
                    isDir = bool(it, "dir") ?: false,
                    size = (it["size"] as? JsonPrimitive)?.longOrNull,
                    mtime = (it["mtime"] as? JsonPrimitive)?.longOrNull,
                )
            }
            ?: return null
        return FsListing(path = str(o, "path") ?: "", parent = str(o, "parent"), items = items, home = str(o, "home"))
    }

    fun parseProposal(el: JsonElement?): Proposal? {
        val o = el as? JsonObject ?: return null
        val detail = o["detail"] as? JsonObject ?: return null
        return Proposal(
            id = str(o, "id") ?: return null,
            kind = str(o, "type") ?: "",
            summary = str(o, "summary") ?: "",
            tool = str(detail, "tool") ?: "",
            input = detail["input"] as? JsonObject ?: JsonObject(emptyMap()),
            cwd = str(detail, "cwd") ?: "",
            agentSession = str(detail, "agentSession") ?: "",
            owner = str(o, "sessionId") ?: "",
        )
    }

    fun parseHistoryEntry(o: JsonObject): HistoryEntry? = HistoryEntry(
        agent = str(o, "agent") ?: return null,
        app = str(o, "app") ?: "",
        id = str(o, "id") ?: return null,
        title = str(o, "title") ?: "",
        cwd = str(o, "cwd") ?: "",
        updated = (o["updated"] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()?.toLong() ?: 0L,
        resumable = bool(o, "resumable") ?: false,
        gui = str(o, "gui"),
    )

    fun parseChatInfo(m: JsonObject) = ChatInfo(
        model = str(m, "model"),
        permissionMode = str(m, "permissionMode"),
        commands = (m["commands"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull } ?: emptyList(),
        pocketdesk = named(m["pocketdesk"]),
    )

    private fun named(el: JsonElement?) = items(el?.let { JsonObject(mapOf("items" to it)) }).mapNotNull { o -> str(o, "name")?.let { it to (str(o, "description") ?: "") } }

    fun parseAgentPanel(m: JsonObject): AgentPanel? = AgentPanel(
        agent = str(m, "agent") ?: return null,
        skills = named(m["skills"]),
        commands = named(m["commands"]),
        files = items(m["files"]?.let { JsonObject(mapOf("items" to it)) }).mapNotNull { o ->
            AgentFile(str(o, "name") ?: return@mapNotNull null, bool(o, "exists") ?: false, num(o, "size") ?: 0L)
        },
    )

    fun parseAccounts(m: JsonObject): AgentAccounts? = AgentAccounts(
        agent = str(m, "agent") ?: return null,
        signedIn = bool(m, "signedIn") ?: false,
        email = str(m, "email"),
        saved = items(m["saved"]?.let { JsonObject(mapOf("items" to it)) }).mapNotNull { o ->
            SavedAccount(str(o, "id") ?: return@mapNotNull null, str(o, "label") ?: "", str(o, "email"), bool(o, "current") ?: false)
        },
    )

    fun parseHistory(m: JsonObject): List<HistoryEntry> = items(m).mapNotNull(::parseHistoryEntry)

    fun parseFsFound(o: JsonObject): FsFound = FsFound(
        root = str(o, "path") ?: "",
        query = str(o, "q") ?: "",
        items = (o["items"] as? JsonArray)?.mapNotNull { e ->
            val it = e as? JsonObject ?: return@mapNotNull null
            PcFile(str(it, "path") ?: return@mapNotNull null, str(it, "name") ?: "", (it["size"] as? JsonPrimitive)?.longOrNull, bool(it, "dir") ?: false)
        } ?: emptyList(),
        truncated = bool(o, "truncated") ?: false,
    )


    private fun items(el: JsonElement?): List<JsonObject> =
        ((el as? JsonObject)?.get("items") as? JsonArray)?.filterIsInstance<JsonObject>() ?: emptyList()

    fun parseProfiles(el: JsonElement?): List<SshProfile> = items(el).mapNotNull {
        SshProfile(
            id = str(it, "id") ?: return@mapNotNull null,
            name = str(it, "name") ?: "",
            host = str(it, "host") ?: "",
            port = (it["port"] as? JsonPrimitive)?.intOrNull ?: 22,
            username = str(it, "username") ?: "",
            keyId = str(it, "keyId"),
        )
    }

    fun parseSshKeys(el: JsonElement?): List<SshKey> = items(el).mapNotNull {
        SshKey(
            id = str(it, "id") ?: return@mapNotNull null,
            name = str(it, "name") ?: "",
            type = str(it, "type") ?: "",
            fingerprint = str(it, "fingerprint") ?: "",
        )
    }

    fun parseHostKeys(el: JsonElement?): List<KnownHost> = items(el).mapNotNull {
        KnownHost(
            keyId = str(it, "keyId") ?: return@mapNotNull null,
            type = str(it, "type") ?: "",
            fingerprint = str(it, "fingerprint") ?: "",
        )
    }

    fun parseServerStat(m: JsonObject) = ServerStat(
        running = bool(m, "running") ?: false,
        port = (m["port"] as? JsonPrimitive)?.intOrNull,
        activeSessions = (m["activeSessions"] as? JsonPrimitive)?.intOrNull ?: 0,
        totalUsers = (m["totalUsers"] as? JsonPrimitive)?.intOrNull ?: 0,
    )

    fun parseDoctor(m: JsonObject): List<DoctorCheck> =
        (m["checks"] as? JsonArray)?.filterIsInstance<JsonObject>()?.mapNotNull {
            DoctorCheck(
                name = str(it, "name") ?: return@mapNotNull null,
                ok = bool(it, "ok") ?: false,
                detail = str(it, "detail") ?: "",
                hint = str(it, "hint"),
            )
        } ?: emptyList()

    fun parseGitStatus(m: JsonObject) = GitStatus(
        ok = bool(m, "ok") ?: false,
        branch = str(m, "branch") ?: "",
        upstream = str(m, "upstream"),
        files = (m["files"] as? JsonArray)?.filterIsInstance<JsonObject>()?.map {
            GitFile(state = str(it, "x") ?: "", path = str(it, "path") ?: "")
        } ?: emptyList(),
        error = str(m, "error"),
    )

    fun exitCode(m: JsonObject): Int = (m["code"] as? JsonPrimitive)?.intOrNull ?: 0
}

/** Keeps an untrusted SAF display name to one safe child segment. */
fun sanitizeDisplayName(name: String, fallback: String = "file"): String {
    val cleaned = name.replace(Regex("[\\\\/:*?\"<>|\\x00-\\x1F]"), "_")
        .trim()
        .trimEnd('.', ' ')
    return cleaned.takeIf { it.isNotEmpty() && it != "." && it != ".." } ?: fallback
}

/** Joins a remote child path using the separator the daemon's own listing uses (Windows or POSIX host). */
fun childPath(dir: String, name: String): String {
    val sep = if (dir.contains('\\')) '\\' else '/'
    return dir.trimEnd('\\', '/') + sep + name
}
