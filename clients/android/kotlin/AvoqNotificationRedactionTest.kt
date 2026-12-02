/*
 * Avoq: notifications without content. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.libraries.push.impl.notifications

import com.google.common.truth.Truth.assertThat
import io.element.android.libraries.matrix.api.user.MatrixUser
import io.element.android.libraries.matrix.test.A_USER_ID
import io.element.android.libraries.push.impl.notifications.fixtures.aNotifiableMessageEvent
import io.element.android.libraries.push.impl.notifications.fixtures.aSimpleNotifiableEvent
import io.element.android.libraries.push.impl.notifications.fixtures.anInviteNotifiableEvent
import io.element.android.libraries.push.impl.notifications.model.InviteNotifiableEvent
import io.element.android.libraries.push.impl.notifications.model.NotifiableMessageEvent
import io.element.android.libraries.push.impl.notifications.model.SimpleNotifiableEvent
import org.junit.Test

class AvoqNotificationRedactionTest {
    private val secrets = listOf("Alice Secret", "Secret room", "the secret text", "content://secret", "/secret/avatar")

    private fun message() = aNotifiableMessageEvent(
        body = "the secret text",
        senderDisambiguatedDisplayName = "Alice Secret",
        roomName = "Secret room",
    ).copy(imageUriString = "content://secret/image", imageMimeType = "image/jpeg", roomAvatarPath = "/secret/avatar/room", senderAvatarPath = "/secret/avatar/alice")

    @Test
    fun `a message notification keeps no sender, chat name, text, picture or avatar`() {
        val redacted = AvoqNotificationRedaction.redact(message()) as NotifiableMessageEvent
        assertThat(redacted.senderDisambiguatedDisplayName).isEqualTo("AVOQ")
        assertThat(redacted.roomName).isEqualTo("AVOQ")
        assertThat(redacted.body).isEqualTo("New message")
        assertThat(redacted.description).isEqualTo("New message")
        assertThat(redacted.imageUri).isNull()
        assertThat(redacted.imageMimeType).isNull()
        assertThat(redacted.roomAvatarPath).isNull()
        assertThat(redacted.senderAvatarPath).isNull()
        secrets.forEach { assertThat(redacted.toString()).doesNotContain(it) }
        // what the app needs to open the right chat stays
        assertThat(redacted.roomId).isEqualTo(message().roomId)
        assertThat(redacted.eventId).isEqualTo(message().eventId)
    }

    @Test
    fun `invitations and other notifications keep no names either`() {
        val invite = AvoqNotificationRedaction.redact(anInviteNotifiableEvent().copy(roomName = "Secret room", title = "Alice Secret", description = "Alice Secret invited you")) as InviteNotifiableEvent
        assertThat(invite.roomName).isEqualTo("AVOQ")
        assertThat(invite.title).isEqualTo("AVOQ")
        assertThat(invite.description).isEqualTo("New invitation")
        val simple = AvoqNotificationRedaction.redact(aSimpleNotifiableEvent().copy(title = "Secret room", description = "the secret text")) as SimpleNotifiableEvent
        assertThat(simple.title).isEqualTo("AVOQ")
        assertThat(simple.description).isEqualTo("New notification")
        secrets.forEach {
            assertThat(invite.toString()).doesNotContain(it)
            assertThat(simple.toString()).doesNotContain(it)
        }
    }

    @Test
    fun `only while the setting is on`() {
        val events = listOf(message(), anInviteNotifiableEvent(), aSimpleNotifiableEvent())
        assertThat(AvoqNotificationRedaction.redactAll(events, hidden = false)).isEqualTo(events)
        val hidden = AvoqNotificationRedaction.redactAll(events, hidden = true)
        assertThat(hidden).hasSize(3)
        assertThat(hidden.toString()).doesNotContain("the secret text")
        val me = MatrixUser(A_USER_ID, displayName = "+696 1234 5678", avatarUrl = "mxc://secret/me")
        assertThat(AvoqNotificationRedaction.redact(me, hidden = false)).isEqualTo(me)
        val hiddenMe = AvoqNotificationRedaction.redact(me, hidden = true)
        assertThat(hiddenMe.displayName).isEqualTo("Me")
        assertThat(hiddenMe.avatarUrl).isNull()
        assertThat(hiddenMe.userId).isEqualTo(A_USER_ID)
    }
}
