package com.yasha.pocketdesk.ui

import android.media.MediaCodecList
import android.media.MediaFormat

/** Wire codec names to their Android MIME type. */
internal fun codecMime(codec: String): String = when (codec) {
    "hevc" -> MediaFormat.MIMETYPE_VIDEO_HEVC
    "av1" -> MediaFormat.MIMETYPE_VIDEO_AV1
    else -> MediaFormat.MIMETYPE_VIDEO_AVC
}

/**
 * Codecs this device can hardware-decode, best first, for the daemon to choose among. H.264 is
 * always included as the floor; HEVC and AV1 only when a decoder for them exists. A software-only
 * AV1 decoder (common below flagships) is left out: it cannot keep up with a live screen.
 */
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

/**
 * What to offer the daemon. AV1 is withheld on MediaTek: under a live desktop stream its video
 * co-processor firmware hangs and the kernel panics (vcp_excep.c BUG, seen on MT6989), rebooting the phone.
 */
internal fun offeredCodecs(av1Decoders: List<String>, hevc: Boolean, soc: String?): List<String> = buildList {
    if (av1Decoders.isNotEmpty() && !isMediaTek(av1Decoders, soc)) add("av1")
    if (hevc) add("hevc")
    add("h264")
}

private fun isMediaTek(decoders: List<String>, soc: String?): Boolean =
    soc.equals("Mediatek", ignoreCase = true) ||
        decoders.any { it.startsWith("c2.mtk.", ignoreCase = true) || it.startsWith("OMX.MTK.", ignoreCase = true) }
