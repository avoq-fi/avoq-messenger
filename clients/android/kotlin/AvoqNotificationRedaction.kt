/*
 * Avoq: notifications without content. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.libraries.push.impl.notifications

import io.element.android.libraries.matrix.api.user.MatrixUser
import io.element.android.libraries.push.impl.notifications.model.InviteNotifiableEvent
import io.element.android.libraries.push.impl.notifications.model.NotifiableEvent
import io.element.android.libraries.push.impl.notifications.model.NotifiableMessageEvent
import io.element.android.libraries.push.impl.notifications.model.SimpleNotifiableEvent

/**
 * "Hide notification content" (on by default): what reaches the notification shade and the heads-up banner says only
 * that something arrived. Sender, chat name, text, picture and avatars are replaced before a notification is built,
 * so nothing of them is handed to the system at all.
 */
object AvoqNotificationRedaction {
    const val TITLE = "AVOQ"
    const val MESSAGE = "New message"
    const val INVITE = "New invitation"
    const val OTHER = "New notification"
    const val ME = "Me"

    fun redact(event: NotifiableEvent): NotifiableEvent = when (event) {
        is NotifiableMessageEvent -> event.copy(
            senderDisambiguatedDisplayName = TITLE,
            body = MESSAGE,
            imageUriString = null,
            imageMimeType = null,
            roomName = TITLE,
            roomAvatarPath = null,
            senderAvatarPath = null,
        )
        is InviteNotifiableEvent -> event.copy(roomName = TITLE, title = TITLE, description = INVITE)
        is SimpleNotifiableEvent -> event.copy(title = TITLE, description = OTHER)
        else -> event
    }

    fun redactAll(events: List<NotifiableEvent>, hidden: Boolean): List<NotifiableEvent> = if (hidden) events.map(::redact) else events

    /** The account the notification belongs to: its name and avatar appear next to quick replies. */
    fun redact(user: MatrixUser, hidden: Boolean): MatrixUser = if (hidden) user.copy(displayName = ME, avatarUrl = null, avatarThumbnail = null) else user
}
