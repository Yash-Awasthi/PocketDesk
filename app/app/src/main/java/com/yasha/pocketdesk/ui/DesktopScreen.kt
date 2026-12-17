package com.yasha.pocketdesk.ui

import android.content.pm.ActivityInfo
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.view.Surface
import android.view.TextureView
import android.widget.Toast
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.LifecycleStartEffect
import android.util.Base64
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculateCentroidSize
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilledTonalButton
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
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.foundation.focusable
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.input.pointer.isPrimaryPressed
import androidx.compose.ui.input.pointer.isSecondaryPressed
import androidx.compose.ui.input.pointer.isTertiaryPressed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.yasha.pocketdesk.DesktopFrame
import com.yasha.pocketdesk.WsClient
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Remote desktop from the phone. */
@Composable
fun DesktopScreen(
    ws: WsClient,
    onClose: () -> Unit,
    fullscreen: Boolean,
    onFullscreen: (Boolean) -> Unit,
    showKeys: Boolean,
    onShowKeys: (Boolean) -> Unit,
    foldAt: Dp? = null,
) {
    // Swap is exclusive: while the PC views this phone, the phone does not view the PC.
    if (com.yasha.pocketdesk.PhoneShare.sharing) { PhoneSharedPanel(); return }
    val desktopError by ws._desktopError.collectAsState()
    // Input mode, quality and the shortcut bar are remembered between sessions.
    val prefs = LocalContext.current.getSharedPreferences("pocketdesk", android.content.Context.MODE_PRIVATE)
    remember { prefs.getString("desktop_preset", null)?.takeIf { it in PRESETS }?.let { ws.desktopPreset = it }; true }
    remember { ws.desktopAudio = prefs.getBoolean("desktop_audio", false); true }
    var touchpad by remember { mutableStateOf(prefs.getBoolean("desktop_touchpad", true)) }
    var shortcuts by remember { mutableStateOf(prefs.getBoolean("desktop_shortcuts", true)) }
    var dragLock by remember { mutableStateOf(false) }
    val haptic = LocalHapticFeedback.current
    var showApps by remember { mutableStateOf(false) }
    var cursor by remember { mutableStateOf<Offset?>(null) }
    var zoom by remember { mutableFloatStateOf(1f) }
    var pan by remember { mutableStateOf(Offset.Zero) }
    val heldKeys = remember { mutableSetOf<Int>() }
    val mouseHeld = remember { BooleanArray(3) }
    var dragGestureHeld by remember { mutableStateOf(false) }
    fun releaseInputs() {
        val p = cursor
        if (p != null) {
            for (i in mouseHeld.indices) if (mouseHeld[i]) {
                mouseHeld[i] = false
                ws.desktopButton(p.x.toInt(), p.y.toInt(), MOUSE_BUTTONS[i], false)
            }
        }
        if (dragGestureHeld) {
            dragGestureHeld = false
            p?.let { ws.desktopPress(it.x.toInt(), it.y.toInt(), false) }
        }
        if (dragLock) {
            dragLock = false
            p?.let { ws.desktopPress(it.x.toInt(), it.y.toInt(), false) }
        }
        for (vk in heldKeys.toList()) ws.desktopKeyPress(vk, false)
        heldKeys.clear()
    }

    var videoSize by remember { mutableStateOf<IntSize?>(null) }
    var boxSize by remember { mutableStateOf(IntSize.Zero) }
    var videoPlayer by remember { mutableStateOf<H264Player?>(null) }
    // A codec change mid-session (e.g. HEVC stepped down to H.264) rebuilds the decoder in place.
    LaunchedEffect(ws.desktopCodec) { videoPlayer?.setCodec(ws.desktopCodec) }
    // PC sound plays through an AAC decoder only while the stream is on and sound is wanted.
    DisposableEffect(ws.desktopAudio, ws.desktopStreaming) {
        val player = if (ws.desktopAudio && ws.desktopStreaming) AacPlayer() else null
        val sink: ((ByteArray) -> Unit)? = player?.let { p -> { b -> p.feed(b) } }
        if (sink != null) ws.audioSink = sink
        onDispose {
            if (ws.audioSink === sink) {
                ws.audioSink = null
                PcSpeaker.restore(ws)
            }
            player?.release()
        }
    }
    // The stream only runs while the app is visible.
    LifecycleStartEffect(ws) {
        ws.desktopStartVideo()
        onStopOrDispose {
            releaseInputs()
            ws.desktopStop()
        }
    }
    BackHandler(enabled = fullscreen) { onFullscreen(false) }

    val video = ws.desktopMode == "h264"
    // A phone in view is mirrored as it is: touch lands where the finger is, and it gets a phone's buttons.
    val phone = ws.targetOs == "android"
    val frame = ws.desktopFrame
    // Decoded off the main thread: a JPEG frame per tick decoded during composition dropped UI frames.
    // The last picture stays up until the next one is ready, and a corrupt frame is skipped.
    val bitmap by androidx.compose.runtime.produceState<android.graphics.Bitmap?>(null, frame, video) {
        if (video) { value = null; return@produceState }
        val f = frame ?: return@produceState
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
            runCatching { Base64.decode(f.base64, Base64.NO_WRAP).let { BitmapFactory.decodeByteArray(it, 0, it.size) } }.getOrNull()
        }?.let { value = it }
    }
    val dims = if (video) videoSize else frame?.let { IntSize(it.width, it.height) }
    var rate by remember { mutableStateOf("") }
    var detail by remember { mutableStateOf("") }
    LaunchedEffect(video) {
        var b = ws.videoBytes
        var f = ws.videoFrames
        var tick = 0
        while (video) {
            if (tick++ % 2 == 0) ws.desktopPing()
            kotlinx.coroutines.delay(1000)
            rate = "%d fps · %.1f Mb/s".format(ws.videoFrames - f, (ws.videoBytes - b) * 8 / 1e6) +
                (if (ws.videoDelay >= 0) " · ${ws.videoDelay} ms" else "") +
                (if (ws.desktopRtt >= 0) " (ping ${ws.desktopRtt})" else "")
            b = ws.videoBytes
            f = ws.videoFrames
            detail = streamDetail(videoSize, ws.desktopCodec)
            // One line every 10 s: a soak test reads memory over time from logcat without opening the app.
            if (tick % 10 == 0) android.util.Log.i("PocketDesk.stats", "$detail · $rate · ${ws.route}")
        }
    }
    LaunchedEffect(dims) {
        ws.desktopFrameSize = dims?.let { it.width to it.height }
        if (cursor == null && dims != null) cursor = Offset(dims.width / 2f, dims.height / 2f)
    }
    val here = { cursor?.let { Pair(it.x.toInt(), it.y.toInt()) } }
    // The PC pointer wins unless this phone moved it a moment ago, so local drags do not jitter back.
    var lastLocal by remember { mutableStateOf(0L) }
    // Read in a flow, not the body: at the PC's 30 Hz pointer rate a body read recomposed the whole screen.
    LaunchedEffect(dims) {
        val f = dims ?: return@LaunchedEffect
        androidx.compose.runtime.snapshotFlow { ws.desktopCursor }.collect { c ->
            if (c != null && android.os.SystemClock.uptimeMillis() - lastLocal > 300) pointerInFrame(c.fx, c.fy, c.x, c.y, f)?.let { cursor = it }
        }
    }
    // The daemon moves the PC pointer to the middle of a chosen screen; the dot starts there too.
    fun pickScreen(i: Int) {
        if (i == ws.desktopMonitor) return
        ws.desktopMonitor = i
        zoom = 1f
        pan = Offset.Zero
        cursor = dims?.let { Offset(it.width / 2f, it.height / 2f) }
        ws.desktopStartVideo()
    }

    // Manual pointer calibration, kept per PC and per screen: the user pushes the PC pointer into the
    // top-left and then the bottom-right corner, tapping at each; see Calibration.
    val calKey = "calibration:${ws.serverUrl}:${ws.desktopSource}:${ws.desktopMonitor}"
    var calibrating by remember { mutableStateOf(false) }
    var calCorner by remember { mutableStateOf<Pair<Double, Double>?>(null) }
    var calNote by remember { mutableStateOf("") }
    val calScope = rememberCoroutineScope()
    LaunchedEffect(calKey) {
        calibrating = false
        ws.desktopCalibration = Calibration.decode(prefs.getString(calKey, null))
    }
    LaunchedEffect(calNote) { if (calNote.isNotEmpty()) { delay(5000); calNote = "" } }
    fun startCalibration() {
        ws.desktopCalibration = null
        calCorner = null
        calNote = ""
        calibrating = true
    }
    fun cancelCalibration() {
        calibrating = false
        ws.desktopCalibration = Calibration.decode(prefs.getString(calKey, null))
    }
    /** A tap while calibrating marks a corner instead of clicking: a click in a corner opens menus on the PC. */
    fun calibrationTap(c: Offset) {
        ws.desktopMove(c.x.toInt(), c.y.toInt())
        calScope.launch {
            delay(400) // the pointer report for that move has arrived by now
            val p = ws.desktopPointerRaw ?: dims?.let { d -> c.x.toDouble() / d.width to c.y.toDouble() / d.height } ?: return@launch
            val topLeft = calCorner
            if (topLeft == null) { calCorner = p; return@launch }
            calibrating = false
            val cal = Calibration.of(topLeft, p)
            if (cal == null) {
                calNote = "Calibration failed: mark the top-left corner first, then the bottom-right. Try again from the menu."
                ws.desktopCalibration = Calibration.decode(prefs.getString(calKey, null))
                return@launch
            }
            prefs.edit().putString(calKey, cal.encode()).apply()
            ws.desktopCalibration = cal
            calNote = "Pointer calibrated for this screen."
        }
    }
    fun leftClick(c: Offset) { if (calibrating) calibrationTap(c) else ws.desktopClick(c.x.toInt(), c.y.toInt(), "left") }

    val transfer = remember { DesktopTransfer() }
    DesktopClipboardSync(ws, transfer)
    val sendFiles = rememberSendFiles(ws, transfer)
    // clippy state (running, data folder, recent Ctrl+C captures) for the menu.
    LaunchedEffect(ws.targetOs) { if (ws.targetOs == "win32") ws.clippyStatus() }

    // A keyboard attached to the phone types straight into the PC, with keys held as long as they are held here.
    val keyFocus = remember { FocusRequester() }
    LaunchedEffect(Unit) { keyFocus.requestFocus() }
    LaunchedEffect(showKeys) { if (!showKeys) keyFocus.requestFocus() }
    @Composable
    fun Picture(mod: Modifier) {
        Box(mod.onSizeChanged { boxSize = it }) {
            if (video) {
                AndroidView(
                    factory = { ctx ->
                        videoView(ctx, ws, onPlayer = { videoPlayer = it }, onGone = { if (videoPlayer === it) videoPlayer = null }) { videoSize = it }
                    },
                    update = { tv ->
                        val d = videoSize
                        if (d != null && boxSize.width > 0) {
                            val v = Viewport(d, boxSize.width.toFloat(), boxSize.height.toFloat(), zoom, pan)
                            tv.setTransform(Matrix().apply {
                                setScale(d.width * v.scale / boxSize.width, d.height * v.scale / boxSize.height)
                                postTranslate(v.left, v.top)
                            })
                        }
                    },
                    modifier = Modifier.fillMaxSize(),
                )
            }
            Canvas(
                Modifier
                    .fillMaxSize()
                    .pointerInput(dims) {
                        // A mouse on the phone drives the PC pointer directly: hover moves, buttons, wheel.
                        val f = dims ?: return@pointerInput
                        val held = mouseHeld
                        var lastMove = 0L
                        try {
                            awaitPointerEventScope {
                                while (true) {
                                    val ev = awaitPointerEvent(PointerEventPass.Initial)
                                    val ch = ev.changes.firstOrNull() ?: continue
                                    if (ch.type != PointerType.Mouse) continue
                                    if (ev.type == PointerEventType.Scroll) {
                                        if (ch.scrollDelta.y != 0f) ws.desktopWheel((-ch.scrollDelta.y * 120).toInt())
                                        if (ch.scrollDelta.x != 0f) ws.desktopHWheel((ch.scrollDelta.x * 120).toInt())
                                    } else {
                                        val p = Viewport(f, size.width.toFloat(), size.height.toFloat(), zoom, pan).toFrame(ch.position)
                                        if (p != null) {
                                            cursor = p
                                            val now = booleanArrayOf(ev.buttons.isPrimaryPressed, ev.buttons.isSecondaryPressed, ev.buttons.isTertiaryPressed)
                                            val changed = now.indices.filter { now[it] != held[it] }
                                            lastLocal = ch.uptimeMillis
                                            if (changed.isEmpty() && ch.uptimeMillis - lastMove >= 16) {
                                                lastMove = ch.uptimeMillis
                                                ws.desktopMove(p.x.toInt(), p.y.toInt())
                                            }
                                            for (i in changed) {
                                                held[i] = now[i]
                                                ws.desktopButton(p.x.toInt(), p.y.toInt(), MOUSE_BUTTONS[i], now[i])
                                            }
                                        }
                                    }
                                    ev.changes.forEach { it.consume() }
                                }
                            }
                        } finally {
                            cursor?.let { p ->
                                for (i in held.indices) if (held[i]) {
                                    held[i] = false
                                    ws.desktopButton(p.x.toInt(), p.y.toInt(), MOUSE_BUTTONS[i], false)
                                }
                            }
                        }
                    }
                    .pointerInput(dims, touchpad, phone) {
                        val f = dims ?: return@pointerInput
                        val touchpad = touchpad && !phone
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false)
                            if (down.type == PointerType.Mouse) return@awaitEachGesture
                            val v = Viewport(f, size.width.toFloat(), size.height.toFloat(), zoom, pan)
                            if (!touchpad) v.toFrame(down.position)?.let { cursor = it }
                            var moved = 0f
                            var multi = false
                            var lastSent = 0L
                            val start = down.uptimeMillis
                            var end = start
                            var two = TwoFinger.Undecided
                            var startSpread = -1f
                            var startCentre = Offset.Zero
                            var scrollLeft = 0f
                            var scrollAcross = 0f
                            var horizontal: Boolean? = null
                            var dragging = false
                            var three = false
                            var threeTravel = Offset.Zero
                            var swiped = false
                            val swipePx = 64.dp.toPx()
                            try {
                                while (true) {
                                    val ev = awaitPointerEvent()
                                    val pressed = ev.changes.filter { it.pressed }
                                    if (pressed.isEmpty()) { end = ev.changes.first().uptimeMillis; break }
                                    if (pressed.size >= 3 || three) {
                                        // Once three fingers land the gesture stays theirs, even as they lift one by one.
                                        multi = true
                                        three = true
                                        threeTravel += ev.calculatePan()
                                        if (!swiped && !phone) threeFingerSwipe(threeTravel, swipePx)?.let { s ->
                                            swiped = true
                                            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                            swipeCombo(ws.targetOs, s).let { ws.desktopKey(it.vk, it.mods) }
                                        }
                                    } else if (pressed.size == 2) {
                                        multi = true
                                        val z = ev.calculateZoom()
                                        val p = ev.calculatePan()
                                        val centre = ev.calculateCentroid()
                                        val spread = ev.calculateCentroidSize()
                                        if (startSpread < 0f) { startSpread = spread; startCentre = centre }
                                        val spreadChange = kotlin.math.abs(spread - startSpread)
                                        val travel = (centre - startCentre).getDistance()
                                        if (two == TwoFinger.Undecided) two = classifyTwoFinger(spreadChange, travel, panWhenZoomed = zoom > 1f && !touchpad)
                                        else if (two == TwoFinger.Scroll && scrollBecomesPinch(spreadChange, travel)) two = TwoFinger.Zoom
                                        when (two) {
                                            TwoFinger.Zoom -> {
                                                // Zoom around the fingers, and let the picture follow them as they move.
                                                val newZoom = (zoom * z).coerceIn(1f, 6f)
                                                val view = IntSize(size.width, size.height)
                                                val anchored = panForZoom(f, view, zoom, pan, newZoom, centre - p, centre)
                                                pan = Viewport(f, size.width.toFloat(), size.height.toFloat(), newZoom, anchored).clampedPan()
                                                zoom = newZoom
                                            }
                                            TwoFinger.Scroll -> {
                                                // One axis per scroll, so a vertical swipe never drifts sideways.
                                                val d = centre - startCentre
                                                val across = horizontal ?: (kotlin.math.abs(d.x) > kotlin.math.abs(d.y)).also { horizontal = it }
                                                if (across) {
                                                    val (notches, rest) = wheelNotches(scrollAcross + p.x)
                                                    scrollAcross = rest
                                                    if (notches != 0) ws.desktopHWheel(-notches * 120)
                                                } else {
                                                    val (notches, rest) = wheelNotches(scrollLeft + p.y)
                                                    scrollLeft = rest
                                                    if (notches != 0) ws.desktopWheel(notches * 120)
                                                }
                                            }
                                            TwoFinger.Undecided -> {}
                                        }
                                    } else if (!multi) {
                                        val ch = pressed.first()
                                        val delta = ch.positionChange()
                                        val wasStill = moved <= 8f
                                        moved += delta.getDistance()
                                        val vp = Viewport(f, size.width.toFloat(), size.height.toFloat(), zoom, pan)
                                        // Held still first, then moved: press the left button here and drag.
                                        // On a phone every drag is a swipe: the finger goes down where it started.
                                        if (wasStill && moved > 8f && (phone || ch.uptimeMillis - start >= DRAG_HOLD_MS)) {
                                            cursor?.let { c ->
                                                dragging = true
                                                dragGestureHeld = true
                                                haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                                                ws.desktopPress(c.x.toInt(), c.y.toInt(), true)
                                            }
                                        }
                                        val next = if (touchpad) vp.clampFrame((cursor ?: Offset.Zero) + delta / vp.scale)
                                        else vp.toFrame(ch.position)
                                        if (next != null && moved > 8f) {
                                            cursor = next
                                            lastLocal = ch.uptimeMillis
                                            if (touchpad) pan = vp.follow(next)
                                            if (ch.uptimeMillis - lastSent >= 40) {
                                                lastSent = ch.uptimeMillis
                                                ws.desktopMove(next.x.toInt(), next.y.toInt())
                                            }
                                        }
                                    }
                                    ev.changes.forEach { it.consume() }
                                }
                                val c = cursor ?: return@awaitEachGesture
                                // A quick tap that neither scrolled, zoomed nor swiped: two fingers right-click, three middle-click.
                                if (multi) {
                                    if (three) {
                                        if (!swiped && threeTravel.getDistance() < 24f && end - start < 400) ws.desktopClick(c.x.toInt(), c.y.toInt(), "middle")
                                    } else if (two == TwoFinger.Undecided && end - start < 300) ws.desktopClick(c.x.toInt(), c.y.toInt(), "right")
                                    return@awaitEachGesture
                                }
                                when {
                                    dragging -> {
                                        dragging = false
                                        dragGestureHeld = false
                                        ws.desktopPress(c.x.toInt(), c.y.toInt(), false)
                                    }
                                    moved > 8f -> ws.desktopMove(c.x.toInt(), c.y.toInt())
                                    end - start >= 500 -> if (phone) ws.desktopLongPress(c.x.toInt(), c.y.toInt()) else ws.desktopClick(c.x.toInt(), c.y.toInt(), "right")
                                    else -> leftClick(c)
                                }
                            } finally {
                                if (dragging) {
                                    dragging = false
                                    dragGestureHeld = false
                                    cursor?.let { ws.desktopPress(it.x.toInt(), it.y.toInt(), false) }
                                }
                            }
                        }
                    },
            ) {
                val f = dims ?: return@Canvas
                val v = Viewport(f, size.width, size.height, zoom, pan)
                bitmap?.let { bmp ->
                    drawIntoCanvas { c ->
                        c.nativeCanvas.drawBitmap(bmp, null,
                            android.graphics.RectF(v.left, v.top, v.left + f.width * v.scale, v.top + f.height * v.scale), null)
                    }
                }
                cursor?.let { cur ->
                    val p = Offset(v.left + cur.x * v.scale, v.top + cur.y * v.scale)
                    // A small dot centred on the exact click point: precise, and it hides almost nothing.
                    // The white and dark rings keep it visible on any background.
                    val u = 1.dp.toPx()
                    drawCircle(Color.Black.copy(alpha = 0.6f), radius = 4.5f * u, center = p)
                    drawCircle(Color.White, radius = 3.5f * u, center = p)
                    drawCircle(if (ws.desktopCursor?.shape == "text") Color(0xFF2F81F7) else Color(0xFFE5362E), radius = 2.5f * u, center = p)
                }
            }
            if (fullscreen) {
                LaunchedEffect(Unit) { onShowKeys(false) }
                Row(Modifier.align(Alignment.TopEnd).padding(8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    val overlay = androidx.compose.material3.ButtonDefaults.filledTonalButtonColors(containerColor = Color(0x99161B22), contentColor = Color(0xFFE6EDF3))
                    FilledTonalButton(onClick = { ws.desktopInputPaused = !ws.desktopInputPaused }, colors = overlay,
                        modifier = Modifier.height(36.dp), contentPadding = PaddingValues(horizontal = 10.dp)) {
                        Text(if (ws.desktopInputPaused) "Mouse off" else "Mouse on", style = MaterialTheme.typography.labelMedium)
                    }
                    FilledTonalButton(onClick = { onFullscreen(false) }, colors = overlay,
                        modifier = Modifier.height(36.dp), contentPadding = PaddingValues(horizontal = 10.dp)) {
                        Text("✕", style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
            // With several monitors, which one is showing and how to change it must be visible, not buried in the menu.
            if (video && !fullscreen && !phone && ws.desktopMonitors.isNotEmpty()) {
                var picking by remember { mutableStateOf(false) }
                Box(Modifier.align(Alignment.TopStart).padding(6.dp)) {
                    FilledTonalButton(onClick = { picking = true }, modifier = Modifier.height(32.dp),
                        contentPadding = PaddingValues(horizontal = 10.dp)) {
                        Text("Screen ${ws.desktopMonitor + 1} of ${ws.desktopMonitors.size} ▾", style = MaterialTheme.typography.labelMedium)
                    }
                    androidx.compose.material3.DropdownMenu(expanded = picking, onDismissRequest = { picking = false }) {
                        ws.desktopMonitors.forEachIndexed { i, name ->
                            androidx.compose.material3.DropdownMenuItem(
                                text = { Text((if (i == ws.desktopMonitor) "● " else "   ") + "Screen $name") },
                                onClick = { picking = false; pickScreen(i) },
                            )
                        }
                        // A virtual monitor on the PC at this phone's size: an extra screen to move windows onto.
                        val ctx = LocalContext.current
                        androidx.compose.material3.DropdownMenuItem(
                            text = { Text("＋ Use this phone as an extra screen") },
                            onClick = {
                                picking = false
                                val (w, h) = com.yasha.pocketdesk.PhoneShare.screenSize(ctx)
                                ws.displayExtend(maxOf(w, h), minOf(w, h)) { pickScreen(ws.desktopMonitors.size - 1) }
                            },
                        )
                    }
                }
            }
            // Any screen the PC reaches: itself, its phones, other PCs and theirs.
            if (!fullscreen) {
                var choosing by remember { mutableStateOf(false) }
                Box(Modifier.align(Alignment.TopEnd).padding(6.dp)) {
                    val now = ws.desktopSources.firstOrNull { it.id == ws.desktopSource }
                    FilledTonalButton(onClick = { choosing = true; ws.sourcesRefresh() }, modifier = Modifier.height(32.dp),
                        contentPadding = PaddingValues(horizontal = 10.dp)) {
                        Text("${now?.name ?: if (ws.desktopSource == "local") "This PC" else "Device"} ▾", style = MaterialTheme.typography.labelMedium)
                    }
                    androidx.compose.material3.DropdownMenu(expanded = choosing, onDismissRequest = { choosing = false }) {
                        if (ws.desktopSources.isEmpty()) androidx.compose.material3.DropdownMenuItem(text = { Text("Looking…") }, onClick = {}, enabled = false)
                        ws.desktopSources.forEach { s ->
                            val what = when {
                                s.kind == "phone" -> "phone"
                                s.os == "darwin" -> "Mac"
                                s.os == "win32" -> "Windows"
                                s.os == "linux" -> "Linux"
                                else -> "PC"
                            }
                            androidx.compose.material3.DropdownMenuItem(
                                text = { Text((if (s.id == ws.desktopSource) "● " else "   ") + (if ('/' in s.id) "    " else "") + "${s.name} · $what") },
                                onClick = { choosing = false; ws.pickSource(s.id) },
                            )
                        }
                    }
                }
            }
            // In the middle, so both corners being marked stay in view.
            if (calibrating) {
                Column(
                    Modifier.align(Alignment.Center).padding(24.dp).clip(RoundedCornerShape(12.dp))
                        .background(Color(0xE6161B22)).padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        if (calCorner == null) "Calibrate 1 of 2: drag the pointer into the TOP-LEFT corner of the PC screen, " +
                            "push a little past it, then tap once (or press L). The tap only marks the corner; nothing is clicked."
                        else "Calibrate 2 of 2: now the BOTTOM-RIGHT corner, push a little past it, then tap once.",
                        color = Color(0xFFE6EDF3), style = MaterialTheme.typography.bodyMedium,
                    )
                    TextButton(onClick = { cancelCalibration() }, modifier = Modifier.align(Alignment.End)) { Text("Cancel") }
                }
            }
        }
    }

    @Composable
    fun PcControls(mod: Modifier, vertical: Boolean) {
        val left: () -> Unit = { cursor?.let { leftClick(it) } }
        val right: () -> Unit = { here()?.let { ws.desktopClick(it.first, it.second, "right") } }
        val drag: () -> Unit = {
            here()?.let { ws.desktopPress(it.first, it.second, !dragLock) }
            dragLock = !dragLock
        }
        val toggleKeys: () -> Unit = { onShowKeys(!showKeys) }
        val ctx = LocalContext.current
        if (vertical) {
            Column(
                mod.testTag("desktop.controls").verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                val m = Modifier.fillMaxWidth().height(48.dp)
                PcButton(m, "L", filled = true, onClick = left)
                PcButton(m, "R", filled = true, onClick = right)
                PcButton(m, if (dragLock) "Drop" else "Drag", filled = dragLock, onClick = drag)
                PcButton(m, "▲", onClick = { ws.desktopScroll(false) })
                PcButton(m, "▼", onClick = { ws.desktopScroll(true) })
                PcButton(m, "⌨", filled = showKeys, onClick = toggleKeys)
                PcButton(m, "▦", onClick = { showApps = true })
                PcButton(m, "⛶", onClick = { onFullscreen(!fullscreen) })
                PcButton(m, "⇄", onClick = { com.yasha.pocketdesk.PhoneShare.ask(ctx) })
            }
        } else {
            Row(mod.testTag("desktop.controls"), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                PcButton(Modifier.weight(2f).fillMaxHeight(), "L", filled = true, onClick = left)
                PcButton(Modifier.weight(2f).fillMaxHeight(), "R", filled = true, onClick = right)
                PcButton(Modifier.weight(2f).fillMaxHeight(), if (dragLock) "Drop" else "Drag", filled = dragLock, onClick = drag)
                PcButton(Modifier.weight(1f).fillMaxHeight(), "▲", onClick = { ws.desktopScroll(false) })
                PcButton(Modifier.weight(1f).fillMaxHeight(), "▼", onClick = { ws.desktopScroll(true) })
                PcButton(Modifier.weight(1f).fillMaxHeight(), "⌨", filled = showKeys, onClick = toggleKeys)
                PcButton(Modifier.weight(1f).fillMaxHeight(), "▦", onClick = { showApps = true })
                PcButton(Modifier.weight(1f).fillMaxHeight(), "⛶", onClick = { onFullscreen(!fullscreen) })
                PcButton(Modifier.weight(1f).fillMaxHeight(), "⇄", onClick = { com.yasha.pocketdesk.PhoneShare.ask(ctx) })
            }
        }
    }

    @Composable
    fun Rail(mod: Modifier) {
        Box(mod.testTag("desktop.rail")) { PcControls(Modifier.fillMaxSize(), vertical = true) }
    }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val layout = desktopLayout(maxWidth, foldAt)
        Column(Modifier.fillMaxSize().background(Color(0xFF0D1117)).focusRequester(keyFocus).focusable().onKeyEvent { e ->
            val native = e.nativeKeyEvent
            if (native.device?.isVirtual != false) return@onKeyEvent false
            val vk = androidKeyToVk(native.keyCode) ?: return@onKeyEvent false
            when (e.type) {
                KeyEventType.KeyDown -> {
                    heldKeys.add(vk)
                    ws.desktopKeyPress(vk, true)
                }
                KeyEventType.KeyUp -> {
                    heldKeys.remove(vk)
                    ws.desktopKeyPress(vk, false)
                }
                else -> return@onKeyEvent false
            }
            true
        }) {
            if (!fullscreen) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = onClose) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") }
                    // Only the title and two controls share the row; everything else lives in the menu,
                    // so the title never gets squeezed on a narrow phone.
                    Column(Modifier.weight(1f)) {
                        Text("Desktop", style = MaterialTheme.typography.titleMedium, maxLines = 1, softWrap = false)
                        Text(
                            listOfNotNull(
                                "● REC".takeIf { ws.desktopRecording && ws.desktopStreaming },
                                if (!ws.desktopStreaming) "paused" else rate.takeIf { video && it.isNotEmpty() } ?: "live",
                                ws.route.takeIf { it.isNotEmpty() },
                            ).joinToString(" · "),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                        )
                        // Resolution, codec and this app's memory: a leak shows here as a number that only climbs.
                        if (video && ws.desktopStreaming && detail.isNotEmpty()) Text(
                            detail,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            modifier = Modifier.testTag("desktop.detail"),
                        )
                    }
                    TextButton(onClick = { ws.desktopViewOnly = !ws.desktopViewOnly; ws.desktopStartVideo() }) {
                        Text(if (ws.desktopViewOnly) "View only" else "Control", maxLines = 1, softWrap = false)
                    }
                    var more by remember { mutableStateOf(false) }
                    var power by remember { mutableStateOf<String?>(null) }
                    var clippyOpen by remember { mutableStateOf(false) }
                    var captureOpen by remember { mutableStateOf(false) }
                    Box {
                        IconButton(onClick = { more = true }) { Icon(Icons.Filled.MoreVert, contentDescription = "More") }
                        androidx.compose.material3.DropdownMenu(expanded = more, onDismissRequest = { more = false }) {
                            @Composable
                            fun Item(label: String, onClick: () -> Unit) =
                                androidx.compose.material3.DropdownMenuItem(text = { Text(label) }, onClick = { more = false; onClick() })
                            if (video) Item("Quality: " + ws.desktopPreset.replaceFirstChar { it.uppercase() } + " (switch)") {
                                ws.desktopPreset = PRESETS[(PRESETS.indexOf(ws.desktopPreset) + 1) % PRESETS.size]
                                prefs.edit().putString("desktop_preset", ws.desktopPreset).apply()
                                ws.desktopStartVideo()
                            }
                            if (video) Item(if (ws.desktopAudio) "PC sound: on (mute)" else "PC sound: off (play)") {
                                ws.desktopAudio = !ws.desktopAudio
                                prefs.edit().putBoolean("desktop_audio", ws.desktopAudio).apply()
                                ws.desktopStartVideo()
                            }
                            Item(if (touchpad) "Input: Touchpad (switch to direct tap)" else "Input: Direct tap (switch to touchpad)") {
                                touchpad = !touchpad
                                prefs.edit().putBoolean("desktop_touchpad", touchpad).apply()
                            }
                            Item(if (shortcuts) "Hide the shortcut bar" else "Show the shortcut bar") {
                                shortcuts = !shortcuts
                                prefs.edit().putBoolean("desktop_shortcuts", shortcuts).apply()
                            }
                            if (!ws.desktopViewOnly) {
                                Item("Send files to the PC", sendFiles)
                                Item("Calibrate pointer") { startCalibration() }
                                if (prefs.contains(calKey)) Item("Reset pointer calibration") {
                                    prefs.edit().remove(calKey).apply()
                                    ws.desktopCalibration = null
                                    calNote = "Pointer calibration removed for this screen."
                                }
                            }
                            if (ws.targetOs == "win32") {
                                androidx.compose.material3.HorizontalDivider()
                                // A window that hides itself from recorders: choose how the PC reads it.
                                Item("Game capture: " + ws.captureChoice.ifEmpty { "automatic" } + " (choose method)") {
                                    ws.captureModes()
                                    captureOpen = true
                                }
                                // clippy recovers Ctrl+C text from games that keep their own clipboard.
                                Item(if (ws.clippy.running) "Clippy: recording (stop)" else "Clippy: off (start)") {
                                    if (ws.clippy.running) ws.clippyStop() else ws.clippyStart()
                                }
                                Item(if (ws.clippy.installed) "Clippy captures (${ws.clippy.history.size})" else "Clippy: install recorder…") {
                                    if (ws.clippy.installed) { clippyOpen = true; ws.clippyStatus(); ws.clippyLatest() } else ws.clippyInstall()
                                }
                            }
                            androidx.compose.material3.HorizontalDivider()
                            POWER_ACTIONS.forEach { (a, l) -> Item(l) { power = a } }
                        }
                    }
                    power?.let { PowerConfirmDialog(ws, it) { power = null } }
                    if (clippyOpen) ClippyDialog(ws) { clippyOpen = false }
                    if (captureOpen) CaptureDialog(ws) { captureOpen = false }
                }
            }
            // Fullscreen is the picture alone: no bars, notices or keyboard, only the two overlay buttons.
            if (!fullscreen) DesktopTransferBar(ws, transfer)
            if (!fullscreen && ws.desktopNotice.isNotEmpty()) {
                Text(ws.desktopNotice, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 12.dp))
            }
            if (!fullscreen && desktopError.isNotEmpty()) {
                Text(desktopError, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(horizontal = 12.dp))
            }
            if (!fullscreen && calNote.isNotEmpty()) {
                Text(calNote, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 12.dp))
            }

            // Wide windows put the controls in a rail beside the picture; a hinge is never drawn across.
            Box(Modifier.fillMaxWidth().weight(1f)) {
                if (layout.controlsBeside && !fullscreen && !phone) {
                    Row(Modifier.width(layout.start + layout.width).fillMaxHeight().padding(start = layout.start)) {
                        if (layout.railStart < layout.pictureStart) {
                            Spacer(Modifier.width(layout.railStart - layout.start))
                            Rail(Modifier.width(layout.railWidth - 1.dp).fillMaxHeight())
                            VerticalDivider(Modifier.fillMaxHeight())
                            Picture(Modifier.width(layout.pictureWidth).fillMaxHeight().testTag("desktop.picture"))
                        } else {
                            Picture(Modifier.width(layout.pictureWidth).fillMaxHeight().testTag("desktop.picture"))
                            VerticalDivider(Modifier.fillMaxHeight())
                            Rail(Modifier.width(layout.railWidth - 1.dp).fillMaxHeight())
                        }
                        Spacer(Modifier.weight(1f))
                    }
                } else {
                    Picture(Modifier.width(layout.start + layout.width).fillMaxHeight().padding(start = layout.start).testTag("desktop.picture"))
                }
            }

            // The keyboard bar has its own Esc, Tab and clipboard keys, and the picture needs the room.
            if (!fullscreen && !showKeys && shortcuts && !ws.desktopViewOnly && !phone) ShortcutBar(ws)
            if (!fullscreen && phone) Row(Modifier.fillMaxWidth().height(52.dp).padding(horizontal = 4.dp, vertical = 2.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                val pad = PaddingValues(horizontal = 4.dp)
                for ((label, key) in listOf("◁" to "back", "○" to "home", "▢" to "recents", "🔔" to "notifications")) {
                    FilledTonalButton(onClick = { ws.desktopNav(key) }, modifier = Modifier.weight(2f).fillMaxHeight(), contentPadding = pad) { Text(label) }
                }
                val keysButton: @Composable (Modifier) -> Unit = { m ->
                    if (showKeys) FilledTonalButton(onClick = { onShowKeys(false) }, modifier = m, contentPadding = pad) { Text("⌨") }
                    else OutlinedButton(onClick = { onShowKeys(true) }, modifier = m, contentPadding = pad) { Text("⌨") }
                }
                keysButton(Modifier.weight(1f).fillMaxHeight())
                OutlinedButton(onClick = { onFullscreen(!fullscreen) }, modifier = Modifier.weight(1f).fillMaxHeight(), contentPadding = pad) { Text("⛶") }
            }
            if (!fullscreen && !phone && !layout.controlsBeside) PcControls(Modifier.fillMaxWidth().height(52.dp).padding(horizontal = 4.dp, vertical = 2.dp), vertical = false)
            if (showKeys && !fullscreen) DesktopKeyboard(ws)
        }
    }
    // The mouse switch belongs to fullscreen; leaving it must never leave the PC unreachable.
    LaunchedEffect(fullscreen) { if (!fullscreen) ws.desktopInputPaused = false }

    if (showApps) AppLauncher(ws, onDismiss = { showApps = false })
}

/** Shown while the PC views this phone: swap back, and the one-time setup that lets the PC tap and type. */
@Composable
private fun PhoneSharedPanel() {
    val ctx = LocalContext.current
    Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally) {
        Text("Your PC is viewing this phone", style = MaterialTheme.typography.titleMedium)
        FilledTonalButton(onClick = { com.yasha.pocketdesk.PhoneShare.stop(ctx) }) { Text("⇄ Swap back: view the PC") }
        if (com.yasha.pocketdesk.ControlService.instance == null) {
            Text("View only. To let the PC tap and type here, turn on \"PocketDesk PC control\" in Accessibility. " +
                "If Android greys it out, first open App info, menu ⋮, \"Allow restricted settings\".",
                style = MaterialTheme.typography.bodySmall)
            OutlinedButton(onClick = {
                ctx.startActivity(android.content.Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS))
            }) { Text("Open Accessibility settings") }
            TextButton(onClick = {
                ctx.startActivity(android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    android.net.Uri.fromParts("package", ctx.packageName, null)))
            }) { Text("Open App info") }
        }
    }
}

/** TextureView fed by a hardware decoder; each new surface asks the daemon for a fresh keyframe. */
private fun videoView(
    ctx: android.content.Context,
    ws: WsClient,
    onPlayer: (H264Player) -> Unit,
    onGone: (H264Player) -> Unit,
    onSize: (IntSize) -> Unit,
) = TextureView(ctx).apply {
    surfaceTextureListener = object : TextureView.SurfaceTextureListener {
        var player: H264Player? = null
        var surface: Surface? = null
        var active = true
        override fun onSurfaceTextureAvailable(st: SurfaceTexture, w: Int, h: Int) {
            active = true
            // A surface that comes back (layout change) must not leave the previous decoder running beside this one.
            player?.let { it.release(); onGone(it) }
            surface?.release()
            val s = Surface(st).also { surface = it }
            // The decoder calls back on its own thread; the restart touches UI state, so it runs on main.
            val p = H264Player(s, onSize = { vw, vh -> post { onSize(IntSize(vw, vh)) } }, onLost = {
                post { if (active && ws.videoSink === this.sink) ws.desktopStartVideo() }
            }, onShown = ws::frameShown, codec = ws.desktopCodec)
            player = p
            onPlayer(p)
            val sink: (ByteArray) -> Unit = p::feed
            this.sink = sink
            ws.videoSink = sink
            ws.desktopStartVideo()
        }
        var sink: ((ByteArray) -> Unit)? = null
        override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean {
            active = false
            // Only our own sink is cleared: a view torn down after its replacement attached would cut the live one off.
            if (ws.videoSink === sink) ws.videoSink = null
            sink = null
            player?.let { it.release(); onGone(it) }
            player = null
            surface?.release()
            surface = null
            return true
        }
        override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) {}
        override fun onSurfaceTextureUpdated(st: SurfaceTexture) {}
    }
}

/** "1920×1080 H264 · mem 142 MB (native 61)": the picture as decoded, and the app's Java plus native heap. */
internal fun streamDetail(size: IntSize?, codec: String): String {
    val rt = Runtime.getRuntime()
    val javaMb = (rt.totalMemory() - rt.freeMemory()) shr 20
    val nativeMb = android.os.Debug.getNativeHeapAllocatedSize() shr 20
    val res = size?.let { "${it.width}×${it.height} " } ?: ""
    return "$res${codec.uppercase()} · mem ${javaMb + nativeMb} MB (native $nativeMb)"
}

private val MOUSE_BUTTONS = arrayOf("left", "right", "middle")

/** Letterboxed, zoomable placement of the frame inside the view. */
private class Viewport(val f: IntSize, val viewW: Float, val viewH: Float, val zoom: Float, val pan: Offset) {
    val scale = minOf(viewW / f.width, viewH / f.height) * zoom
    val left = (viewW - f.width * scale) / 2f + pan.x
    val top = (viewH - f.height * scale) / 2f + pan.y

    fun toFrame(p: Offset): Offset? {
        val fx = (p.x - left) / scale
        val fy = (p.y - top) / scale
        return if (fx < 0 || fy < 0 || fx > f.width || fy > f.height) null else Offset(fx, fy)
    }

    fun clampFrame(p: Offset) = Offset(p.x.coerceIn(0f, f.width - 1f), p.y.coerceIn(0f, f.height - 1f))

    /** Keeps the image covering the view once zoomed past it. */
    fun clampedPan(): Offset {
        val maxX = maxOf(0f, (f.width * scale - viewW) / 2f)
        val maxY = maxOf(0f, (f.height * scale - viewH) / 2f)
        return Offset(pan.x.coerceIn(-maxX, maxX), pan.y.coerceIn(-maxY, maxY))
    }

    /** Pans just enough to keep the cursor on screen while zoomed. */
    fun follow(cur: Offset): Offset {
        val margin = 48f
        val px = left + cur.x * scale
        val py = top + cur.y * scale
        var dx = 0f
        var dy = 0f
        if (px < margin) dx = margin - px else if (px > viewW - margin) dx = viewW - margin - px
        if (py < margin) dy = margin - py else if (py > viewH - margin) dy = viewH - margin - py
        return Viewport(f, viewW, viewH, zoom, pan + Offset(dx, dy)).clampedPan()
    }
}

/** Landscape without system bars while the desktop is fullscreen. */
@Composable
fun DesktopFullscreenEffect(fullscreen: Boolean) {
    val view = LocalView.current
    val activity = LocalActivity.current ?: return
    LaunchedEffect(fullscreen) {
        val controller = WindowCompat.getInsetsController(activity.window, view)
        if (fullscreen) {
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
            // Into the camera cutout too, so the picture really fills the screen.
            activity.window.attributes = activity.window.attributes.apply {
                layoutInDisplayCutoutMode = android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
            }
            activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars())
            activity.window.attributes = activity.window.attributes.apply {
                layoutInDisplayCutoutMode = android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT
            }
            activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
    }
}

private val PRESETS = listOf("saver", "balanced", "quality")
/** Launches any installed PC app (Start Menu, /Applications, .desktop) in the desktop view. */
@Composable
private fun AppLauncher(ws: WsClient, onDismiss: () -> Unit) {
    var q by remember { mutableStateOf("") }
    LaunchedEffect(q) { delay(250); ws.discoverApps(q, guiOnly = true) }
    AlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = { TextButton(onClick = onDismiss) { Text("Close") } },
        title = { Text("Open on PC") },
        text = {
            Column {
                OutlinedTextField(value = q, onValueChange = { q = it }, singleLine = true,
                    placeholder = { Text("Search apps…") }, modifier = Modifier.fillMaxWidth())
                LazyColumn(Modifier.heightIn(max = 360.dp)) {
                    items(ws.apps.filter { it.isGui }) { app ->
                        Text(app.name, modifier = Modifier.fillMaxWidth()
                            .clickable { ws.guiOpenPath(app.path); onDismiss() }
                            .padding(vertical = 12.dp))
                    }
                }
            }
        },
    )
}

/** One desktop mouse or nav button, the same in the rail and in the row under the picture. */
@Composable
private fun PcButton(
    mod: Modifier,
    label: String,
    filled: Boolean = false,
    onClick: () -> Unit,
    pad: PaddingValues = PaddingValues(horizontal = 4.dp),
) {
    if (filled) FilledTonalButton(onClick = onClick, modifier = mod, contentPadding = pad) { Text(label) }
    else OutlinedButton(onClick = onClick, modifier = mod, contentPadding = pad) { Text(label) }
}

/** Key combinations used all the time, one tap each, spelled for the PC's OS. */
@Composable
private fun ShortcutBar(ws: WsClient) {
    val shortcuts = shortcutsFor(ws.targetOs)
    androidx.compose.foundation.lazy.LazyRow(
        Modifier.fillMaxWidth().height(40.dp).padding(horizontal = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        items(shortcuts.size) { i ->
            val (label, combo) = shortcuts[i]
            OutlinedButton(onClick = { ws.desktopKey(combo.vk, combo.mods) }, contentPadding = PaddingValues(horizontal = 10.dp), modifier = Modifier.height(34.dp)) {
                Text(label, style = MaterialTheme.typography.labelMedium, maxLines = 1)
            }
        }
    }
}

/** The measured capture methods, plus the check that proves the gate made the difference. */
@Composable
private fun CaptureDialog(ws: WsClient, onClose: () -> Unit) {
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Game capture") },
        confirmButton = { TextButton(onClick = onClose) { Text("Done") } },
        dismissButton = { TextButton(onClick = { ws.captureCheck() }) { Text("Check this window") } },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    "Automatic tries the methods in order and stops at the first that reads the window. " +
                        "Pick one to make a working method repeatable.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (ws.captureChoices.isEmpty()) {
                    Text("Asking the PC for its methods...", style = MaterialTheme.typography.bodySmall)
                }
                ws.captureChoices.forEach { c ->
                    TextButton(onClick = { ws.captureUse(c.id); ws.captureModes() }) {
                        Text(
                            (if (c.current) "[on] " else "") + c.label +
                                (if (c.note.isNotEmpty()) " - " + c.note else ""),
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
                if (ws.captureNote.isNotEmpty()) {
                    Text(ws.captureNote, style = MaterialTheme.typography.bodySmall)
                }
            }
        },
    )
}

/** Recent clippy captures, newest first. */
@Composable
private fun ClippyDialog(ws: WsClient, onClose: () -> Unit) {
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Clippy captures") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    if (ws.clippy.running) "Recording Ctrl+C. Folder: ${ws.clippy.dir}"
                    else "Not recording. Start it here, then press Ctrl+C in the game.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (ws.clippy.history.isEmpty()) {
                    Text("No captures yet. Typed text in the game is kept even when its copy stays in the game.",
                        style = MaterialTheme.typography.bodySmall)
                } else {
                    LazyColumn(Modifier.heightIn(max = 340.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(ws.clippy.history.reversed()) { cap ->
                            val body = cap.body
                            Column {
                                Text(
                                    (cap.window.ifBlank { "PC" }) + " · " + cap.body.length + " chars",
                                    style = MaterialTheme.typography.labelMedium,
                                    maxLines = 1,
                                )
                                Text(body.take(160) + if (body.length > 160) "…" else "",
                                    style = MaterialTheme.typography.bodySmall, maxLines = 3)
                                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                    TextButton(onClick = { ws.clippyPaste(false, cap.at) }) { Text("To PC clipboard") }
                                    TextButton(onClick = { ws.clippyPaste(true, cap.at) }) { Text("Paste") }
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onClose) { Text("Close") } },
        dismissButton = { TextButton(onClick = { ws.clippyStatus() }) { Text("Refresh") } },
    )
}
