package com.yasha.pocketdesk

import android.content.Context
import android.os.Environment
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.io.File
import java.io.RandomAccessFile

/** The PC browses and edits this phone's shared storage. */
object PhoneStorage {
    private val io = CoroutineScope(Dispatchers.IO + SupervisorJob() + logFailures)
    private const val CHUNK = 256 shl 10

    fun handle(app: Context, m: JsonObject) = io.launch {
        val rid = (m["rid"] as? JsonPrimitive)?.longOrNull ?: return@launch
        val reply = runCatching { answer(app, m) }.getOrElse { buildJsonObject { put("error", it.message ?: "failed") } }
        Link.client.phoneFsResult(rid, reply)
    }

    private fun answer(app: Context, m: JsonObject): JsonObject {
        if (!Environment.isExternalStorageManager()) {
            Notifier.storageRequest(app)
            error("Storage access is off on the phone: allow \"All files access\" for PocketDesk (a notification on the phone opens it)")
        }
        fun s(k: String) = (m[k] as? JsonPrimitive)?.content
        val file = resolve(s("path") ?: "/")
        return when (s("op")) {
            "list" -> buildJsonObject {
                val items = file.listFiles() ?: error("not a folder: ${s("path")}")
                put("path", rel(file))
                put("items", buildJsonArray {
                    for (f in items.sortedWith(compareBy({ !it.isDirectory }, { it.name.lowercase() }))) add(buildJsonObject {
                        put("name", f.name); put("dir", f.isDirectory); put("size", f.length()); put("mtime", f.lastModified())
                    })
                })
            }
            "read" -> {
                val offset = (m["offset"] as? JsonPrimitive)?.longOrNull ?: 0L
                RandomAccessFile(file, "r").use { r ->
                    r.seek(offset)
                    val buf = ByteArray(minOf(CHUNK.toLong(), maxOf(0L, r.length() - offset)).toInt())
                    r.readFully(buf)
                    buildJsonObject {
                        put("size", r.length()); put("offset", offset)
                        put("data", java.util.Base64.getEncoder().encodeToString(buf))
                        put("eof", offset + buf.size >= r.length())
                    }
                }
            }
            "write" -> {
                val bytes = java.util.Base64.getDecoder().decode(s("data") ?: "")
                val append = (m["append"] as? JsonPrimitive)?.booleanOrNull == true
                file.parentFile?.mkdirs()
                java.io.FileOutputStream(file, append).use { it.write(bytes) }
                buildJsonObject { put("ok", true); put("size", file.length()) }
            }
            "mkdir" -> buildJsonObject { put("ok", file.mkdirs() || file.isDirectory) }
            "delete" -> buildJsonObject {
                val f = leaf(s("path") ?: "/")
                val ok = if (java.nio.file.Files.isSymbolicLink(f.toPath())) f.delete() else f.deleteRecursively()
                put("ok", ok)
            }
            "rename" -> buildJsonObject {
                val src = leaf(s("path") ?: "/")
                val dest = leaf(s("to") ?: error("rename: missing target"))
                require(!java.nio.file.Files.isSymbolicLink(src.toPath())) { "cannot rename a link: ${s("path")}" }
                require(!dest.exists() && !java.nio.file.Files.isSymbolicLink(dest.toPath())) { "target already exists" }
                put("ok", src.renameTo(dest))
            }
            else -> error("unknown op: ${s("op")}")
        }
    }

    private fun root(): File = Environment.getExternalStorageDirectory().canonicalFile

    /** A path under shared storage; anything that climbs out of it is refused. */
    private fun resolve(path: String): File {
        val f = File(root(), path.trimStart('/')).canonicalFile
        require(f == root() || f.path.startsWith(root().path + File.separator)) { "outside phone storage: $path" }
        return f
    }

    /** Resolve a path without following its final component, so rename/delete act on links, not their targets. */
    private fun leaf(path: String): File {
        val raw = File(root(), path.trimStart('/'))
        require(raw.canonicalFile != root()) { "refusing the storage root" }
        require(raw.name.isNotEmpty() && raw.name != "." && raw.name != "..") { "refusing the storage root" }
        val parent = raw.parentFile?.canonicalFile ?: root()
        require(parent == root() || parent.path.startsWith(root().path + File.separator)) {
            "outside phone storage: $path"
        }
        return File(parent, raw.name)
    }

    private fun rel(f: File) = "/" + f.path.removePrefix(root().path).trimStart(File.separatorChar)
}
