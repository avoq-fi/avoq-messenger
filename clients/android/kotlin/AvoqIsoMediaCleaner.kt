/*
 * Avoq: no video or audio file in an MP4 / QuickTime container leaves the device with its metadata.
 * Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.libraries.mediaupload.impl

import java.io.File
import java.io.RandomAccessFile

/**
 * Cleans an MP4 / QuickTime file in place, without re-encoding and without moving a single sample. Used when a video
 * cannot be transcoded (the transcoder already writes a clean file) and for MP4 / QuickTime files that are sent as
 * files or as audio.
 *
 * - Every box that is not needed to play the pictures and the sound becomes an empty "free" box of the same size, its
 *   content overwritten with zeros: udta (the place of recording as "©xyz", device, software), meta (QuickTime
 *   "location.ISO6709"), uuid (XMP) and anything unknown.
 * - Every track that is not video or sound is removed the same way (GPS telemetry, subtitles, timecode).
 * - Every byte of the media data that no remaining video or sound sample uses is overwritten with zeros.
 * - Creation and modification times, handler names and encoder names are zeroed.
 *
 * Offsets never change, so the sample tables stay valid. What cannot be checked this way (fragmented files, samples
 * stored outside the file, a truncated or unusual structure) is refused with [AvoqImageRefusedException]: the caller
 * must not send the file then.
 */
object AvoqIsoMediaCleaner {
    data class Clean(val video: Boolean, val quickTime: Boolean) {
        val fileName: String get() = if (!video) "audio.m4a" else if (quickTime) "video.mov" else "video.mp4"
        val mimeType: String get() = if (!video) "audio/mp4" else if (quickTime) "video/quicktime" else "video/mp4"
    }

    private class Box(val type: String, val start: Long, val body: Long, val end: Long)

    /** Largest "moov" box read into memory (sample tables of several hours of video are a few megabytes). */
    private const val MAX_MOOV = 64L * 1024 * 1024

    private val TOP_LEVEL_KEEP = setOf("ftyp", "moov", "mdat")
    private val MOOV_KEEP = setOf("mvhd", "trak")
    private val TRAK_KEEP = setOf("tkhd", "mdia", "edts", "tapt")
    private val MDIA_KEEP = setOf("mdhd", "hdlr", "minf", "elng")
    private val MINF_KEEP = setOf("vmhd", "smhd", "dinf", "stbl", "hdlr")
    private val STBL_KEEP = setOf("stsd", "stts", "ctts", "cslg", "stsc", "stsz", "stz2", "stco", "co64", "stss", "stsh", "sdtp", "sbgp", "sgpd", "stps")
    private val PADDING = setOf("free", "skip", "wide")

    private fun refuse(reason: String): Nothing = throw AvoqImageRefusedException("video cannot be cleaned: $reason")

    private fun u8(b: ByteArray, i: Int) = b[i].toInt() and 0xff
    private fun u32(b: ByteArray, i: Int): Long =
        (u8(b, i).toLong() shl 24) or (u8(b, i + 1).toLong() shl 16) or (u8(b, i + 2).toLong() shl 8) or u8(b, i + 3).toLong()

    private fun u64(b: ByteArray, i: Int): Long {
        val hi = u32(b, i)
        if (hi > 0x1fffff) refuse("offset beyond what can be checked")
        return (hi shl 32) or u32(b, i + 4)
    }

    private fun fourcc(b: ByteArray, i: Int) = String(b, i, 4, Charsets.ISO_8859_1)

    /** True when the first bytes look like an MP4 / QuickTime file (video or audio; pictures are sniffed before). */
    fun looksLikeIsoMedia(head: ByteArray): Boolean {
        if (head.size < 12) return false
        val type = fourcc(head, 4)
        if (type == "ftyp") return true
        val size = u32(head, 0)
        return type in setOf("moov", "mdat", "wide", "pnot", "skip") && (size == 1L || size >= 8)
    }

    /** Video containers that are not MP4 / QuickTime: Matroska and WebM, AVI, ASF/WMV, Flash video, MPEG streams, RealMedia. */
    fun sniffOtherVideo(b: ByteArray): Boolean {
        fun at(i: Int, s: String) = b.size >= i + s.length && s.indices.all { b[i + it] == s[it].code.toByte() }
        fun u(i: Int) = b[i].toInt() and 0xff
        if (b.size >= 4 && u(0) == 0x1a && u(1) == 0x45 && u(2) == 0xdf && u(3) == 0xa3) return true
        if (at(0, "RIFF") && at(8, "AVI ")) return true
        if (b.size >= 4 && u(0) == 0x30 && u(1) == 0x26 && u(2) == 0xb2 && u(3) == 0x75) return true
        if (at(0, "FLV")) return true
        if (b.size >= 4 && u(0) == 0 && u(1) == 0 && u(2) == 1 && (u(3) == 0xba || u(3) == 0xb3)) return true
        if (at(0, ".RMF")) return true
        return false
    }

    // ---------------------------------------------------------------- boxes inside the "moov" buffer

    /** Children of the range [from, to) of [m]; offsets are positions in [m]. */
    private fun boxes(m: ByteArray, from: Int, to: Int): List<Box> {
        val out = ArrayList<Box>()
        var p = from
        while (p < to) {
            if (p + 8 > to) refuse("truncated box header")
            var size = u32(m, p)
            val type = fourcc(m, p + 4)
            var body = p + 8
            if (size == 1L) {
                if (p + 16 > to) refuse("truncated box header")
                size = u64(m, p + 8)
                body = p + 16
            } else if (size == 0L) {
                size = (to - p).toLong()
            }
            if (size < body - p || p + size > to) refuse("box \"$type\" does not fit its parent")
            out.add(Box(type, p.toLong(), body.toLong(), p + size))
            p += size.toInt()
        }
        return out
    }

    private fun blank(m: ByteArray, box: Box) {
        val s = box.start.toInt()
        m[s + 4] = 'f'.code.toByte()
        m[s + 5] = 'r'.code.toByte()
        m[s + 6] = 'e'.code.toByte()
        m[s + 7] = 'e'.code.toByte()
        m.fill(0, box.body.toInt(), box.end.toInt())
    }

    private fun keepOnly(m: ByteArray, parent: Box, keep: Set<String>): List<Box> {
        val kept = ArrayList<Box>()
        for (child in boxes(m, parent.body.toInt(), parent.end.toInt())) {
            if (child.type in keep) kept.add(child) else blank(m, child)
        }
        return kept
    }

    private fun List<Box>.one(type: String): Box? = firstOrNull { it.type == type }

    private fun zeroTimes(m: ByteArray, box: Box) {
        val body = box.body.toInt()
        if (body + 4 > box.end) refuse("\"${box.type}\" too short")
        val len = if (m[body].toInt() == 1) 16 else 8
        if (body + 4 + len > box.end) refuse("\"${box.type}\" too short")
        m.fill(0, body + 4, body + 4 + len)
    }

    /** Absolute byte ranges [start, end) of every sample of a track. */
    private fun sampleRanges(m: ByteArray, stbl: List<Box>, sound: Boolean, out: MutableList<LongArray>) {
        val stsc = stbl.one("stsc")
        val stsz = stbl.one("stsz") ?: stbl.one("stz2")
        val stco = stbl.one("stco")
        val co64 = stbl.one("co64")
        val offsets = stco ?: co64
        if (stsc == null || stsz == null || offsets == null) refuse("sample tables missing")
        fun need(box: Box, n: Long) {
            if (box.body + n > box.end) refuse("\"${box.type}\" too short")
        }

        val sizeBody = stsz.body.toInt()
        need(stsz, 12)
        val sampleCount = u32(m, sizeBody + 8)
        val sizeOf: (Long) -> Long
        if (stsz.type == "stsz") {
            val fixed = u32(m, sizeBody + 4)
            if (fixed != 0L) {
                // QuickTime sound with a "sample size" of 1 counts sample frames, not bytes: its extent cannot be checked
                if (sound && fixed == 1L) refuse("sound stored in a way that cannot be checked")
                sizeOf = { fixed }
            } else {
                need(stsz, 12 + sampleCount * 4)
                sizeOf = { i -> u32(m, sizeBody + 12 + (i * 4).toInt()) }
            }
        } else {
            val field = u8(m, sizeBody + 7)
            if (field != 4 && field != 8 && field != 16) refuse("unknown sample size field")
            need(stsz, 12 + (sampleCount * field + 7) / 8)
            sizeOf = { i ->
                val at = sizeBody + 12
                when (field) {
                    16 -> ((u8(m, at + (i * 2).toInt()) shl 8) or u8(m, at + (i * 2).toInt() + 1)).toLong()
                    8 -> u8(m, at + i.toInt()).toLong()
                    else -> {
                        val byte = u8(m, at + (i / 2).toInt())
                        (if (i % 2 == 0L) byte shr 4 else byte and 0x0f).toLong()
                    }
                }
            }
        }

        val offBody = offsets.body.toInt()
        need(offsets, 8)
        val chunkCount = u32(m, offBody + 4)
        need(offsets, 8 + chunkCount * (if (stco != null) 4 else 8))
        fun chunkOffset(i: Long): Long = if (stco != null) u32(m, offBody + 8 + (i * 4).toInt()) else u64(m, offBody + 8 + (i * 8).toInt())

        val scBody = stsc.body.toInt()
        need(stsc, 8)
        val runs = u32(m, scBody + 4)
        need(stsc, 8 + runs * 12)
        if (chunkCount > 0 && sampleCount > 0 && runs == 0L) refuse("sample tables do not match")

        var sample = 0L
        for (r in 0 until runs.toInt()) {
            val first = u32(m, scBody + 8 + r * 12)
            val perChunk = u32(m, scBody + 12 + r * 12)
            val next = if (r + 1 < runs) u32(m, scBody + 8 + (r + 1) * 12) else chunkCount + 1
            if (first < 1 || next < first || next > chunkCount + 1) refuse("sample tables do not match")
            for (chunk in first until next) {
                var size = 0L
                for (k in 0 until perChunk) {
                    if (sample >= sampleCount) refuse("sample tables do not match")
                    size += sizeOf(sample++)
                }
                val start = chunkOffset(chunk - 1)
                if (size > 0) out.add(longArrayOf(start, start + size))
            }
        }
        if (sample != sampleCount) refuse("sample tables do not match")
    }

    private fun requireSelfContained(m: ByteArray, minf: List<Box>) {
        val dinf = minf.one("dinf") ?: return
        val dref = boxes(m, dinf.body.toInt(), dinf.end.toInt()).one("dref") ?: return
        if (dref.body + 8 > dref.end) refuse("\"dref\" too short")
        for (entry in boxes(m, dref.body.toInt() + 8, dref.end.toInt())) {
            val selfContained = entry.body + 4 <= entry.end && (u8(m, entry.body.toInt() + 3) and 1) == 1
            if (!selfContained) refuse("media stored outside the file")
            m.fill(0, entry.body.toInt() + 4, entry.end.toInt())
        }
    }

    private fun cleanSampleEntries(m: ByteArray, stsd: Box, video: Boolean) {
        if (stsd.body + 8 > stsd.end) refuse("\"stsd\" too short")
        for (entry in boxes(m, stsd.body.toInt() + 8, stsd.end.toInt())) {
            if (!video) continue
            val fields = entry.body.toInt() + 8
            if (fields + 70 > entry.end) continue
            m.fill(0, fields + 34, fields + 34 + 32) // encoder name
            for (child in boxes(m, fields + 70, entry.end.toInt())) {
                if (child.type == "uuid" || child.type == "udta" || child.type == "meta" || child.type in PADDING) blank(m, child)
            }
        }
    }

    // ---------------------------------------------------------------- the file

    private fun topLevel(raf: RandomAccessFile): List<Box> {
        val out = ArrayList<Box>()
        val length = raf.length()
        val header = ByteArray(16)
        var p = 0L
        while (p < length) {
            if (p + 8 > length) refuse("truncated box header")
            raf.seek(p)
            raf.readFully(header, 0, 8)
            var size = u32(header, 0)
            val type = fourcc(header, 4)
            var body = p + 8
            if (size == 1L) {
                if (p + 16 > length) refuse("truncated box header")
                raf.readFully(header, 8, 8)
                size = u64(header, 8)
                body = p + 16
            } else if (size == 0L) {
                size = length - p
            }
            if (size < body - p || p + size > length) refuse("box \"$type\" does not fit the file")
            out.add(Box(type, p, body, p + size))
            p += size
        }
        return out
    }

    private val ZEROS = ByteArray(64 * 1024)

    private fun zero(raf: RandomAccessFile, from: Long, to: Long) {
        var p = from
        raf.seek(p)
        while (p < to) {
            val n = minOf(ZEROS.size.toLong(), to - p).toInt()
            raf.write(ZEROS, 0, n)
            p += n
        }
    }

    /** Cleans [file] in place. Throws [AvoqImageRefusedException] when it cannot be cleaned with certainty. */
    fun clean(file: File): Clean = RandomAccessFile(file, "rw").use { raf ->
        val top = topLevel(raf)
        if (top.any { it.type == "moof" || it.type == "styp" || it.type == "sidx" }) refuse("fragmented file")
        val moovBoxes = top.filter { it.type == "moov" }
        val mdats = top.filter { it.type == "mdat" }
        if (moovBoxes.size != 1 || mdats.isEmpty()) refuse("not a complete MP4 / QuickTime file")
        val moovBox = moovBoxes[0]
        if (moovBox.end - moovBox.start > MAX_MOOV) refuse("index too large")
        val ftyp = top.one("ftyp")
        val quickTime = if (ftyp == null || ftyp.body + 4 > ftyp.end) {
            true
        } else {
            val brand = ByteArray(4)
            raf.seek(ftyp.body)
            raf.readFully(brand)
            String(brand, Charsets.ISO_8859_1) == "qt  "
        }

        // the whole "moov" box in memory; positions below are positions in this buffer, sample offsets are file offsets
        val m = ByteArray((moovBox.end - moovBox.start).toInt())
        raf.seek(moovBox.start)
        raf.readFully(m)
        val moovInBuffer = Box("moov", 0, moovBox.body - moovBox.start, m.size.toLong())

        val moov = keepOnly(m, moovInBuffer, MOOV_KEEP)
        zeroTimes(m, moov.one("mvhd") ?: refuse("\"mvhd\" missing"))

        val used = ArrayList<LongArray>()
        var hasVideo = false
        var hasAudio = false
        for (trak in moov.filter { it.type == "trak" }) {
            val children = boxes(m, trak.body.toInt(), trak.end.toInt())
            val mdiaBox = children.one("mdia")
            val mdia = if (mdiaBox != null) boxes(m, mdiaBox.body.toInt(), mdiaBox.end.toInt()) else emptyList()
            val hdlr = mdia.one("hdlr")
            val handler = if (hdlr != null && hdlr.body + 12 <= hdlr.end) fourcc(m, hdlr.body.toInt() + 8) else ""
            if (mdiaBox == null || (handler != "vide" && handler != "soun")) {
                // data, subtitle, timecode and metadata tracks: the track goes, its samples are zeroed below
                blank(m, trak)
                continue
            }
            val video = handler == "vide"
            if (video) hasVideo = true else hasAudio = true

            val keptTrak = keepOnly(m, trak, TRAK_KEEP)
            zeroTimes(m, keptTrak.one("tkhd") ?: refuse("\"tkhd\" missing"))
            val keptMdia = keepOnly(m, mdiaBox, MDIA_KEEP)
            val mdhd = keptMdia.one("mdhd")
            val minfBox = keptMdia.one("minf")
            if (mdhd == null || minfBox == null) refuse("track without media information")
            zeroTimes(m, mdhd)
            val keptHdlr = keptMdia.one("hdlr")!!
            if (keptHdlr.body + 24 <= keptHdlr.end) m.fill(0, keptHdlr.body.toInt() + 24, keptHdlr.end.toInt())

            val minf = keepOnly(m, minfBox, MINF_KEEP)
            val minfHdlr = minf.one("hdlr")
            if (minfHdlr != null && minfHdlr.body + 24 <= minfHdlr.end) m.fill(0, minfHdlr.body.toInt() + 24, minfHdlr.end.toInt())
            requireSelfContained(m, minf)
            val stbl = keepOnly(m, minf.one("stbl") ?: refuse("track without sample tables"), STBL_KEEP)
            cleanSampleEntries(m, stbl.one("stsd") ?: refuse("\"stsd\" missing"), video)
            sampleRanges(m, stbl, sound = !video, out = used)
        }
        if (!hasVideo && !hasAudio) refuse("no video or sound track")

        // media data: only the bytes of the kept samples stay
        used.sortBy { it[0] }
        val ranges = ArrayList<LongArray>()
        for (r in used) {
            val last = ranges.lastOrNull()
            if (last != null && r[0] <= last[1]) last[1] = maxOf(last[1], r[1]) else ranges.add(longArrayOf(r[0], r[1]))
        }
        for (r in ranges) {
            if (mdats.none { r[0] >= it.body && r[1] <= it.end }) refuse("samples outside the media data")
        }
        val kept = ranges.sumOf { it[1] - it[0] }
        val total = mdats.sumOf { it.end - it.body }
        if (kept * 2 < total) refuse("most of the media data belongs to no video or sound sample")

        // nothing was written so far: from here on the file is changed
        for (box in top) {
            if (box.type in TOP_LEVEL_KEEP) continue
            raf.seek(box.start + 4)
            raf.write("free".toByteArray(Charsets.ISO_8859_1))
            zero(raf, box.body, box.end)
        }
        raf.seek(moovBox.start)
        raf.write(m)
        for (mdat in mdats) {
            var p = mdat.body
            for (r in ranges) {
                if (r[1] <= mdat.body || r[0] >= mdat.end) continue
                if (r[0] > p) zero(raf, p, r[0])
                p = maxOf(p, r[1])
            }
            if (p < mdat.end) zero(raf, p, mdat.end)
        }
        raf.fd.sync()
        Clean(video = hasVideo, quickTime = quickTime)
    }
}
