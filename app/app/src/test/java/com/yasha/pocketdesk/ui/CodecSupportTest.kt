package com.yasha.pocketdesk.ui

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** AV1 is offered wherever it is hardware-decoded, except on MediaTek, whose decoder firmware panics the kernel. */
class CodecSupportTest {

    @Test
    fun `a non-MediaTek AV1 decoder is offered first`() {
        assertEquals(listOf("av1", "hevc", "h264"), offeredCodecs(listOf("c2.qti.av1.decoder"), hevc = true, soc = "QTI"))
    }

    @Test
    fun `MediaTek by SoC never gets AV1`() {
        assertEquals(listOf("hevc", "h264"), offeredCodecs(listOf("c2.android.av1.decoder"), hevc = true, soc = "Mediatek"))
    }

    @Test
    fun `MediaTek by decoder name never gets AV1, whatever the SoC string says`() {
        assertEquals(listOf("hevc", "h264"), offeredCodecs(listOf("c2.mtk.av1.decoder"), hevc = true, soc = null))
        assertEquals(listOf("h264"), offeredCodecs(listOf("OMX.MTK.VIDEO.DECODER.AV1"), hevc = false, soc = ""))
    }

    @Test
    fun `H264 is always the floor`() {
        assertEquals(listOf("h264"), offeredCodecs(emptyList(), hevc = false, soc = "Google"))
    }
}
