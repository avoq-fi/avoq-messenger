/*
 * Avoq: app packages received in a chat are never installed from the app. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.libraries.mediaviewer.impl.local

import com.google.common.truth.Truth.assertWithMessage
import org.junit.Test

class AvoqApkTest {
    @Test
    fun `an app package is recognised by its type or by its name`() {
        listOf(
            "application/vnd.android.package-archive" to "file.bin",
            "APPLICATION/VND.ANDROID.PACKAGE-ARCHIVE" to "file",
            " application/vnd.android.package-archive ; charset=binary" to null,
            "application/octet-stream" to "update.apk",
            "application/zip" to "Update.APK",
            null to "game.xapk",
            "application/octet-stream" to "bundle.apks",
            "application/octet-stream" to "bundle.apkm",
            "application/octet-stream" to "app.aab",
            "image/jpeg" to "photo.jpg.apk",
            "text/plain" to "notes.apk. ",
            "text/plain" to "  notes.apk  ",
        ).forEach { (type, name) -> assertWithMessage("$type $name").that(AvoqApk.isPackage(type, name)).isTrue() }
    }

    @Test
    fun `other files are not`() {
        listOf(
            "application/pdf" to "paper.pdf",
            "application/zip" to "archive.zip",
            "image/jpeg" to "apk.jpg",
            "text/plain" to "apk",
            "text/plain" to "my.apk.txt",
            "application/octet-stream" to "file",
            null to null,
            "" to "",
        ).forEach { (type, name) -> assertWithMessage("$type $name").that(AvoqApk.isPackage(type, name)).isFalse() }
    }
}
