/*
 * Avoq: app packages received in a chat are never installed from the app. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.libraries.mediaviewer.impl.local

/**
 * A messenger is the easiest way to hand someone a malicious app. A file that is an Android app package, by its
 * declared type or by its name, is never opened from the app (so it never reaches the system installer from a chat) and
 * the app does not ask for the permission to install packages. Saving the file and sharing it stay possible.
 */
object AvoqApk {
    private const val MIME = "application/vnd.android.package-archive"
    private val EXTENSIONS = setOf("apk", "apks", "apkm", "xapk", "aab")

    class NotOpened : IllegalStateException("App packages are not opened from a chat")

    fun isPackage(mimeType: String?, filename: String?): Boolean {
        if (mimeType?.trim()?.substringBefore(';')?.trim().equals(MIME, ignoreCase = true)) return true
        // trailing dots and spaces are ignored by file managers and installers: "app.apk." is still a package
        val name = filename.orEmpty().trim().trimEnd('.', ' ').lowercase()
        return name.substringAfterLast('.', "") in EXTENSIONS
    }
}
