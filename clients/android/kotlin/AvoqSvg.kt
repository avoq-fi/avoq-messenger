/*
 * Avoq: SVG is refused. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.libraries.mediaupload.impl

/**
 * SVG is text: it can carry the author, file paths of the machine it was made on, comments and whole embedded photos
 * with their own metadata, and nothing can re-encode it into pixels here. It is refused, like on the web: by name,
 * by declared type, or by an `<svg` start within the first [HEAD_BYTES] bytes (XML declarations, comments and doctypes
 * can push it far from the start).
 */
object AvoqSvg {
    const val HEAD_BYTES = 1024

    private val SVG_NAME = Regex("\\.svgz?$", RegexOption.IGNORE_CASE)

    fun looksLikeSvg(name: String, mimeType: String?, head: ByteArray): Boolean {
        if (mimeType.equals("image/svg+xml", ignoreCase = true) || SVG_NAME.containsMatchIn(name)) return true
        // a UTF-8 byte order mark reads as these three characters in ISO-8859-1
        val text = String(head, Charsets.ISO_8859_1).removePrefix("ï»¿").lowercase()
        return text.contains("<svg")
    }
}
