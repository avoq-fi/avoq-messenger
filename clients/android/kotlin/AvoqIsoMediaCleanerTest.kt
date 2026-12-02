/*
 * Avoq: tests for the MP4 / QuickTime metadata cleaning. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.libraries.mediaupload.impl

import com.google.common.truth.Truth.assertThat
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.File

/** Builds small MP4 files with everything a phone or an action camera hides in them. */
object AvoqMp4Fixture {
    const val SECRET = "SECRET+45.8150+015.9819/"
    private val TIME = byteArrayOf(0xe1.toByte(), 0xb2.toByte(), 0xc3.toByte(), 0xd4.toByte())

    class Track(
        val handler: String,
        val samples: List<ByteArray>,
        val fixedSize: Int? = null,
        val external: Boolean = false,
    ) {
        var offsets: List<Int> = samples.map { 0 }
    }

    private fun be32(n: Int) = byteArrayOf((n ushr 24).toByte(), (n ushr 16).toByte(), (n ushr 8).toByte(), n.toByte())
    private fun enc(s: String) = s.toByteArray(Charsets.ISO_8859_1)
    private fun zeros(n: Int) = ByteArray(n)
    private fun cat(vararg parts: ByteArray): ByteArray = ByteArrayOutputStream().apply { parts.forEach { write(it) } }.toByteArray()
    private fun box(type: String, vararg parts: ByteArray): ByteArray {
        val body = cat(*parts)
        return cat(be32(body.size + 8), enc(type), body)
    }

    private fun full(type: String, vararg parts: ByteArray) = box(type, zeros(4), *parts)

    private fun trak(t: Track): ByteArray {
        val video = t.handler == "vide"
        val entry = if (video) {
            box(
                "avc1", zeros(6), byteArrayOf(0, 1), zeros(16), byteArrayOf(0, 160.toByte(), 0, 120), zeros(8), zeros(4), byteArrayOf(0, 1),
                cat(enc("SECRETENCODER NAME"), zeros(14)), byteArrayOf(0, 24), byteArrayOf(-1, -1),
                box("avcC", byteArrayOf(1, 2, 3, 4)), box("uuid", enc(SECRET)),
            )
        } else {
            box(if (t.handler == "soun") "mp4a" else "gpmd", zeros(6), byteArrayOf(0, 1), zeros(20))
        }
        val stsz = if (t.fixedSize != null) {
            full("stsz", be32(t.fixedSize), be32(t.samples.size))
        } else {
            full("stsz", be32(0), be32(t.samples.size), *t.samples.map { be32(it.size) }.toTypedArray())
        }
        val stbl = box(
            "stbl",
            full("stsd", be32(1), entry),
            full("stts", be32(1), be32(t.samples.size), be32(100)),
            full("stsc", be32(1), be32(1), be32(1), be32(1)),
            stsz,
            full("stco", be32(t.samples.size), *t.offsets.map { be32(it) }.toTypedArray()),
        )
        val dref = full("dref", be32(1), box("url ", byteArrayOf(0, 0, 0, if (t.external) 0 else 1), if (t.external) enc("http://example.org/x") else zeros(0)))
        return box(
            "trak",
            full("tkhd", TIME, TIME, be32(1), zeros(60)),
            box(
                "mdia",
                full("mdhd", TIME, TIME, be32(1000), be32(1000), zeros(4)),
                full("hdlr", zeros(4), enc(t.handler), zeros(12), enc("SECRET Camera Handler\u0000")),
                box("minf", if (video) full("vmhd", zeros(8)) else full("smhd", zeros(4)), box("dinf", dref), stbl),
            ),
            box("udta", box("©xyz", enc(SECRET))),
            box("meta", enc(SECRET)),
            box("tref", box("cdsc", be32(2))),
        )
    }

    fun mp4(
        tracks: List<Track>,
        hidden: ByteArray = zeros(0),
        moovFirst: Boolean = false,
        fragmented: Boolean = false,
        brand: String = "isom",
    ): ByteArray {
        val ftyp = box("ftyp", enc(brand), be32(0), enc("isommp42"))
        fun moov() = box(
            "moov",
            full("mvhd", TIME, TIME, be32(1000), be32(1000), zeros(80)),
            *tracks.map { trak(it) }.toTypedArray(),
            box("udta", box("©xyz", enc(SECRET)), box("©mak", enc("SECRETMAKE"))),
            box("meta", enc("mdta com.apple.quicktime.location.ISO6709 $SECRET")),
            box("uuid", enc("<x:xmpmeta>$SECRET</x:xmpmeta>")),
        )
        var p = ftyp.size + (if (moovFirst) moov().size else 0) + 8
        for (t in tracks) {
            t.offsets = t.samples.map { s -> p.also { p += s.size } }
        }
        val moov = moov()
        val mdat = box("mdat", *tracks.flatMap { it.samples }.toTypedArray(), hidden)
        val tail = cat(box("free", enc(SECRET)), box("XMP_", enc(SECRET)), if (fragmented) box("moof", zeros(8)) else zeros(0))
        return if (moovFirst) cat(ftyp, moov, mdat, tail) else cat(ftyp, mdat, moov, tail)
    }

    val videoSamples get() = listOf(enc("VIDEO-FRAME-ONE-0123456789"), enc("VIDEO-FRAME-TWO-0123456789"))
    val audioSamples get() = listOf(enc("AUDIO-PACKET-ONE-abcdefghij"), enc("AUDIO-PACKET-TWO-abcdefghij"))
    val gpsSamples get() = listOf(enc("GPMD $SECRET"))

    /** Video, sound, a GPS data track and bytes that no track uses. */
    fun standard(moovFirst: Boolean) = mp4(
        tracks = listOf(Track("vide", videoSamples), Track("soun", audioSamples), Track("meta", gpsSamples)),
        hidden = enc("HIDDEN $SECRET"),
        moovFirst = moovFirst,
    )
}

class AvoqIsoMediaCleanerTest {
    @get:Rule val folder = TemporaryFolder()

    private fun text(b: ByteArray) = String(b, Charsets.ISO_8859_1)
    private fun write(bytes: ByteArray, name: String = "in.mp4"): File = folder.newFile(name).apply { writeBytes(bytes) }
    private fun refused(bytes: ByteArray) {
        val file = write(bytes, "refused-${System.nanoTime()}.mp4")
        assertThrows(AvoqImageRefusedException::class.java) { AvoqIsoMediaCleaner.clean(file) }
        // a refused file is never changed half-way
        assertThat(file.readBytes()).isEqualTo(bytes)
    }

    @Test
    fun `location, device, times and data tracks go, pictures and sound stay where they were`() {
        for (moovFirst in listOf(false, true)) {
            val before = AvoqMp4Fixture.standard(moovFirst)
            assertThat(text(before)).contains("SECRET")
            val file = write(before, "standard-$moovFirst.mp4")
            val result = AvoqIsoMediaCleaner.clean(file)
            val after = file.readBytes()

            assertThat(result.video).isTrue()
            assertThat(result.fileName).isEqualTo("video.mp4")
            assertThat(result.mimeType).isEqualTo("video/mp4")
            assertThat(after.size).isEqualTo(before.size)
            val t = text(after)
            for (gone in listOf("SECRET", "45.8150", "GPMD", "HIDDEN", "xmpmeta", "udta", "tref", text(byteArrayOf(0xe1.toByte(), 0xb2.toByte(), 0xc3.toByte(), 0xd4.toByte())))) {
                assertThat(t).doesNotContain(gone)
            }
            for (sample in AvoqMp4Fixture.videoSamples + AvoqMp4Fixture.audioSamples) {
                val at = text(before).indexOf(text(sample))
                assertThat(at).isGreaterThan(0)
                assertThat(t.indexOf(text(sample))).isEqualTo(at)
            }
            assertThat(t.split("trak").size - 1).isEqualTo(2)
            assertThat(t).contains("avcC")
            // cleaning a clean file changes nothing
            AvoqIsoMediaCleaner.clean(file)
            assertThat(file.readBytes()).isEqualTo(after)
        }
    }

    @Test
    fun `an audio file stays audio and a QuickTime file stays QuickTime`() {
        val audio = AvoqIsoMediaCleaner.clean(write(AvoqMp4Fixture.mp4(listOf(AvoqMp4Fixture.Track("soun", AvoqMp4Fixture.audioSamples))), "a.m4a"))
        assertThat(audio.video).isFalse()
        assertThat(audio.fileName).isEqualTo("audio.m4a")
        assertThat(audio.mimeType).isEqualTo("audio/mp4")
        val mov = AvoqIsoMediaCleaner.clean(write(AvoqMp4Fixture.mp4(listOf(AvoqMp4Fixture.Track("vide", AvoqMp4Fixture.videoSamples)), brand = "qt  "), "a.mov"))
        assertThat(mov.fileName).isEqualTo("video.mov")
        assertThat(mov.mimeType).isEqualTo("video/quicktime")
    }

    @Test
    fun `what cannot be checked is refused and left untouched`() {
        val video = { AvoqMp4Fixture.Track("vide", AvoqMp4Fixture.videoSamples) }
        refused(AvoqMp4Fixture.mp4(listOf(video()), fragmented = true))
        refused(AvoqMp4Fixture.mp4(listOf(AvoqMp4Fixture.Track("meta", AvoqMp4Fixture.gpsSamples))))
        refused(AvoqMp4Fixture.mp4(listOf(AvoqMp4Fixture.Track("vide", AvoqMp4Fixture.videoSamples, external = true))))
        refused(AvoqMp4Fixture.mp4(listOf(video(), AvoqMp4Fixture.Track("soun", AvoqMp4Fixture.audioSamples, fixedSize = 1))))
        refused(AvoqMp4Fixture.mp4(listOf(AvoqMp4Fixture.Track("vide", listOf("tiny".toByteArray()))), hidden = ByteArray(4000)))
        val whole = AvoqMp4Fixture.standard(false)
        refused(whole.copyOf(whole.size - 30))
        refused(whole.copyOf(40))
        // samples that point outside the media data
        val outside = AvoqMp4Fixture.mp4(listOf(video()), moovFirst = true)
        val stco = text(outside).indexOf("stco")
        outside[stco + 12] = 0
        outside[stco + 13] = 0
        outside[stco + 14] = 0
        outside[stco + 15] = 4
        refused(outside)
        // not an MP4 at all
        refused("just some text, long enough to have a header".toByteArray())
        refused(ByteArray(0))
    }

    @Test
    fun `containers are recognised by their first bytes`() {
        assertThat(AvoqIsoMediaCleaner.looksLikeIsoMedia(AvoqMp4Fixture.standard(true).copyOf(64))).isTrue()
        assertThat(AvoqIsoMediaCleaner.looksLikeIsoMedia(byteArrayOf(0, 0, 0, 8) + "wide".toByteArray() + byteArrayOf(0, 0, 0, 100) + "mdat".toByteArray())).isTrue()
        assertThat(AvoqIsoMediaCleaner.looksLikeIsoMedia("just some text, nothing else".toByteArray())).isFalse()
        assertThat(AvoqIsoMediaCleaner.sniffOtherVideo(byteArrayOf(0x1a, 0x45, 0xdf.toByte(), 0xa3.toByte()) + ByteArray(32))).isTrue()
        assertThat(AvoqIsoMediaCleaner.sniffOtherVideo("RIFF".toByteArray() + ByteArray(4) + "AVI LIST".toByteArray())).isTrue()
        assertThat(AvoqIsoMediaCleaner.sniffOtherVideo("FLV".toByteArray() + ByteArray(8))).isTrue()
        assertThat(AvoqIsoMediaCleaner.sniffOtherVideo("%PDF-1.7 plain".toByteArray())).isFalse()
        // an MP4 is no picture: the picture path leaves it alone
        assertThat(AvoqImageSanitizer.sniff(AvoqMp4Fixture.standard(true).copyOf(64))).isNull()
    }
}
