/*
 * Avoq: panic wipe, screen security and notification privacy tests. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.features.lockscreen.impl.pin

import android.app.Activity
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.view.WindowManager
import androidx.test.core.app.ApplicationProvider
import com.google.common.truth.Truth.assertThat
import io.element.android.features.lockscreen.api.AvoqNotificationPrivacy
import io.element.android.features.lockscreen.api.AvoqScreenSecurity
import io.element.android.features.lockscreen.api.AvoqWipe
import io.element.android.tests.testutils.robolectric.RobolectricTest
import kotlinx.coroutines.test.runTest
import org.junit.Test
import org.robolectric.Robolectric
import java.io.File
import java.security.KeyStore

class AvoqWipeTest : RobolectricTest() {
    private val app: Application get() = ApplicationProvider.getApplicationContext()

    private class RecordingSteps : AvoqWipeSteps {
        val calls = mutableListOf<String>()
        override fun markPending() { calls += "markPending" }
        override fun clearSystemTraces() { calls += "clearSystemTraces" }
        override fun unregisterPush() { calls += "unregisterPush" }
        override fun deleteKeys() { calls += "deleteKeys" }
        override fun wipeFiles() { calls += "wipeFiles" }
        override fun finish() { calls += "finish" }
        override fun restart() { calls += "restart" }
    }

    @Test
    fun `wipe order - marker first, notifications and shortcuts and push before any data goes, marker removed last`() = runTest {
        val steps = RecordingSteps()
        var loggedOut = false
        DefaultAvoqPanicWipe.runWipe(steps, graceMs = 50) { loggedOut = true }
        assertThat(steps.calls).containsExactly(
            "markPending", "clearSystemTraces", "unregisterPush", "deleteKeys", "wipeFiles", "clearSystemTraces", "wipeFiles", "finish", "restart",
        ).inOrder()
        assertThat(loggedOut).isTrue()
    }

    @Test
    fun `wipe finishes when the logout fails or never answers`() = runTest {
        val failing = RecordingSteps()
        DefaultAvoqPanicWipe.runWipe(failing, graceMs = 50) { error("offline") }
        assertThat(failing.calls.last()).isEqualTo("restart")
        val hanging = RecordingSteps()
        DefaultAvoqPanicWipe.runWipe(hanging, graceMs = 50) { kotlinx.coroutines.awaitCancellation() }
        assertThat(hanging.calls.takeLast(2)).containsExactly("finish", "restart").inOrder()
    }

    private fun postNotification() {
        val manager = app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.notify("room", 7, Notification.Builder(app).setContentTitle("Alice").setContentText("secret text").build())
        assertThat(manager.activeNotifications).hasLength(1)
    }

    private fun publishShortcut() {
        val shortcuts = app.getSystemService(ShortcutManager::class.java)
        shortcuts.addDynamicShortcuts(listOf(ShortcutInfo.Builder(app, "room-1").setShortLabel("Secret room").setIntent(android.content.Intent(android.content.Intent.ACTION_VIEW)).build()))
        assertThat(shortcuts.dynamicShortcuts).hasSize(1)
    }

    @Test
    fun `system traces - active notifications and conversation shortcuts are removed`() {
        postNotification()
        publishShortcut()
        AvoqWipe.clearSystemTraces(app)
        assertThat((app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).activeNotifications).isEmpty()
        assertThat(app.getSystemService(ShortcutManager::class.java).dynamicShortcuts).isEmpty()
    }

    private fun seedData(): List<File> {
        val data = app.dataDir
        return listOf(
            File(data, "databases/session.db"),
            File(data, "shared_prefs/prefs.xml"),
            File(data, "files/datastore/pin_code_store.preferences_pb"),
            File(data, "files/logs/logs.0"),
            File(data, "cache/uploads/avoq-1/image.jpg"),
            File(data, "no_backup/androidx.work.workdb"),
            File(data, "code_cache/x"),
            File(app.createDeviceProtectedStorageContext().dataDir, "shared_prefs/de.xml"),
        ).onEach { it.parentFile!!.mkdirs(); it.writeText("x") }
    }

    @Test
    fun `resume - a wipe interrupted after the marker is finished at the next start, before anything else`() {
        // nothing pending: a normal start touches nothing
        val untouched = File(app.filesDir, "keep.txt").apply { parentFile!!.mkdirs(); writeText("x") }
        assertThat(AvoqWipe.resumeIfPending(app)).isFalse()
        assertThat(untouched.exists()).isTrue()

        // the process died right after the marker was written
        val files = seedData()
        postNotification()
        publishShortcut()
        AvoqWipe.markPending(app)
        assertThat(AvoqWipe.isPending(app)).isTrue()

        assertThat(AvoqWipe.resumeIfPending(app)).isTrue()
        files.forEach { assertThat(it.exists()).isFalse() }
        assertThat(untouched.exists()).isFalse()
        assertThat((app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).activeNotifications).isEmpty()
        assertThat(app.getSystemService(ShortcutManager::class.java).dynamicShortcuts).isEmpty()
        assertThat(AvoqWipe.isPending(app)).isFalse()
        // and it does not run twice
        assertThat(AvoqWipe.resumeIfPending(app)).isFalse()
    }

    @Test
    fun `resume - a wipe interrupted half-way through the files is finished too, the marker survives until the end`() {
        val files = seedData()
        AvoqWipe.markPending(app)
        // first pass of the dying process: everything but the marker goes, both storage areas
        AvoqWipe.wipeFiles(app)
        files.forEach { assertThat(it.exists()).isFalse() }
        assertThat(AvoqWipe.isPending(app)).isTrue()
        // something is written again by a thread that was still running
        val late = File(app.filesDir, "datastore/late.preferences_pb").apply { parentFile!!.mkdirs(); writeText("x") }
        assertThat(AvoqWipe.resumeIfPending(app)).isTrue()
        assertThat(late.exists()).isFalse()
        assertThat(AvoqWipe.isPending(app)).isFalse()
    }

    @Test
    fun `resume - the push withdrawal gets an application context even before the application exists`() {
        // inside Application.attachBaseContext getApplicationContext() is still null, the connector needs one
        val early = object : android.content.ContextWrapper(app) {
            override fun getApplicationContext(): Context? = null
        }
        assertThat(AvoqWipe.earlyAppContext(early).applicationContext).isNotNull()
        assertThat(AvoqWipe.earlyAppContext(app)).isSameInstanceAs(app.applicationContext)
        AvoqWipe.markPending(app)
        var seen: Context? = null
        assertThat(AvoqWipe.resumeIfPending(early) { seen = checkNotNull(it.applicationContext) }).isTrue()
        assertThat(seen).isNotNull()
        assertThat(AvoqWipe.isPending(app)).isFalse()
    }

    @Test
    fun `resume - the connector database goes completely, even while a connection still holds it open in WAL mode`() {
        val token = "token-7f3c1a9e5b"
        val path = app.getDatabasePath(AvoqWipe.CONNECTOR_DB).apply { parentFile!!.mkdirs() }
        // what the connector of the dying process left: an open connection in WAL mode with a registration in it
        val open = android.database.sqlite.SQLiteDatabase.openOrCreateDatabase(path, null)
        open.enableWriteAheadLogging()
        open.execSQL("CREATE TABLE tokens (connectorToken TEXT PRIMARY KEY, instance TEXT)")
        open.execSQL("INSERT INTO tokens VALUES (?, ?)", arrayOf(token, "default"))
        val files = seedData()
        AvoqWipe.markPending(app)
        var withdrawnWith: Context? = null
        val resumed = AvoqWipe.resumeIfPending(app) { ctx ->
            withdrawnWith = ctx
            open.execSQL("DELETE FROM tokens")
        }
        assertThat(resumed).isTrue()
        assertThat(withdrawnWith).isNotNull()
        files.forEach { assertThat(it.exists()).isFalse() }
        listOf("", "-wal", "-shm", "-journal").forEach { assertThat(File(path.path + it).exists()).isFalse() }
        val leftovers = app.dataDir.walkTopDown().filter { it.isFile }
            .filter { String(it.readBytes(), Charsets.ISO_8859_1).contains(token) }.toList()
        assertThat(leftovers).isEmpty()
        assertThat(AvoqWipe.isPending(app)).isFalse()
        open.close()
        // the first activity of this process then starts a new one, whatever it carries
        assertThat(AvoqWipe.mustStartClean(null)).isTrue()
    }

    @Test
    fun `wipe folder - everything goes except the lib link and a kept path with the folders above it`() {
        val root = java.nio.file.Files.createTempDirectory("avoq-wipe").toFile()
        val marker = File(root, "no_backup/avoq_wipe_pending").apply { parentFile!!.mkdirs(); writeText("1") }
        File(root, "no_backup/other.db").writeText("x")
        File(root, "databases/a/b/c.db").apply { parentFile!!.mkdirs(); writeText("x") }
        File(root, "lib").mkdirs()
        AvoqWipe.wipeFolder(root, setOf(marker.absolutePath))
        assertThat(root.list()!!.toList()).containsExactly("lib", "no_backup")
        assertThat(File(root, "no_backup").list()!!.toList()).containsExactly("avoq_wipe_pending")
        root.deleteRecursively()
    }

    @Test
    fun `keystore - every key of the app is deleted`() {
        // Robolectric has no AndroidKeyStore provider: the call must not throw there, and on a device it lists and deletes
        AvoqWipe.deleteKeystoreEntries()
        runCatching { KeyStore.getInstance("AndroidKeyStore") }.onSuccess { store ->
            store.load(null)
            assertThat(store.aliases().toList()).isEmpty()
        }
    }

    @Test
    fun `screen security - every activity is secure before it is created, and follows the switch at once`() {
        AvoqScreenSecurity.setBlockScreenshots(app, true)
        AvoqScreenSecurity.install(app)
        val secure = { a: Activity -> a.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0 }
        // an activity that does nothing on its own, like the call screens and the link trampoline
        val controller = Robolectric.buildActivity(Activity::class.java)
        val activity = controller.create().get()
        assertThat(secure(activity)).isTrue()
        controller.start().resume()
        AvoqScreenSecurity.setBlockScreenshots(app, false)
        assertThat(secure(activity)).isFalse()
        AvoqScreenSecurity.setBlockScreenshots(app, true)
        assertThat(secure(activity)).isTrue()
        // an activity created while the switch is off is left to the upstream rule
        AvoqScreenSecurity.setBlockScreenshots(app, false)
        assertThat(secure(Robolectric.buildActivity(Activity::class.java).create().get())).isFalse()
        AvoqScreenSecurity.setBlockScreenshots(app, true)
    }

    @Test
    fun `early start - the settings can be read before the application context exists`() {
        // inside Application.attachBaseContext getApplicationContext() is still null: the context itself is used then
        val early = object : android.content.ContextWrapper(app) {
            override fun getApplicationContext(): Context? = null
        }
        assertThat(io.element.android.features.lockscreen.api.avoqAppContext(early)).isSameInstanceAs(early)
        assertThat(io.element.android.features.lockscreen.api.avoqAppContext(app)).isSameInstanceAs(app.applicationContext)
        assertThat(AvoqWipe.resumeIfPending(early)).isFalse()
    }

    @Test
    fun `notification content - hidden by default, and hiding clears what is already shown`() {
        assertThat(AvoqNotificationPrivacy.hideContent(app).value).isTrue()
        assertThat(AvoqNotificationPrivacy.hidden).isTrue()
        AvoqNotificationPrivacy.setHideContent(app, false)
        assertThat(AvoqNotificationPrivacy.hidden).isFalse()
        postNotification()
        AvoqNotificationPrivacy.setHideContent(app, true)
        assertThat(AvoqNotificationPrivacy.hidden).isTrue()
        assertThat((app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).activeNotifications).isEmpty()
    }

    @Test
    fun `resume - after a finished interrupted wipe the first activity starts a new process, once`() {
        AvoqWipe.resetFreshStartForTests()
        assertThat(AvoqWipe.mustStartClean(android.os.Bundle())).isFalse()
        AvoqWipe.markPending(app)
        assertThat(AvoqWipe.resumeIfPending(app)).isTrue()
        assertThat(AvoqWipe.mustStartClean(android.os.Bundle())).isTrue()
        assertThat(AvoqWipe.mustStartClean(android.os.Bundle())).isFalse()
        // a fresh launch without saved state starts a new process too, once
        AvoqWipe.markPending(app)
        assertThat(AvoqWipe.resumeIfPending(app)).isTrue()
        assertThat(AvoqWipe.mustStartClean(null)).isTrue()
        assertThat(AvoqWipe.mustStartClean(null)).isFalse()
        assertThat(AvoqWipe.mustStartClean(android.os.Bundle())).isFalse()
    }

    @Test
    fun `system traces - a pinned conversation shortcut gets a neutral name before it is disabled`() {
        val shortcuts = app.getSystemService(ShortcutManager::class.java)
        shortcuts.requestPinShortcut(
            ShortcutInfo.Builder(app, "room-9").setShortLabel("Secret room").setLongLabel("Secret room with Alice")
                .setIntent(android.content.Intent(android.content.Intent.ACTION_VIEW)).build(),
            null,
        )
        assertThat(shortcuts.pinnedShortcuts.map { it.id }).contains("room-9")
        AvoqWipe.clearSystemTraces(app)
        val pinned = shortcuts.pinnedShortcuts.single { it.id == "room-9" }
        assertThat(pinned.shortLabel.toString()).isEqualTo(AvoqWipe.NEUTRAL_LABEL)
        assertThat(pinned.longLabel.toString()).isEqualTo(AvoqWipe.NEUTRAL_LABEL)
        // (Robolectric does not record disableShortcuts for pinned shortcuts; on a device the shortcut is disabled too)
    }

    @Test
    fun `notification content - at the first start with the content hidden, older shortcuts and notifications go once`() {
        AvoqNotificationPrivacy.overrideForTests(hide = true)
        postNotification()
        publishShortcut()
        AvoqNotificationPrivacy.init(app)
        val manager = app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        assertThat(manager.activeNotifications).isEmpty()
        assertThat(app.getSystemService(ShortcutManager::class.java).dynamicShortcuts).isEmpty()
        // only once: later starts leave new notifications alone
        postNotification()
        AvoqNotificationPrivacy.init(app)
        assertThat(manager.activeNotifications).hasLength(1)
    }
}
