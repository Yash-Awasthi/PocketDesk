package com.yasha.pocketdesk.ui

import android.content.Intent
import android.speech.RecognizerIntent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.yasha.pocketdesk.Proposal
import com.yasha.pocketdesk.WsClient
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** The oldest waiting tool call outside the chat on screen (that one shows its own inline). Hidden when nothing waits. */
@Composable
fun ApprovalCard(ws: WsClient, modifier: Modifier = Modifier) {
    val waiting = ws.proposals.filter { it.owner != ws.viewingChat }
    val p = waiting.firstOrNull() ?: return
    ProposalCard(ws, p, more = waiting.size - 1, modifier = modifier)
}

/** One tool call waiting for a decision: what it would do, with Deny, Allow and Allow all. */
@Composable
fun ProposalCard(ws: WsClient, p: Proposal, more: Int = 0, modifier: Modifier = Modifier) {
    var expanded by remember(p.id) { mutableStateOf(false) }
    var heard by remember(p.id) { mutableStateOf<String?>(null) }
    var voiceFor by remember { mutableStateOf<String?>(null) }
    val decide = { d: Decision ->
        when (d) {
            Decision.Allow -> ws.approve(p.id)
            Decision.All -> if (p.agentSession.isNotEmpty()) ws.approve(p.id, all = true) else ws.approve(p.id)
            Decision.Deny -> ws.reject(p.id)
        }
    }
    val listen = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val said = r.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS).orEmpty()
        val d = said.firstNotNullOfOrNull(::voiceDecision)
        val target = ws.proposals.firstOrNull { it.id == voiceFor }
        voiceFor = null
        if (target == null) {
            heard = "That approval is no longer waiting"
        } else if (d != null) {
            when (d) {
                Decision.Allow -> ws.approve(target.id)
                Decision.All -> if (target.agentSession.isNotEmpty()) ws.approve(target.id, all = true) else ws.approve(target.id)
                Decision.Deny -> ws.reject(target.id)
            }
        } else {
            heard = said.firstOrNull()?.let { "Heard \"$it\": say allow, deny or allow all" } ?: "Nothing heard"
        }
    }
    val chat = ws.chats.firstOrNull { it.id == p.owner }
    Card(
        modifier.fillMaxWidth().padding(8.dp),
        colors = CardDefaults.cardColors(containerColor = Color(0xFF2D2A1E)),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                "${p.tool.ifEmpty { "Agent" }} wants approval" + (if (more > 0) " · $more more waiting" else ""),
                style = MaterialTheme.typography.titleSmall,
                color = Color(0xFFE3B341),
            )
            listOfNotNull(chat?.harnessId, (chat?.cwd ?: p.cwd).takeIf { it.isNotEmpty() }).joinToString(" · ").takeIf { it.isNotEmpty() }?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Column(
                Modifier.fillMaxWidth().heightIn(max = if (expanded) 420.dp else 160.dp)
                    .background(Color(0xFF0D1117)).clickable { expanded = !expanded }.verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState()).padding(8.dp),
            ) {
                ToolPreview(p)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { ws.reject(p.id) }) { Text("Deny") }
                OutlinedButton(onClick = {
                    heard = null
                    voiceFor = p.id
                    runCatching {
                        listen.launch(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                            .putExtra(RecognizerIntent.EXTRA_PROMPT, "Allow, deny or allow all?"))
                    }.onFailure { heard = "No speech recognizer on this phone" }
                }) { Text("Voice") }
                Button(onClick = { ws.approve(p.id) }) { Text("Allow") }
                if (p.agentSession.isNotEmpty()) {
                    Button(
                        onClick = { ws.approve(p.id, all = true) },
                        colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.tertiary),
                    ) { Text("Allow all") }
                }
            }
            heard?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
    }
}

enum class Decision { Allow, All, Deny }

private val NEGATE = setOf("don't", "dont", "not", "never")
private val NO = setOf("no", "nope", "deny", "reject", "stop", "cancel")
private val YES = setOf("yes", "yeah", "yep", "allow", "approve", "accept", "ok", "okay", "sure", "go", "always")

/** What a spoken answer means for a waiting tool call; null when unclear, so a mishearing runs nothing. */
fun voiceDecision(said: String): Decision? {
    val w = said.lowercase().replace(Regex("[^a-z' ]"), " ").split(" ").filter { it.isNotBlank() }
    val yes = w.any { it in YES }
    val no = w.any { it in NO }
    return when {
        w.any { it in NEGATE } -> Decision.Deny
        no && yes -> null
        no -> Decision.Deny
        yes && ("all" in w || "always" in w) -> Decision.All
        yes -> Decision.Allow
        else -> null
    }
}

private val Mono = FontFamily.Monospace
private val Removed = Color(0xFFF85149)
private val Added = Color(0xFF3FB950)

@Composable
private fun Code(text: String, color: Color = Color(0xFFE6EDF3)) {
    Text(text, fontFamily = Mono, fontSize = 12.sp, color = color, softWrap = false)
}

/** Edits as a red/green diff, commands and other calls as their raw arguments. */
@Composable
private fun ToolPreview(p: Proposal) {
    val input = p.input
    fun s(key: String, o: JsonObject = input) = (o[key] as? JsonPrimitive)?.contentOrNull
    when (p.tool) {
        "Bash" -> Code("$ " + (s("command") ?: p.summary))
        "Edit" -> {
            s("file_path")?.let { Code(it, Color(0xFF8B949E)) }
            Diff(s("old_string").orEmpty(), s("new_string").orEmpty())
        }
        "MultiEdit" -> {
            s("file_path")?.let { Code(it, Color(0xFF8B949E)) }
            (input["edits"] as? JsonArray)?.forEach { e ->
                val o = e as? JsonObject ?: return@forEach
                Diff(s("old_string", o).orEmpty(), s("new_string", o).orEmpty())
                Code("⋯", Color(0xFF8B949E))
            }
        }
        "Write" -> {
            s("file_path")?.let { Code("new file " + it, Color(0xFF8B949E)) }
            s("content")?.lines()?.forEach { Code("+ $it", Added) }
        }
        else -> input.forEach { (k, v) ->
            Code("$k: " + ((v as? JsonPrimitive)?.contentOrNull ?: v.toString()))
        }
    }
}

@Composable
private fun Diff(old: String, new: String) {
    old.lines().forEach { Code("- $it", Removed) }
    new.lines().forEach { Code("+ $it", Added) }
}
