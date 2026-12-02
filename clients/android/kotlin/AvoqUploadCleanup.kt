/*
 * Avoq: no copy of an uploaded avatar or icon stays in the cache. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.libraries.mediaupload.api

import java.io.File

private fun File.deleteWithAvoqFolder() {
    delete()
    parentFile?.takeIf { it.name.startsWith("avoq-") }?.delete()
}

/**
 * Reads the prepared file for an upload that is done from memory (avatars, room and space icons) and removes the file,
 * its thumbnail and the folder made for it. Message attachments are removed by MediaSender.cleanUp() instead.
 */
fun MediaUploadInfo.avoqReadBytesAndDelete(): ByteArray = try {
    file.readBytes()
} finally {
    file.deleteWithAvoqFolder()
    when (this) {
        is MediaUploadInfo.Image -> thumbnailFile?.deleteWithAvoqFolder()
        is MediaUploadInfo.Video -> thumbnailFile?.deleteWithAvoqFolder()
        else -> Unit
    }
}
