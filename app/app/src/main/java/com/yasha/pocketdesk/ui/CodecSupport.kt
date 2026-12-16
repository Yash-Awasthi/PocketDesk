package com.yasha.pocketdesk.ui

import android.media.MediaCodecList
import android.media.MediaFormat

/** Wire codec names to their Android MIME type. */
internal fun codecMime(codec: String): String = when (codec) {
    "hevc" -> MediaFormat.MIMETYPE_VIDEO_HEVC
    "av1" -> MediaFormat.MIMETYPE_VIDEO_AV1
    else -> MediaFormat.MIMETYPE_VIDEO_AVC
}

/** Codecs this device can hardware-decode, best first, for the daemon to choose among. */
internal fun decodableCodecs(): List<String> {
    val list = MediaCodecList(MediaCodecList.REGULAR_CODECS)
    fun hardwareDecoders(mime: String): List<String> = list.codecInfos.filter { info ->
        !info.isEncoder && info.isHardwareAccelerated &&
            info.supportedTypes.any { it.equals(mime, ignoreCase = true) }
    }.map { it.name }
    return offeredCodecs(
        av1Decoders = hardwareDecoders(MediaFormat.MIMETYPE_VIDEO_AV1),
        hevc = hardwareDecoders(MediaFormat.MIMETYPE_VIDEO_HEVC).isNotEmpty(),
        // Android 11 has no SoC field; the decoder names still give a MediaTek phone away there.
        soc = if (android.os.Build.VERSION.SDK_INT >= 31) android.os.Build.SOC_MANUFACTURER else null,
    )
}

/** What to offer the daemon. */
internal fun offeredCodecs(av1Decoders: List<String>, hevc: Boolean, soc: String?): List<String> = buildList {
    if (av1Decoders.isNotEmpty() && !isMediaTek(av1Decoders, soc)) add("av1")
    if (hevc) add("hevc")
    add("h264")
}

private fun isMediaTek(decoders: List<String>, soc: String?): Boolean =
    soc.equals("Mediatek", ignoreCase = true) ||
        decoders.any { it.startsWith("c2.mtk.", ignoreCase = true) || it.startsWith("OMX.MTK.", ignoreCase = true) }
