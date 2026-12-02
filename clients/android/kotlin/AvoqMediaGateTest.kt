/*
 * Avoq: the upload gate decides by bytes first. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.libraries.mediaupload.impl

import android.graphics.Bitmap
import android.graphics.Color
import androidx.exifinterface.media.ExifInterface
import androidx.test.platform.app.InstrumentationRegistry
import com.google.common.truth.Truth.assertThat
import io.element.android.libraries.core.mimetype.MimeTypes
import io.element.android.libraries.mediaupload.api.MediaUploadInfo
import io.element.android.libraries.mediaupload.api.avoqReadBytesAndDelete
import io.element.android.tests.testutils.fake.FakeTemporaryUriDeleter
import io.element.android.libraries.preferences.api.store.VideoCompressionPreset
import io.element.android.services.toolbox.test.sdk.FakeBuildVersionSdkIntProvider
import io.element.android.tests.testutils.robolectric.RobolectricTest
import io.element.android.tests.testutils.testCoroutineDispatchers
import io.element.android.libraries.mediaupload.api.MediaOptimizationConfig
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Test
import org.robolectric.annotation.GraphicsMode
import java.io.File

@GraphicsMode(GraphicsMode.Mode.NATIVE)
class AvoqMediaGateTest : RobolectricTest() {
    private val context get() = InstrumentationRegistry.getInstrumentation().context
    private val uploads get() = File(context.cacheDir, "uploads")

    private fun photo(name: String): File {
        val f = File(context.cacheDir, name)
        val bmp = Bitmap.createBitmap(64, 48, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.rgb(10, 120, 200)) }
        f.outputStream().use { bmp.compress(Bitmap.CompressFormat.JPEG, 90, it) }
        ExifInterface(f).apply {
            setLatLong(45.815, 15.9819)
            setAttribute(ExifInterface.TAG_MAKE, "TestCam")
            setAttribute(ExifInterface.TAG_USER_COMMENT, "secret comment")
            saveAttributes()
        }
        assertThat(ExifInterface(f).latLong).isNotNull()
        return f
    }

    private fun assertCleanPhoto(f: File) {
        assertThat(ExifInterface(f).latLong).isNull()
        val raw = String(f.readBytes(), Charsets.ISO_8859_1)
        assertThat(raw).doesNotContain("TestCam")
        assertThat(raw).doesNotContain("secret comment")
        assertThat(raw).doesNotContain("Exif")
    }

    private fun file(name: String, bytes: ByteArray) = File(context.cacheDir, name).apply { writeBytes(bytes) }

    private suspend fun TestScope.preprocess(
        file: File,
        mimeType: String,
        transcoder: VideoCompressor? = null,
    ): Result<MediaUploadInfo> {
        val processor = AndroidMediaPreProcessor(
            context = context,
            thumbnailFactory = ThumbnailFactory(context, FakeBuildVersionSdkIntProvider(36)),
            imageCompressor = ImageCompressor(context, testCoroutineDispatchers()),
            // the real transcoder never finishes under Robolectric: this one fails at once, like a codec the phone lacks
            videoCompressor = transcoder ?: object : VideoCompressor(context) {
                override fun compress(uri: android.net.Uri, videoCompressionPreset: VideoCompressionPreset) =
                    kotlinx.coroutines.flow.flow<VideoTranscodingEvent> { error("cannot transcode") }
            },
            coroutineDispatchers = testCoroutineDispatchers(),
            temporaryUriDeleter = FakeTemporaryUriDeleter(deleteLambda = {}),
        )
        return processor.process(
            uri = android.net.Uri.fromFile(file),
            mimeType = mimeType,
            deleteOriginal = false,
            mediaOptimizationConfig = MediaOptimizationConfig(compressImages = false, videoCompressionPreset = VideoCompressionPreset.STANDARD),
        )
    }

    private fun Result<MediaUploadInfo>.refused(): Boolean {
        val e = exceptionOrNull() ?: return false
        return e is AvoqImageRefusedException || e.cause is AvoqImageRefusedException
    }

    private fun noRawCopyLeft() {
        assertThat(uploads.listFiles().orEmpty().filter { it.name.startsWith("avoq-raw-") }).isEmpty()
    }

    @Test
    fun `a photo is cleaned whatever type it is declared as - video, audio, svg, file`() = runTest {
        for ((name, type) in listOf("IMG_1.mp4" to MimeTypes.Mp4, "IMG_2.mp3" to MimeTypes.Mp3, "IMG_3.svg" to MimeTypes.Svg, "IMG_4.dat" to MimeTypes.OctetStream, "IMG_5.mov" to "video/quicktime")) {
            val info = preprocess(photo(name), type).getOrThrow()
            assertThat(info.file.name).isEqualTo("image.jpg")
            assertCleanPhoto(info.file)
            // never sent as the video, the audio or the SVG it claimed to be
            assertThat(info).isInstanceOf(if (type == MimeTypes.Svg) MediaUploadInfo.Image::class.java else MediaUploadInfo.AnyFile::class.java)
        }
        noRawCopyLeft()
    }

    @Test
    fun `an MP4 sent as a file is cleaned in place and named video mp4`() = runTest {
        val info = preprocess(file("VID_20261130_101500.dat", AvoqMp4Fixture.standard(moovFirst = true)), MimeTypes.OctetStream).getOrThrow()
        assertThat(info).isInstanceOf(MediaUploadInfo.AnyFile::class.java)
        assertThat(info.file.name).isEqualTo("video.mp4")
        assertThat((info as MediaUploadInfo.AnyFile).fileInfo.mimetype).isEqualTo("video/mp4")
        val text = String(info.file.readBytes(), Charsets.ISO_8859_1)
        assertThat(text).doesNotContain("SECRET")
        assertThat(text).doesNotContain("45.8150")
        assertThat(text).contains("VIDEO-FRAME-ONE")
        noRawCopyLeft()
    }

    @Test
    fun `a video that cannot be transcoded is cleaned, never sent as the original`() = runTest {
        // the fixture is no real video: the transcoder fails and the fallback takes over
        val info = preprocess(file("VID_1.mp4", AvoqMp4Fixture.standard(moovFirst = false)), MimeTypes.Mp4).getOrThrow()
        assertThat(info.file.name).isEqualTo("video.mp4")
        val text = String(info.file.readBytes(), Charsets.ISO_8859_1)
        assertThat(text).doesNotContain("SECRET")
        assertThat(text).doesNotContain("GPMD")
        noRawCopyLeft()
    }

    @Test
    fun `a video that can neither be transcoded nor cleaned is refused`() = runTest {
        val fragmented = AvoqMp4Fixture.mp4(listOf(AvoqMp4Fixture.Track("vide", AvoqMp4Fixture.videoSamples)), fragmented = true)
        assertThat(preprocess(file("frag.mp4", fragmented), MimeTypes.Mp4).refused()).isTrue()
        assertThat(preprocess(file("frag.bin", fragmented), MimeTypes.OctetStream).refused()).isTrue()
        val webm = byteArrayOf(0x1a, 0x45, 0xdf.toByte(), 0xa3.toByte()) + ByteArray(200)
        assertThat(preprocess(file("clip.webm", webm), "video/webm").refused()).isTrue()
        assertThat(preprocess(file("clip.bin", webm), MimeTypes.OctetStream).refused()).isTrue()
        assertThat(preprocess(file("notvideo.mp4", "plain text, nothing else".toByteArray()), MimeTypes.Mp4).refused()).isTrue()
        noRawCopyLeft()
    }

    @Test
    fun `camera raw and other undecodable pictures are refused whatever they are called`() = runTest {
        fun b(vararg x: Int) = ByteArray(x.size) { x[it].toByte() }
        val formats = mapOf(
            "Fujifilm RAF" to "FUJIFILMCCD-RAW 0201".toByteArray(),
            "Olympus ORF" to "IIRO".toByteArray() + b(8, 0, 0, 0),
            "Olympus ORF 2" to "IIRS".toByteArray() + b(8, 0, 0, 0),
            "Olympus ORF 3" to "MMOR".toByteArray() + b(0, 0, 0, 8),
            "Panasonic RW2" to "II".toByteArray() + b(0x55, 0, 0x18, 0, 0, 0),
            "Sigma X3F" to "FOVb".toByteArray(),
            "Canon CR3" to b(0, 0, 0, 0x18) + "ftypcrx ".toByteArray() + b(0, 0, 0, 1) + "crx isom".toByteArray(),
            "Canon CRW" to "II".toByteArray() + b(0x1a, 0, 0, 0) + "HEAPCCDR".toByteArray(),
            "BigTIFF" to "II+".toByteArray() + b(0),
            "JPEG 2000 file" to b(0, 0, 0, 0x0c) + "jP  ".toByteArray() + b(0x0d, 0x0a, 0x87, 0x0a),
            "JPEG 2000 codestream" to b(0xff, 0x4f, 0xff, 0x51),
            "JPEG XR" to "II".toByteArray() + b(0xbc, 1),
            "Photoshop" to "8BPS".toByteArray() + b(0, 1),
            "OpenEXR" to b(0x76, 0x2f, 0x31, 0x01),
            "GIMP" to "gimp xcf file".toByteArray(),
        )
        for ((format, head) in formats) {
            val bytes = head + ByteArray(128)
            assertThat(AvoqImageSanitizer.sniff(bytes)).isNotNull()
            assertThat(preprocess(file("renamed.dat", bytes), MimeTypes.OctetStream).refused()).isTrue()
            assertThat(preprocess(file("renamed.mp4", bytes), MimeTypes.Mp4).refused()).isTrue()
            assertThat(format).isNotEmpty()
        }
        noRawCopyLeft()
    }

    @Test
    fun `plain files pass with their content but under a neutral name`() = runTest {
        val info = preprocess(file("sample_document_01.txt", "just text".toByteArray()), "text/plain").getOrThrow()
        assertThat(info.file.readText()).isEqualTo("just text")
        assertThat(info.file.name).isEqualTo("file.txt")
        // an extension that is no plain extension is dropped
        assertThat(preprocess(file("notes.t x t", "x".toByteArray()), "text/plain").getOrThrow().file.name).isEqualTo("file")
        assertThat(preprocess(file("README", "x".toByteArray()), "text/plain").getOrThrow().file.name).isEqualTo("file")
    }

    @Test
    fun `audio files are sent as audio with a neutral name, the recorder name never leaves`() = runTest {
        // the content of an audio file is not cleaned (tags stay); only the name is replaced
        val mp3 = "ID3".toByteArray() + ByteArray(64)
        val info = preprocess(file("Recording_20261201_143022.mp3", mp3), MimeTypes.Mp3).getOrThrow()
        assertThat(info).isInstanceOf(MediaUploadInfo.Audio::class.java)
        assertThat(info.file.name).isEqualTo("audio.mp3")
    }

    @Test
    fun `svg is refused by name, by type and by content, also far from the start`() = runTest {
        val svg = "<svg xmlns=\"http://www.w3.org/2000/svg\"><metadata>SECRET</metadata></svg>".toByteArray()
        assertThat(preprocess(file("logo.svg", svg), MimeTypes.Svg).refused()).isTrue()
        assertThat(preprocess(file("logo.svg", "plain".toByteArray()), "text/plain").refused()).isTrue()
        assertThat(preprocess(file("notes.txt", svg), "text/plain").refused()).isTrue()
        assertThat(preprocess(file("notes.dat", svg), MimeTypes.OctetStream).refused()).isTrue()
        // an XML prologue and a long comment push the <svg start past the first 64 bytes
        val late = ("<?xml version=\"1.0\"?>\n<!-- " + "x".repeat(600) + " -->\n").toByteArray() + svg
        assertThat(preprocess(file("drawing.xml", late), "application/xml").refused()).isTrue()
        assertThat(AvoqSvg.looksLikeSvg("a.txt", "text/plain", "plain text".toByteArray())).isFalse()
        noRawCopyLeft()
    }

    @Test
    fun `a transcoded video the cleaner refuses is deleted and never sent`() = runTest {
        // the transcoder "succeeds" but writes something the cleaner cannot check (a fragmented file)
        val written = File(context.cacheDir, "transcoded-output.mp4")
        val transcoder = object : VideoCompressor(context) {
            override fun compress(uri: android.net.Uri, videoCompressionPreset: VideoCompressionPreset) =
                kotlinx.coroutines.flow.flow<VideoTranscodingEvent> {
                    written.writeBytes(AvoqMp4Fixture.mp4(listOf(AvoqMp4Fixture.Track("vide", AvoqMp4Fixture.videoSamples)), fragmented = true))
                    emit(VideoTranscodingEvent.Completed(written))
                }
        }
        val result = preprocess(file("VID_2.mp4", AvoqMp4Fixture.standard(moovFirst = true)), MimeTypes.Mp4, transcoder)
        assertThat(result.refused()).isTrue()
        assertThat(written.exists()).isFalse()
        noRawCopyLeft()
    }

    @Test
    fun `a raw copy left by a killed process is removed when the pre-processor starts`() = runTest {
        uploads.mkdirs()
        val stale = File(uploads, "avoq-raw-11111111-2222-3333-4444-555555555555").apply { writeText("photo with EXIF") }
        val other = File(uploads, "queued-upload.jpg").apply { writeText("queued") }
        preprocess(file("notes2.txt", "x".toByteArray()), "text/plain").getOrThrow()
        assertThat(stale.exists()).isFalse()
        assertThat(other.exists()).isTrue()
    }

    @Test
    fun `an avatar upload leaves no copy in the cache`() = runTest {
        val info = preprocess(photo("avatar.jpg"), MimeTypes.Jpeg).getOrThrow()
        val folder = info.file.parentFile!!
        assertThat(folder.name).startsWith("avoq-")
        val bytes = info.avoqReadBytesAndDelete()
        assertThat(bytes.size).isGreaterThan(0)
        assertThat(info.file.exists()).isFalse()
        assertThat(folder.exists()).isFalse()
        (info as? MediaUploadInfo.Image)?.thumbnailFile?.let { assertThat(it.exists()).isFalse() }
    }
}
