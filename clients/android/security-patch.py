"""Avoq security hardening for Element X Android (phase 2). Idempotent; run by apply-avoq.sh with the vendor path as argv[1]
and the push gateway base URL as argv[2].

1. Screen: FLAG_SECURE by default (no screenshots, no screen recording, blank in the recent-apps view), with a
   "Block screenshots" switch in Settings; message notifications are VISIBILITY_PRIVATE (the lock screen shows the
   redacted version wherever the device hides sensitive content).
2. Keyboard: IME_FLAG_NO_PERSONALIZED_LEARNING (incognito keyboard) on every classic EditText of the app, which covers
   both message composers (MarkdownEditText and the rich text EditorEditText).
3. Photos: every file that is an image by its bytes is decoded and encoded again before upload (messages, "send as
   file", avatars, room icons): no EXIF/XMP/IPTC, orientation applied to the pixels, named image.jpg / image.png /
   image.gif. A GIF keeps its frames and loses comment and application blocks. An image that cannot be decoded
   (for example HEIC on Android 8 and older) is refused instead of being sent as it is.
4. Push: the UnifiedPush gateway fallback is our own push server, never matrix.gateway.unifiedpush.org.
"""
import pathlib
import re
import sys

src = pathlib.Path(sys.argv[1])
push_base = sys.argv[2].rstrip("/")
assert push_base.startswith("https://"), "push gateway must be https"
push_gateway = push_base + "/_matrix/push/v1/notify"


def edit(rel, pairs):
    p = src / rel
    s = p.read_text()
    for marker, old, new in pairs:
        if marker in s:
            continue
        assert old in s, f"{rel}: anchor not found: {old[:80]!r}"
        s = s.replace(old, new, 1)
    p.write_text(s)


# ---------------------------------------------------------------- 1. screen security + 2. incognito keyboard
LOCK_API = "features/lockscreen/api/src/main/kotlin/io/element/android/features/lockscreen/api"
(src / LOCK_API / "AvoqScreenSecurity.kt").write_text('''/*
 * Avoq: screen and keyboard privacy. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.features.lockscreen.api

import android.app.Activity
import android.app.Application
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * "Block screenshots": on by default. While on, every AVOQ window carries FLAG_SECURE (no screenshots, no screen
 * recording or casting of the content, blank preview in the recent-apps view) and, from Android 13, the recent-apps
 * snapshot is disabled as well.
 */
/**
 * The application context, or the context itself while there is none yet: inside Application.attachBaseContext
 * getApplicationContext() still returns null.
 */
fun avoqAppContext(context: Context): Context = context.applicationContext ?: context

object AvoqScreenSecurity {
    private const val PREFS = "avoq_security"
    private const val KEY_BLOCK = "block_screenshots"
    private var state: MutableStateFlow<Boolean>? = null

    private fun flowFor(context: Context): MutableStateFlow<Boolean> = synchronized(this) {
        state ?: MutableStateFlow(
            avoqAppContext(context).getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_BLOCK, true)
        ).also { state = it }
    }

    fun blockScreenshots(context: Context): StateFlow<Boolean> = flowFor(context)

    fun setBlockScreenshots(context: Context, block: Boolean) {
        avoqAppContext(context).getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_BLOCK, block).apply()
        flowFor(context).value = block
        // every open window follows at once; switched off, the main window then gets the upstream PIN rule back
        synchronized(activities) { activities.toList() }.forEach { applyTo(it, block) }
    }

    private val activities: MutableSet<Activity> = java.util.Collections.newSetFromMap(java.util.WeakHashMap<Activity, Boolean>())

    /**
     * Secures every activity of the app before it can draw anything: called once from the Application, ahead of the
     * first activity. The switch is read synchronously (no flow, no DataStore), so the first frame of a cold start, the
     * call screens, the incoming call shown over the lock screen and the link trampoline are covered like the main window.
     */
    fun install(application: Application) {
        AvoqNotificationPrivacy.init(application)
        application.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityPreCreated(activity: Activity, savedInstanceState: Bundle?) = secure(activity)

            // below Android 10 there is no pre-created callback; this one still runs before the content is set
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = secure(activity)
            override fun onActivityStarted(activity: Activity) = Unit
            override fun onActivityResumed(activity: Activity) = Unit
            override fun onActivityPaused(activity: Activity) = Unit
            override fun onActivityStopped(activity: Activity) = Unit
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
            override fun onActivityDestroyed(activity: Activity) {
                synchronized(activities) { activities.remove(activity) }
            }
        })
    }

    private fun secure(activity: Activity) {
        synchronized(activities) { activities.add(activity) }
        if (flowFor(activity).value) applyTo(activity, true)
    }

    /** [secure]: whether this window must be hidden from screenshots and the recent-apps view. */
    fun applyTo(activity: Activity, secure: Boolean) {
        if (secure) {
            activity.window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
        } else {
            activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            activity.setRecentsScreenshotEnabled(!secure)
        }
    }

    /** For windows without a PIN dependency (PIN pad, incoming call): secure whenever the switch is on. */
    fun applyDefault(activity: Activity) = applyTo(activity, flowFor(activity).value)
}

/**
 * "Hide notification content": on by default. While on, a notification says only that something arrived: no sender,
 * no chat name, no text, no picture, and no conversation shortcut is published to the launcher. This covers the
 * notification shade and the heads-up banner on an unlocked phone, which FLAG_SECURE and VISIBILITY_PRIVATE cannot.
 */
object AvoqNotificationPrivacy {
    private const val PREFS = "avoq_security"
    private const val KEY_HIDE = "hide_notification_content"
    @Volatile private var state: MutableStateFlow<Boolean>? = null

    private fun flowFor(context: Context): MutableStateFlow<Boolean> = synchronized(this) {
        state ?: MutableStateFlow(
            avoqAppContext(context).getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_HIDE, true)
        ).also { state = it }
    }

    private const val KEY_TRACES_CLEARED = "system_traces_cleared_v1"

    fun init(context: Context) {
        val hide = flowFor(context).value
        // once per install (also after an update from a version that published conversation shortcuts with names
        // and avatars): while the content is hidden, what an older version left in the launcher and the shade goes
        val prefs = avoqAppContext(context).getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (hide && !prefs.getBoolean(KEY_TRACES_CLEARED, false)) {
            AvoqWipe.clearSystemTraces(avoqAppContext(context))
            prefs.edit().putBoolean(KEY_TRACES_CLEARED, true).apply()
        }
    }

    fun hideContent(context: Context): StateFlow<Boolean> = flowFor(context)

    /** For code without a Context (the notification renderer). Hidden until the setting has been read. */
    val hidden: Boolean get() = state?.value ?: true

    /** Tests only: sets the state without touching the stored setting. */
    fun overrideForTests(hide: Boolean) = synchronized(this) {
        state?.also { it.value = hide } ?: MutableStateFlow(hide).also { state = it }
    }

    fun setHideContent(context: Context, hide: Boolean) {
        val app = avoqAppContext(context)
        app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_HIDE, hide).apply()
        flowFor(app).value = hide
        // what is on screen was drawn with names and text: it goes, together with the conversation shortcuts
        if (hide) AvoqWipe.clearSystemTraces(app)
    }
}

/**
 * Panic wipe, the part that needs nothing but a Context, so it can also run first thing in a new process.
 *
 * A marker file is written before anything is erased and removed when everything is gone. A process that is killed in
 * between (by the system, by a swipe, by a crash) finishes the wipe at its next start, before any other code of the
 * app runs: [resumeIfPending] is called from Application.attachBaseContext.
 */
object AvoqWipe {
    private const val MARKER = "avoq_wipe_pending"
    const val NEUTRAL_LABEL = "AVOQ"

    // set when an interrupted wipe was finished in this process: the first activity must not restore old state
    @Volatile private var freshStart = false

    /** Credential-protected and device-protected private folders of the app. */
    private fun dataDirs(context: Context): List<java.io.File> = listOfNotNull(
        context.dataDir,
        runCatching { context.createDeviceProtectedStorageContext().dataDir }.getOrNull(),
    ).distinctBy { it.absolutePath }

    private fun markers(context: Context): List<java.io.File> = dataDirs(context).map { java.io.File(java.io.File(it, "no_backup"), MARKER) }

    /**
     * True from the moment a wipe starts (or an interrupted one is finished) until this process ends. The marker is
     * removed just before the process is replaced; this flag stays, so nothing that is still running (an update check
     * in flight, for example) writes app state again after the files are gone.
     */
    @Volatile var started: Boolean = false
        private set

    /** Tests only. */
    fun resetStartedForTests() {
        started = false
    }

    fun markPending(context: Context) {
        started = true
        markers(context).forEach { marker ->
            runCatching {
                marker.parentFile?.mkdirs()
                java.io.FileOutputStream(marker).use { out ->
                    out.write(1)
                    out.fd.sync()
                }
            }
        }
    }

    fun isPending(context: Context): Boolean = markers(context).any { it.exists() }

    /** What the system keeps for the app outside its files: notifications on screen and launcher shortcuts. */
    fun clearSystemTraces(context: Context) {
        runCatching { (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancelAll() }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N_MR1) {
            runCatching {
                val shortcuts = context.getSystemService(ShortcutManager::class.java) ?: return@runCatching
                val pinned = shortcuts.pinnedShortcuts.map { it.id }
                val dynamic = shortcuts.dynamicShortcuts.map { it.id }
                shortcuts.removeAllDynamicShortcuts()
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && dynamic.isNotEmpty()) shortcuts.removeLongLivedShortcuts(dynamic)
                // a pinned shortcut cannot be removed by the app: it first gets a neutral name and the app icon (the
                // launcher keeps showing the label and icon a pinned shortcut had), then it is disabled
                if (pinned.isNotEmpty()) {
                    runCatching {
                        val icon = context.applicationInfo.icon.takeIf { it != 0 }?.let { android.graphics.drawable.Icon.createWithResource(context, it) }
                        shortcuts.updateShortcuts(
                            pinned.map { id ->
                                ShortcutInfo.Builder(context, id).setShortLabel(NEUTRAL_LABEL).setLongLabel(NEUTRAL_LABEL)
                                    .apply { if (icon != null) setIcon(icon) }
                                    .build()
                            }
                        )
                    }
                    shortcuts.disableShortcuts(pinned, "")
                }
            }
        }
    }

    /** Every key of this app in the Android Keystore (PIN, session and database keys). */
    fun deleteKeystoreEntries() {
        runCatching {
            val keyStore = java.security.KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            keyStore.aliases().toList().forEach { alias -> runCatching { keyStore.deleteEntry(alias) } }
        }
    }

    /**
     * Everything in the private folders (both storage areas) and in the external folders of the app, except the
     * read-only lib link and the marker itself.
     */
    fun wipeFiles(context: Context) {
        val keep = markers(context).map { it.absolutePath }.toSet()
        dataDirs(context).forEach { wipeFolder(it, keep) }
        (context.externalCacheDirs.toList() + context.getExternalFilesDirs(null).toList() + context.externalMediaDirs.toList() + context.obbDirs.toList())
            .filterNotNull()
            .forEach { wipeFolder(it, keep) }
    }

    /** Deletes the content of [folder]; a path in [keep] and the folders above it stay. The top-level "lib" stays. */
    fun wipeFolder(folder: java.io.File, keep: Set<String> = emptySet()) {
        folder.listFiles()?.forEach { child ->
            if (child.name != "lib") delete(child, keep)
        }
    }

    private fun delete(file: java.io.File, keep: Set<String>) {
        val path = file.absolutePath
        if (path in keep) return
        val isLink = runCatching { java.nio.file.Files.isSymbolicLink(file.toPath()) }.getOrDefault(false)
        if (file.isDirectory && !isLink) {
            file.listFiles()?.forEach { delete(it, keep) }
            if (keep.none { it.startsWith(path + java.io.File.separator) }) file.delete()
        } else {
            file.delete()
        }
    }

    fun finish(context: Context) {
        markers(context).forEach { it.delete() }
    }

    /** The database of the UnifiedPush connector. */
    const val CONNECTOR_DB = "unifiedpush-connector"

    /**
     * A context whose application context is never null. Inside Application.attachBaseContext getApplicationContext()
     * still returns null, and the UnifiedPush connector needs it: until then this context stands in for it.
     */
    fun earlyAppContext(context: Context): Context =
        context.applicationContext ?: object : android.content.ContextWrapper(context) {
            override fun getApplicationContext(): Context = this
        }

    /**
     * Completes an interrupted wipe. Returns true when there was one.
     *
     * The push registration is withdrawn at the distributor first, while the connector still knows it; then everything
     * goes, the connector database included. The connector of this process may still hold that database open, so the
     * first activity of this process starts a new process (see [mustStartClean]).
     */
    fun resumeIfPending(
        context: Context,
        withdrawPush: (Context) -> Unit = { org.unifiedpush.android.connector.UnifiedPush.removeDistributor(it) },
    ): Boolean {
        if (!isPending(context)) return false
        started = true
        clearSystemTraces(context)
        runCatching { withdrawPush(earlyAppContext(context)) }
        deleteKeystoreEntries()
        wipeFiles(context)
        finish(context)
        freshStart = true
        return true
    }

    /**
     * After a finished interrupted wipe the process still carries what ran before the wipe: objects that hold deleted
     * files open (the push connector database), and screens of the erased account the system may restore. True once,
     * for the first activity of that process, saved state or not: the caller then starts a new process on a clean task.
     */
    fun mustStartClean(@Suppress("UNUSED_PARAMETER") savedInstanceState: Bundle?): Boolean = synchronized(this) {
        if (!freshStart) return false
        freshStart = false
        true
    }

    /** Tests only. */
    fun resetFreshStartForTests() = synchronized(this) { freshStart = false }

    /** Installed from the Application right after [resumeIfPending]: the first activity is replaced by a new process. */
    fun installFreshStartGuard(application: Application) {
        application.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityPreCreated(activity: Activity, savedInstanceState: Bundle?) = guard(activity, savedInstanceState)

            // below Android 10 there is no pre-created callback
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) guard(activity, savedInstanceState)
            }
            override fun onActivityStarted(activity: Activity) = Unit
            override fun onActivityResumed(activity: Activity) = Unit
            override fun onActivityPaused(activity: Activity) = Unit
            override fun onActivityStopped(activity: Activity) = Unit
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
            override fun onActivityDestroyed(activity: Activity) = Unit
        })
    }

    private fun guard(activity: Activity, savedInstanceState: Bundle?) {
        if (!mustStartClean(savedInstanceState)) return
        val launch = activity.packageManager.getLaunchIntentForPackage(activity.packageName)?.component ?: return
        // a new process on a new task with the empty sign-in screen; this process ends before anything else runs
        activity.startActivity(Intent.makeRestartActivityTask(launch).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        Runtime.getRuntime().exit(0)
    }
}

/**
 * Incognito keyboard: every classic text field of the window asks the keyboard not to learn from what is typed
 * (IME_FLAG_NO_PERSONALIZED_LEARNING; Gboard and most keyboards switch to incognito). Covers both message composers
 * (MarkdownEditText and the rich text EditorEditText). Compose text fields (searches) are not EditTexts and are not
 * covered.
 */
object AvoqIncognitoKeyboard {
    fun install(activity: Activity) {
        activity.window.decorView.viewTreeObserver.addOnGlobalFocusChangeListener { _, focused ->
            if (focused is EditText) apply(focused)
        }
    }

    fun apply(field: EditText) {
        val flag = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        if (field.imeOptions and flag == flag) return
        field.imeOptions = field.imeOptions or flag
        // the keyboard may already be attached to the field: hand it the new options
        (field.context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager)?.restartInput(field)
    }
}
''')

edit(f"{LOCK_API}/LockScreenService.kt", [
    ("AvoqScreenSecurity", """fun LockScreenService.handleSecureFlag(activity: ComponentActivity) {
    isPinSetup()
        .onEach { isPinSetup ->""", """fun LockScreenService.handleSecureFlag(activity: ComponentActivity) {
    // Avoq: "Block screenshots" (on by default) secures every window; without it, upstream behaviour (secure with a PIN)
    kotlinx.coroutines.flow.combine(isPinSetup(), AvoqScreenSecurity.blockScreenshots(activity)) { pin, block -> pin to block }
        .onEach { (isPinSetup, avoqBlock) ->
            if (avoqBlock) {
                AvoqScreenSecurity.applyTo(activity, true)
                return@onEach
            }
            // switched off: start from an unsecured window, then the upstream PIN rule below
            activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)"""),
])

edit("app/src/main/kotlin/io/element/android/x/MainActivity.kt", [
    ("AvoqIncognitoKeyboard", "        lockScreenService.handleSecureFlag(this)\n",
     "        lockScreenService.handleSecureFlag(this)\n"
     "        io.element.android.features.lockscreen.api.AvoqIncognitoKeyboard.install(this) // Avoq: incognito keyboard\n"),
])
# Sign-in runs in a browser tab on top of the app, and a tap on the app icon closes that tab (MainActivity is
# singleTask). The person coming back from Telegram that way gets the tab again instead of the start screen; closing it
# with back or X still cancels the sign-in.
edit("features/login/impl/src/main/kotlin/io/element/android/features/login/impl/LoginFlowNode.kt", [
    ("avoqReopenUrl", "    private var externalAppStarted = false\n",
     "    private var externalAppStarted = false\n\n"
     "    // Avoq: the sign-in page in progress, and whether the app icon has just closed its tab\n"
     "    private var avoqSignInUrl: String? = null\n"
     "    private var avoqReopenUrl = false\n"),
    ("val avoqUrl = avoqSignInUrl", "            onResume = {\n                if (externalAppStarted) {\n",
     "            onResume = {\n"
     "                val avoqUrl = avoqSignInUrl\n"
     "                if (avoqReopenUrl && externalAppStarted && avoqUrl != null) {\n"
     "                    avoqReopenUrl = false\n"
     "                    activity?.openUrlInChromeCustomTab(null, darkTheme, avoqUrl)\n"
     "                } else if (externalAppStarted) {\n"),
    ("avoqSignInUrl = oAuthDetails.url", "            externalAppStarted = true\n",
     "            externalAppStarted = true\n"
     "            avoqSignInUrl = oAuthDetails.url\n"),
    ("addOnNewIntentListener", "        DisposableEffect(Unit) {\n            elementClassicConnection.start()\n",
     "        val avoqActivity = activity as? androidx.activity.ComponentActivity\n"
     "        DisposableEffect(avoqActivity) {\n"
     "            val listener = androidx.core.util.Consumer<android.content.Intent> { avoqReopenUrl = externalAppStarted && it.action == android.content.Intent.ACTION_MAIN }\n"
     "            avoqActivity?.addOnNewIntentListener(listener)\n"
     "            onDispose { avoqActivity?.removeOnNewIntentListener(listener) }\n"
     "        }\n\n"
     "        DisposableEffect(Unit) {\n            elementClassicConnection.start()\n"),
])
edit("features/lockscreen/impl/src/main/kotlin/io/element/android/features/lockscreen/impl/unlock/activity/PinUnlockActivity.kt", [
    ("AvoqScreenSecurity", "        super.onCreate(savedInstanceState)\n        bindings<PinUnlockBindings>().inject(this)\n",
     "        super.onCreate(savedInstanceState)\n"
     "        io.element.android.features.lockscreen.api.AvoqScreenSecurity.applyDefault(this) // Avoq: no screenshots of the PIN pad\n"
     "        bindings<PinUnlockBindings>().inject(this)\n"),
])
edit("libraries/textcomposer/impl/src/main/kotlin/io/element/android/libraries/textcomposer/components/markdown/MarkdownEditText.kt", [
    ("IME_FLAG_NO_PERSONALIZED_LEARNING", "    private var isModifyingText = false\n",
     "    private var isModifyingText = false\n\n"
     "    // Avoq: incognito keyboard for the message composer, whatever the window-wide listener sees\n"
     "    override fun onCreateInputConnection(outAttrs: android.view.inputmethod.EditorInfo): android.view.inputmethod.InputConnection? {\n"
     "        val connection = super.onCreateInputConnection(outAttrs)\n"
     "        outAttrs.imeOptions = outAttrs.imeOptions or android.view.inputmethod.EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING\n"
     "        return connection\n"
     "    }\n"),
])

# Settings: "Block screenshots" switch next to "Screen lock"
ROOT_VIEW = "features/preferences/impl/src/main/kotlin/io/element/android/features/preferences/impl/root/PreferencesRootView.kt"
edit(ROOT_VIEW, [
    ("Block screenshots", """            onClick = onOpenLockScreenSettings,
        )
""", """            onClick = onOpenLockScreenSettings,
        )
        // Avoq: screenshots, screen recording and the recent-apps preview are blocked by default
        val avoqContext = androidx.compose.ui.platform.LocalContext.current
        val avoqBlock by io.element.android.features.lockscreen.api.AvoqScreenSecurity.blockScreenshots(avoqContext).collectAsState()
        ListItem(
            content = { Text("Block screenshots") },
            supportingContent = { Text("Hides AVOQ from screenshots, screen recording and the recent apps view.") },
            leadingContent = ListItemContent.Icon(IconSource.Vector(CompoundIcons.VisibilityOff())),
            trailingContent = ListItemContent.Switch(checked = avoqBlock),
            onClick = { io.element.android.features.lockscreen.api.AvoqScreenSecurity.setBlockScreenshots(avoqContext, !avoqBlock) },
        )
"""),
])
t = (src / ROOT_VIEW).read_text()
for imp in ("import androidx.compose.runtime.collectAsState\n", "import androidx.compose.runtime.getValue\n"):
    if imp not in t:
        t = t.replace("import androidx.compose.ui.res.stringResource\n", imp + "import androidx.compose.ui.res.stringResource\n", 1)
(src / ROOT_VIEW).write_text(t)

# Lock screen: message notifications are private (the redacted public version shows where sensitive content is hidden)
edit("libraries/push/impl/src/main/kotlin/io/element/android/libraries/push/impl/notifications/factories/NotificationCreator.kt", [
    ("VISIBILITY_PRIVATE", """private fun NotificationCompat.Builder.configureWith(notificationAccountParams: NotificationAccountParams) = apply {
    setSmallIcon(CommonDrawables.ic_notification)
""", """private fun NotificationCompat.Builder.configureWith(notificationAccountParams: NotificationAccountParams) = apply {
    setSmallIcon(CommonDrawables.ic_notification)
    setVisibility(NotificationCompat.VISIBILITY_PRIVATE) // Avoq: no message text on a secure lock screen
"""),
])
print("screen, notification and keyboard privacy applied")

# ---------------------------------------------------------------- 3. photos without metadata
MU = "libraries/mediaupload/impl/src/main/kotlin/io/element/android/libraries/mediaupload/impl"
(src / MU / "AvoqImageSanitizer.kt").write_text('''/*
 * Avoq: no photo leaves the device with its metadata. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.libraries.mediaupload.impl

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageDecoder
import android.os.Build
import androidx.exifinterface.media.ExifInterface
import io.element.android.libraries.androidutils.bitmap.rotateToExifMetadataOrientation
import java.io.File
import java.io.IOException

class AvoqImageRefusedException(message: String) : IOException(message)

/**
 * Images are recognised by their bytes, never by name or declared type, so a renamed photo sent "as a file" is cleaned
 * too. Everything that is decodable is drawn again and encoded fresh (pixels only); what cannot be decoded is refused.
 */
object AvoqImageSanitizer {
    enum class Kind { JPEG, PNG, WEBP, GIF, HEIF, AVIF, TIFF, BMP, JXL, ICO, RAW, JP2, JXR, PSD, EXR, XCF, ICNS }

    /** Recognised so that they are refused whatever they are called: nothing on a phone decodes them. */
    private val NEVER_DECODED = setOf(Kind.RAW, Kind.JP2, Kind.JXR, Kind.PSD, Kind.EXR, Kind.XCF, Kind.ICNS)

    data class Clean(val file: File, val mimeType: String)

    /** Longest side of a re-encoded picture: keeps a full-size photo (no compression chosen) within memory. */
    private const val MAX_SIDE = 4096
    private const val JPEG_QUALITY = 90
    const val HEAD_BYTES = 64

    private val HEIF_BRANDS = setOf("heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1", "mif2", "heif", "avci", "avcs", "miaf")
    private val AVIF_BRANDS = setOf("avif", "avis")

    /** Canon CR3 is an ISO-BMFF file with the brand "crx ". */
    private val RAW_BRANDS = setOf("crx ")

    fun sniff(b: ByteArray): Kind? {
        fun at(i: Int, s: String) = b.size >= i + s.length && s.indices.all { b[i + it] == s[it].code.toByte() }
        fun u(i: Int) = b[i].toInt() and 0xff
        if (b.size >= 3 && u(0) == 0xff && u(1) == 0xd8 && u(2) == 0xff) return Kind.JPEG
        if (b.size >= 8 && u(0) == 0x89 && at(1, "PNG\\r\\n\\u001a\\n")) return Kind.PNG
        if (at(0, "RIFF") && at(8, "WEBP")) return Kind.WEBP
        if (at(0, "GIF87a") || at(0, "GIF89a")) return Kind.GIF
        // TIFF and everything built on it (DNG, CR2, NEF, ARW, PEF, SRW...), BigTIFF included
        if (at(0, "II*\\u0000") || at(0, "MM\\u0000*") || at(0, "II+\\u0000") || at(0, "MM\\u0000+")) return Kind.TIFF
        // camera RAW with its own signature: Fujifilm RAF, Olympus ORF, Panasonic RW2, Sigma X3F, Minolta MRW, Canon CRW
        if (at(0, "FUJIFILMCCD-RAW")) return Kind.RAW
        if (at(0, "IIRO") || at(0, "IIRS") || at(0, "MMOR") || at(0, "IIU\\u0000") || at(0, "FOVb") || at(0, "\\u0000MRM")) return Kind.RAW
        if (at(0, "II") && at(6, "HEAPCCDR")) return Kind.RAW
        // JPEG 2000 (box file or bare codestream), JPEG XR, Photoshop, OpenEXR, GIMP, Apple icon set
        if (b.size >= 8 && u(0) == 0 && u(1) == 0 && u(2) == 0 && u(3) == 0x0c && at(4, "jP  ")) return Kind.JP2
        if (b.size >= 4 && u(0) == 0xff && u(1) == 0x4f && u(2) == 0xff && u(3) == 0x51) return Kind.JP2
        if (b.size >= 4 && at(0, "II") && u(2) == 0xbc && (u(3) == 0 || u(3) == 1)) return Kind.JXR
        if (at(0, "8BPS")) return Kind.PSD
        if (b.size >= 4 && u(0) == 0x76 && u(1) == 0x2f && u(2) == 0x31 && u(3) == 0x01) return Kind.EXR
        if (at(0, "gimp xcf")) return Kind.XCF
        if (at(0, "icns")) return Kind.ICNS
        if (b.size >= 18 && at(0, "BM") && (u(14) or (u(15) shl 8) or (u(16) shl 16) or (u(17) shl 24)) in setOf(12, 40, 52, 56, 64, 108, 124)) {
            return Kind.BMP
        }
        if (b.size >= 4 && u(0) == 0 && u(1) == 0 && u(2) == 1 && u(3) == 0) return Kind.ICO
        if ((b.size >= 2 && u(0) == 0xff && u(1) == 0x0a) || at(4, "JXL ")) return Kind.JXL
        if (at(4, "ftyp")) {
            val boxSize = (u(0) shl 24) or (u(1) shl 16) or (u(2) shl 8) or u(3)
            val end = minOf(b.size, maxOf(16, boxSize))
            val brands = (8 until end - 3 step 4).filter { it != 12 }.map { String(b, it, 4, Charsets.ISO_8859_1) }
            if (brands.any { it in RAW_BRANDS }) return Kind.RAW
            if (brands.any { it in AVIF_BRANDS }) return Kind.AVIF
            if (brands.any { it in HEIF_BRANDS }) return Kind.HEIF
        }
        return null
    }

    fun sniff(file: File): Kind? = file.inputStream().use { input ->
        val head = ByteArray(HEAD_BYTES)
        val n = input.read(head)
        if (n <= 0) null else sniff(head.copyOf(n))
    }

    /** GIF without metadata: header, colour tables, frames and the loop block stay; comments and other blocks go. */
    fun stripGif(src: ByteArray): ByteArray {
        val out = java.io.ByteArrayOutputStream(src.size)
        var p = 0
        fun need(n: Int) { if (p + n > src.size) throw AvoqImageRefusedException("truncated GIF") }
        fun u(i: Int) = src[i].toInt() and 0xff
        fun copy(n: Int) { need(n); out.write(src, p, n); p += n }
        fun subBlocks(keep: Boolean) {
            while (true) {
                need(1)
                val len = u(p)
                if (keep) copy(len + 1) else { need(len + 1); p += len + 1 }
                if (len == 0) return
            }
        }
        copy(6)
        need(7)
        val flags = u(p + 4)
        copy(7)
        if (flags and 0x80 != 0) copy(3 * (1 shl ((flags and 0x07) + 1)))
        while (true) {
            need(1)
            when (u(p)) {
                0x3b -> { copy(1); return out.toByteArray() }
                0x2c -> {
                    need(10)
                    val f = u(p + 9)
                    copy(10)
                    if (f and 0x80 != 0) copy(3 * (1 shl ((f and 0x07) + 1)))
                    copy(1)
                    subBlocks(true)
                }
                0x21 -> {
                    need(2)
                    when (u(p + 1)) {
                        0xf9 -> { copy(2); subBlocks(true) }
                        0xff -> {
                            need(3)
                            val blockLen = u(p + 2)
                            need(3 + blockLen)
                            val id = String(src, p + 3, minOf(blockLen, 11), Charsets.ISO_8859_1)
                            if (id == "NETSCAPE2.0" || id == "ANIMEXTS1.0") {
                                copy(3 + blockLen); subBlocks(true)
                            } else {
                                p += 3 + blockLen; subBlocks(false)
                            }
                        }
                        else -> { p += 2; subBlocks(false) }
                    }
                }
                else -> throw AvoqImageRefusedException("malformed GIF")
            }
        }
    }

    private fun decode(input: File, kind: Kind): Bitmap {
        if (kind in NEVER_DECODED) throw AvoqImageRefusedException("cannot decode $kind")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            // ImageDecoder applies the EXIF/HEIF orientation itself
            return ImageDecoder.decodeBitmap(ImageDecoder.createSource(input)) { decoder, info, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                val w = info.size.width
                val h = info.size.height
                val longest = maxOf(w, h)
                if (longest > MAX_SIDE) decoder.setTargetSize(maxOf(1, w * MAX_SIDE / longest), maxOf(1, h * MAX_SIDE / longest))
            }
        }
        if (kind == Kind.HEIF || kind == Kind.AVIF || kind == Kind.JXL) throw AvoqImageRefusedException("cannot decode $kind here")
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(input.path, bounds)
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / sample > MAX_SIDE) sample *= 2
        val bitmap = BitmapFactory.decodeFile(input.path, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: throw AvoqImageRefusedException("cannot decode $kind")
        val orientation = runCatching { ExifInterface(input).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_UNDEFINED) }
            .getOrDefault(ExifInterface.ORIENTATION_UNDEFINED)
        return bitmap.rotateToExifMetadataOrientation(orientation)
    }

    private fun Bitmap.hasTransparentPixel(): Boolean {
        if (!hasAlpha()) return false
        val row = IntArray(width)
        for (y in 0 until height) {
            getPixels(row, 0, width, 0, y, width, 1)
            if (row.any { (it ushr 24) != 0xff }) return true
        }
        return false
    }

    /**
     * Writes a metadata-free copy of [input] into [outDir] and returns it, or null when [input] is not an image.
     * Throws [AvoqImageRefusedException] for an image that cannot be cleaned (nothing must be sent then).
     */
    fun clean(input: File, outDir: File, declaredImage: Boolean): Clean? {
        val kind = sniff(input)
        if (kind == null) {
            if (declaredImage) throw AvoqImageRefusedException("declared image with unknown bytes")
            return null
        }
        outDir.mkdirs()
        if (kind == Kind.GIF) {
            val out = File(outDir, "image.gif")
            out.writeBytes(stripGif(input.readBytes()))
            return Clean(out, "image/gif")
        }
        val decoded = try {
            decode(input, kind)
        } catch (e: AvoqImageRefusedException) {
            throw e
        } catch (e: Exception) {
            throw AvoqImageRefusedException("cannot decode $kind: ${e.javaClass.simpleName}")
        } catch (e: OutOfMemoryError) {
            throw AvoqImageRefusedException("image too large to clean")
        }
        val keepAlpha = kind == Kind.PNG || ((kind == Kind.WEBP || kind == Kind.AVIF || kind == Kind.ICO) && decoded.hasTransparentPixel())
        val out = File(outDir, if (keepAlpha) "image.png" else "image.jpg")
        val toWrite = if (keepAlpha || !decoded.hasAlpha()) {
            decoded
        } else {
            // JPEG has no alpha: white below the picture
            Bitmap.createBitmap(decoded.width, decoded.height, Bitmap.Config.ARGB_8888).also {
                val c = Canvas(it)
                c.drawColor(Color.WHITE)
                c.drawBitmap(decoded, 0f, 0f, null)
            }
        }
        out.outputStream().use { stream ->
            val ok = toWrite.compress(if (keepAlpha) Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG, if (keepAlpha) 100 else JPEG_QUALITY, stream)
            if (!ok) throw AvoqImageRefusedException("encoding failed")
        }
        if (toWrite !== decoded) toWrite.recycle()
        decoded.recycle()
        // fail closed: a fresh encode carries no metadata; if it ever did, nothing is sent
        val check = ExifInterface(out)
        val leaked = listOf(ExifInterface.TAG_GPS_LATITUDE, ExifInterface.TAG_MAKE, ExifInterface.TAG_MODEL, ExifInterface.TAG_DATETIME_ORIGINAL)
            .any { check.getAttribute(it) != null }
        if (leaked) throw AvoqImageRefusedException("metadata survived the re-encode")
        return Clean(out, if (keepAlpha) "image/png" else "image/jpeg")
    }
}
''')

PRE = f"{MU}/AndroidMediaPreProcessor.kt"
edit(PRE, [
    ("avoqClean", """            val resolvedMimeType = mimeType.ensureDefaultSubtype()
            val result = when {
                resolvedMimeType == MimeTypes.Svg -> processSvgImage(uri, resolvedMimeType)""",
     """            val resolvedMimeType = mimeType.ensureDefaultSubtype()
            // Avoq: an image by its bytes (whatever its name or declared type) is replaced by a clean copy first
            val avoqClean = if (resolvedMimeType == MimeTypes.Svg || resolvedMimeType.isMimeTypeVideo() || resolvedMimeType.isMimeTypeAudio()) {
                null
            } else {
                val head = contentResolver.openInputStream(uri)?.use { input ->
                    val bytes = ByteArray(AvoqImageSanitizer.HEAD_BYTES)
                    val n = input.read(bytes)
                    if (n > 0) bytes.copyOf(n) else ByteArray(0)
                } ?: ByteArray(0)
                when {
                    AvoqImageSanitizer.sniff(head) != null -> {
                        val original = copyToTmpFile(uri)
                        try {
                            AvoqImageSanitizer.clean(original, File(baseTmpFileDir, "avoq-" + UUID.randomUUID()), resolvedMimeType.isMimeTypeImage())
                        } finally {
                            original.delete()
                        }
                    }
                    // declared as an image, but no image format we can clean: refused rather than sent as it is
                    resolvedMimeType.isMimeTypeImage() -> throw AvoqImageRefusedException("declared image with unknown bytes")
                    else -> null
                }
            }
            val result = when {
                avoqClean != null && resolvedMimeType.isMimeTypeImage() -> {
                    val shouldBeCompressed = mediaOptimizationConfig.compressImages && avoqClean.mimeType != MimeTypes.Gif
                    processImage(android.net.Uri.fromFile(avoqClean.file), avoqClean.mimeType, shouldBeCompressed)
                }
                avoqClean != null -> MediaUploadInfo.AnyFile(
                    avoqClean.file,
                    FileInfo(mimetype = avoqClean.mimeType, size = avoqClean.file.length(), thumbnailInfo = null, thumbnailSource = null),
                )
                resolvedMimeType == MimeTypes.Svg -> processSvgImage(uri, resolvedMimeType)"""),
    ("result.postProcess(uri, avoqClean", "            result.postProcess(uri)\n",
     "            result.postProcess(uri, avoqClean?.file?.name)\n"),
    ("avoqName: String?", """    private fun MediaUploadInfo.postProcess(uri: Uri): MediaUploadInfo {
        Timber.d("Finished processing, post-processing ${uri.path.orEmpty().hash()}")
        val name = context.getFileName(uri) ?: return this
        val renamedFile = File(context.cacheDir, name).also {""",
     """    private fun MediaUploadInfo.postProcess(uri: Uri, avoqName: String? = null): MediaUploadInfo {
        Timber.d("Finished processing, post-processing ${uri.path.orEmpty().hash()}")
        // Avoq: a cleaned image is sent as image.jpg / image.png / image.gif, in its own folder so that several
        // pictures prepared at once never overwrite each other
        val name = avoqName ?: context.getFileName(uri) ?: return this
        val folder = if (avoqName != null) File(baseTmpFileDir, "avoq-name-" + UUID.randomUUID()).apply { mkdirs() } else context.cacheDir
        val renamedFile = File(folder, name).also {"""),
    ("deleteRecursively() // Avoq", "        baseTmpFileDir.listFiles()?.onEach { it.delete() }\n",
     "        baseTmpFileDir.listFiles()?.onEach { it.deleteRecursively() // Avoq: clean-copy folders\n        }\n"),
])
t = (src / PRE).read_text()
for imp in ("import java.util.UUID\n", "import java.io.File\n", "import io.element.android.libraries.matrix.api.media.FileInfo\n"):
    if imp not in t:
        t = t.replace("import timber.log.Timber\n", imp + "import timber.log.Timber\n", 1)
(src / PRE).write_text(t)
print("photo metadata cleaning applied")

# ---------------------------------------------------------------- 4. push gateway
up = src / "libraries/pushproviders/unifiedpush/src/main/kotlin/io/element/android/libraries/pushproviders/unifiedpush/UnifiedPushConfig.kt"
t = re.sub(r'const val DEFAULT_PUSH_GATEWAY_HTTP_URL: String = "[^"]*"(?: // Avoq[^\n]*)?',
           f'const val DEFAULT_PUSH_GATEWAY_HTTP_URL: String = "{push_gateway}" // Avoq: our own gateway, never a third party', up.read_text(), count=1)
up.write_text(t)
ent = src / "features/enterprise/impl-foss/src/main/kotlin/io/element/android/features/enterprise/impl/DefaultEnterpriseService.kt"
t = re.sub(r'override fun unifiedPushDefaultPushGateway\(\): String\? = (null|"[^"]*")',
           f'override fun unifiedPushDefaultPushGateway(): String? = "{push_gateway}"', ent.read_text(), count=1)
ent.write_text(t)
assert push_gateway in up.read_text() and push_gateway in ent.read_text()
print("push gateway:", push_gateway)

# ---------------------------------------------------------------- tests for the photo cleaning (JVM, Robolectric native graphics)
(src / "libraries/mediaupload/impl/src/test/kotlin/io/element/android/libraries/mediaupload/impl/AvoqImageSanitizerTest.kt").write_text('''/*
 * Avoq: tests for photo metadata cleaning. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.libraries.mediaupload.impl

import android.graphics.Bitmap
import android.graphics.Color
import androidx.exifinterface.media.ExifInterface
import androidx.test.platform.app.InstrumentationRegistry
import com.google.common.truth.Truth.assertThat
import io.element.android.libraries.core.mimetype.MimeTypes
import io.element.android.libraries.mediaupload.api.MediaUploadInfo
import io.element.android.services.toolbox.test.sdk.FakeBuildVersionSdkIntProvider
import io.element.android.tests.testutils.fake.FakeTemporaryUriDeleter
import io.element.android.libraries.mediaupload.api.MediaOptimizationConfig
import io.element.android.libraries.preferences.api.store.VideoCompressionPreset
import io.element.android.tests.testutils.robolectric.RobolectricTest
import io.element.android.tests.testutils.testCoroutineDispatchers
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertThrows
import org.junit.Test
import org.robolectric.annotation.GraphicsMode
import java.io.File

@GraphicsMode(GraphicsMode.Mode.NATIVE)
class AvoqImageSanitizerTest : RobolectricTest() {
    private val context get() = InstrumentationRegistry.getInstrumentation().context
    private val secrets = listOf("TestCam", "SN123456", "Testville", "secret comment")

    private fun photoWithMetadata(name: String = "IMG_20261201_143022.jpg", width: Int = 64, height: Int = 48): File {
        val f = File(context.cacheDir, name)
        val bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.rgb(10, 120, 200)) }
        f.outputStream().use { bmp.compress(Bitmap.CompressFormat.JPEG, 90, it) }
        ExifInterface(f).apply {
            setLatLong(45.815, 15.9819)
            setAttribute(ExifInterface.TAG_MAKE, "TestCam")
            setAttribute(ExifInterface.TAG_MODEL, "TestCam X1")
            setAttribute(ExifInterface.TAG_BODY_SERIAL_NUMBER, "SN123456")
            setAttribute(ExifInterface.TAG_DATETIME_ORIGINAL, "2026:12:01 14:30:22")
            setAttribute(ExifInterface.TAG_USER_COMMENT, "secret comment")
            setAttribute(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_ROTATE_90.toString())
            saveAttributes()
        }
        assertThat(ExifInterface(f).latLong).isNotNull()
        return f
    }

    private fun assertClean(f: File) {
        val exif = ExifInterface(f)
        assertThat(exif.latLong).isNull()
        assertThat(exif.getAttribute(ExifInterface.TAG_MAKE)).isNull()
        assertThat(exif.getAttribute(ExifInterface.TAG_MODEL)).isNull()
        assertThat(exif.getAttribute(ExifInterface.TAG_BODY_SERIAL_NUMBER)).isNull()
        assertThat(exif.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL)).isNull()
        val raw = String(f.readBytes(), Charsets.ISO_8859_1)
        secrets.forEach { assertThat(raw).doesNotContain(it) }
        assertThat(raw).doesNotContain("Exif")
    }

    @Test
    fun `formats are recognised by their bytes, text and video are not images`() {
        fun b(vararg x: Int) = ByteArray(x.size) { x[it].toByte() }
        assertThat(AvoqImageSanitizer.sniff(b(0xff, 0xd8, 0xff, 0xe1))).isEqualTo(AvoqImageSanitizer.Kind.JPEG)
        assertThat(AvoqImageSanitizer.sniff(b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).isEqualTo(AvoqImageSanitizer.Kind.PNG)
        assertThat(AvoqImageSanitizer.sniff("GIF89a....".toByteArray())).isEqualTo(AvoqImageSanitizer.Kind.GIF)
        assertThat(AvoqImageSanitizer.sniff("RIFF\\u0000\\u0000\\u0000\\u0000WEBPVP8 ".toByteArray(Charsets.ISO_8859_1))).isEqualTo(AvoqImageSanitizer.Kind.WEBP)
        val heic = b(0, 0, 0, 0x18) + "ftypheic".toByteArray() + b(0, 0, 0, 0) + "mif1heic".toByteArray()
        assertThat(AvoqImageSanitizer.sniff(heic)).isEqualTo(AvoqImageSanitizer.Kind.HEIF)
        val mp4 = b(0, 0, 0, 0x18) + "ftypmp42".toByteArray() + b(0, 0, 0, 0) + "isommp42".toByteArray()
        assertThat(AvoqImageSanitizer.sniff(mp4)).isNull()
        assertThat(AvoqImageSanitizer.sniff("BMW notes about the car".toByteArray())).isNull()
        assertThat(AvoqImageSanitizer.sniff("hello".toByteArray())).isNull()
    }

    @Test
    fun `gif keeps frames and loop, loses comments and other application blocks`() {
        val gif = java.io.ByteArrayOutputStream().apply {
            write("GIF89a".toByteArray())
            write(byteArrayOf(1, 0, 1, 0, 0x80.toByte(), 0, 0)) // 1x1, global colour table of 2 entries
            write(byteArrayOf(0, 0, 0, -1, -1, -1))
            write(byteArrayOf(0x21, 0xff.toByte(), 11) + "NETSCAPE2.0".toByteArray() + byteArrayOf(3, 1, 0, 0, 0))
            write(byteArrayOf(0x21, 0xff.toByte(), 11) + "XMP DataXMP".toByteArray() + byteArrayOf(5) + "Testv".toByteArray() + byteArrayOf(0))
            write(byteArrayOf(0x21, 0xfe.toByte(), 14) + "secret comment".toByteArray() + byteArrayOf(0))
            write(byteArrayOf(0x21, 0xf9.toByte(), 4, 0, 0, 0, 0, 0))
            write(byteArrayOf(0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x4c, 0x01, 0, 0x3b))
        }.toByteArray()
        val clean = AvoqImageSanitizer.stripGif(gif)
        val s = String(clean, Charsets.ISO_8859_1)
        assertThat(s).contains("NETSCAPE2.0")
        assertThat(s).doesNotContain("XMP")
        assertThat(s).doesNotContain("secret")
        assertThat(clean.last()).isEqualTo(0x3b.toByte())
        assertThrows(AvoqImageRefusedException::class.java) { AvoqImageSanitizer.stripGif(gif.copyOf(20)) }
    }

    @Test
    fun `a jpeg with gps and camera data comes out clean, upright and named image jpg`() {
        val out = AvoqImageSanitizer.clean(photoWithMetadata(), File(context.cacheDir, "out1"), declaredImage = true)!!
        assertThat(out.file.name).isEqualTo("image.jpg")
        assertThat(out.mimeType).isEqualTo(MimeTypes.Jpeg)
        assertClean(out.file)
    }

    @Test
    fun `a renamed photo without an image type is still cleaned, unknown bytes declared as image are refused`() {
        val renamed = photoWithMetadata(name = "notes.bin")
        val out = AvoqImageSanitizer.clean(renamed, File(context.cacheDir, "out2"), declaredImage = false)!!
        assertClean(out.file)
        val text = File(context.cacheDir, "notes.txt").apply { writeText("just text") }
        assertThat(AvoqImageSanitizer.clean(text, File(context.cacheDir, "out3"), declaredImage = false)).isNull()
        assertThrows(AvoqImageRefusedException::class.java) {
            AvoqImageSanitizer.clean(text, File(context.cacheDir, "out4"), declaredImage = true)
        }
    }

    @Test
    fun `an undecodable image is refused instead of being sent`() {
        val fakeHeic = File(context.cacheDir, "fake.heic").apply {
            writeBytes(byteArrayOf(0, 0, 0, 0x18) + "ftypheic".toByteArray() + byteArrayOf(0, 0, 0, 0) + "mif1heic".toByteArray() + ByteArray(64))
        }
        assertThrows(AvoqImageRefusedException::class.java) {
            AvoqImageSanitizer.clean(fakeHeic, File(context.cacheDir, "out5"), declaredImage = true)
        }
    }

    private suspend fun kotlinx.coroutines.test.TestScope.preprocess(file: File, mimeType: String, compress: Boolean): MediaUploadInfo {
        val processor = AndroidMediaPreProcessor(
            context = context,
            thumbnailFactory = ThumbnailFactory(context, FakeBuildVersionSdkIntProvider(36)),
            imageCompressor = ImageCompressor(context, testCoroutineDispatchers()),
            videoCompressor = VideoCompressor(context),
            coroutineDispatchers = testCoroutineDispatchers(),
            temporaryUriDeleter = FakeTemporaryUriDeleter(deleteLambda = {}),
        )
        return processor.process(
            uri = android.net.Uri.fromFile(file),
            mimeType = mimeType,
            deleteOriginal = false,
            mediaOptimizationConfig = MediaOptimizationConfig(compressImages = compress, videoCompressionPreset = VideoCompressionPreset.STANDARD),
        ).getOrThrow()
    }

    @Test
    fun `upload path - no compression, send as file and avatars all get the clean copy named image jpg`() = runTest {
        val noCompression = preprocess(photoWithMetadata(name = "IMG_1.jpg"), MimeTypes.Jpeg, compress = false)
        assertThat(noCompression).isInstanceOf(MediaUploadInfo.Image::class.java)
        assertThat(noCompression.file.name).isEqualTo("image.jpg")
        assertClean(noCompression.file)
        (noCompression as MediaUploadInfo.Image).thumbnailFile?.let { assertClean(it) }

        val asFile = preprocess(photoWithMetadata(name = "IMG_2.bin"), MimeTypes.OctetStream, compress = false)
        assertThat(asFile).isInstanceOf(MediaUploadInfo.AnyFile::class.java)
        assertThat(asFile.file.name).isEqualTo("image.jpg")
        assertClean(asFile.file)

        val compressed = preprocess(photoWithMetadata(name = "IMG_3.jpg"), MimeTypes.Jpeg, compress = true)
        assertThat(compressed.file.name).isEqualTo("image.jpg")
        assertClean(compressed.file)

        val two = listOf(preprocess(photoWithMetadata(name = "a.jpg"), MimeTypes.Jpeg, false), preprocess(photoWithMetadata(name = "b.jpg"), MimeTypes.Jpeg, false))
        assertThat(two[0].file.path).isNotEqualTo(two[1].file.path)
        assertThat(two.all { it.file.exists() }).isTrue()
    }
}
''')
print("photo cleaning tests written")

# upstream: ExifInterface.saveAttributes() writes an EXIF block into a file that had none; every image reaching it has
# already been re-encoded by AvoqImageSanitizer, so the GPS-only removal is skipped
edit(PRE, [
    ("Avoq: images reaching this point", """    private fun removeSensitiveImageMetadata(file: File) {
""", """    private fun removeSensitiveImageMetadata(file: File) {
        // Avoq: images reaching this point were re-encoded without any metadata; saving through ExifInterface would add a block
        if (file.exists()) return
"""),
])

# upstream tests: real decoding (Robolectric native graphics), cleaned images carry the Avoq names, and a non-image
# declared as an image is refused instead of being sent as a JPEG
UT = "libraries/mediaupload/impl/src/test/kotlin/io/element/android/libraries/mediaupload/impl/AndroidMediaPreProcessorTest.kt"
edit(UT, [
    ("Avoq: images are really decoded", "class AndroidMediaPreProcessorTest : RobolectricTest() {",
     "@org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE) // Avoq: images are really decoded\nclass AndroidMediaPreProcessorTest : RobolectricTest() {"),
    ("Avoq: a cleaned image", "        assertThat(data.file.path).endsWith(asset.filename)\n",
     "        // Avoq: a cleaned image is sent as image.jpg / image.png / image.gif, everything else keeps its name\n"
     "        assertThat(data.file.name == asset.filename || data.file.name.matches(Regex(\"image\\\\.(jpg|png|gif)\"))).isTrue()\n"),
    ("is refused instead of being sent", """    fun `a file that is not an image falls back to the default subtype of the wildcard it was shared with`() = runTest {
        val mediaUploadInfo = process(
            asset = assetText,
            mimeType = MimeTypes.Images,
            mediaOptimizationConfig = MediaOptimizationConfig(
                compressImages = false,
                videoCompressionPreset = VideoCompressionPreset.STANDARD,
            ),
            sdkIntVersion = Build.VERSION_CODES.Q,
        )
        val info = mediaUploadInfo as MediaUploadInfo.Image
        assertThat(info.imageInfo.mimetype).isEqualTo(MimeTypes.Jpeg)
    }""", """    fun `a file that is not an image but is shared as an image is refused instead of being sent`() = runTest {
        // Avoq: upstream sent it as a JPEG image; bytes that are no image format we can clean are never sent as an image
        val context = InstrumentationRegistry.getInstrumentation().context
        val sut = createAndroidMediaPreProcessor(context = context, sdkIntVersion = Build.VERSION_CODES.Q)
        val result = sut.process(
            uri = getFileFromAssets(context, assetText.filename).toUri(),
            mimeType = MimeTypes.Images,
            deleteOriginal = false,
            mediaOptimizationConfig = MediaOptimizationConfig(compressImages = false, videoCompressionPreset = VideoCompressionPreset.STANDARD),
        )
        assertThat(result.exceptionOrNull()?.cause).isInstanceOf(AvoqImageRefusedException::class.java)
    }"""),
])
print("upstream media tests adapted")

# "api Q" tests were written for Robolectric's fake bitmaps (no thumbnail, encoder-specific sizes); with real decoding a
# thumbnail exists and sizes differ (upstream code fails them the same way), so they check format and dimensions
ut = src / UT
t = ut.read_text()
for name, asset in (("test processing png api Q", "assetImagePng"), ("test processing jpeg api Q", "assetImageJpeg")):
    start = t.index(f"fun `{name}`()")
    end = t.index("\n    @Test", start)
    body = t[start:end]
    if "Avoq: real decoding" in body:
        continue
    i = body.index("        val info = mediaUploadInfo as MediaUploadInfo.Image\n")
    new = body[:i] + (
        "        // Avoq: real decoding (native graphics) makes a thumbnail and encoder-specific sizes; format and size are checked\n"
        "        val info = mediaUploadInfo as MediaUploadInfo.Image\n"
        f"        assertThat(info.imageInfo.mimetype).isEqualTo({asset}.mimeType)\n"
        f"        assertThat(maxOf(info.imageInfo.width!!, info.imageInfo.height!!)).isAtMost(maxOf({asset}.width!!, {asset}.height!!))\n"
        "        assertThat(info.file.length()).isGreaterThan(0)\n"
        "    }\n"
    )
    t = t[:start] + new + t[end:]
ut.write_text(t)
print("api Q tests adapted")

# ---------------------------------------------------------------- phase 3: push through our own ntfy server only
# A UnifiedPush endpoint on any other host (for example the ntfy app left on its default ntfy.sh) is refused before
# the app contacts that host or registers a pusher: the homeserver then never sends anything to a third party.
UP = "libraries/pushproviders/unifiedpush/src/main/kotlin/io/element/android/libraries/pushproviders/unifiedpush"
edit(f"{UP}/VectorUnifiedPushMessagingReceiver.kt", [
    ("Avoq: only our own push server", """        coroutineScope.launch {
            val gateway = unifiedPushGatewayResolver.getGateway(endpoint.url)""", """        coroutineScope.launch {
            // Avoq: only our own push server; an endpoint elsewhere is never contacted and no pusher is registered
            val avoqPushHost = java.net.URI(UnifiedPushConfig.DEFAULT_PUSH_GATEWAY_HTTP_URL).host
            val endpointHost = runCatching { java.net.URI(endpoint.url).host }.getOrNull()
            if (endpointHost == null || !endpointHost.equals(avoqPushHost, ignoreCase = true)) {
                Timber.tag(loggerTag.value).w("onNewEndpoint: endpoint is not on $avoqPushHost, refused")
                endpointRegistrationHandler.registrationDone(
                    RegistrationResult(
                        clientSecret = instance,
                        result = Result.failure(IllegalStateException("Set the ntfy app's default server to https://$avoqPushHost")),
                    )
                )
                return@launch
            }
            val gateway = unifiedPushGatewayResolver.getGateway(endpoint.url)"""),
])

# Notification settings: how to get push (replaces the "no push service" notice)
avoq_res = src / "features/preferences/impl/src/main/res/values/avoq.xml"
x = avoq_res.read_text()
push_host = re.sub(r"^https://", "", push_base)
notice = (f"Push notifications: install the free ntfy app, set its default server to https://{push_host} "
          "(ntfy Settings, Default server), then reopen AVOQ. AVOQ accepts only this server. "
          "Without ntfy, new messages appear when you open AVOQ.")
x, n = re.subn(r'(<string name="avoq_beta_no_push">)[\s\S]*?(</string>)', lambda m: m.group(1) + notice + m.group(2), x)
assert n == 1, "avoq_beta_no_push string not found"
avoq_res.write_text(x)
print("push: own server only, notice updated")

# receiver tests: endpoints on our push server; plus an endpoint elsewhere must be refused without any lookup
RT = "libraries/pushproviders/unifiedpush/src/test/kotlin/io/element/android/libraries/pushproviders/unifiedpush/VectorUnifiedPushMessagingReceiverTest.kt"
rt = src / RT
t = rt.read_text()
if "AVOQ_ENDPOINT" not in t:
    t = t.replace('"anEndpoint"', "AVOQ_ENDPOINT")
    t = t.replace("private fun aPushEndpoint(",
                  "// Avoq: the app accepts only endpoints on its own push server\n"
                  "private val AVOQ_ENDPOINT = \"https://\" + java.net.URI(UnifiedPushConfig.DEFAULT_PUSH_GATEWAY_HTTP_URL).host + \"/upAnEndpoint01\"\n\n"
                  "private fun aPushEndpoint(", 1)
    test = '''
    @Test
    fun `onNewEndpoint, an endpoint on another server is refused without contacting it`() = runTest {
        // Avoq: for example the ntfy app left on its default server; nothing is looked up, stored or registered
        val context = InstrumentationRegistry.getInstrumentation().context
        val endpointRegistrationHandler = EndpointRegistrationHandler()
        val vectorUnifiedPushMessagingReceiver = createVectorUnifiedPushMessagingReceiver(
            unifiedPushStore = FakeUnifiedPushStore(),
            unifiedPushGatewayResolver = FakeUnifiedPushGatewayResolver(getGatewayResult = { error("must not be contacted") }),
            unifiedPushGatewayUrlResolver = FakeUnifiedPushGatewayUrlResolver(resolveResult = { _, _ -> error("must not resolve") }),
            endpointRegistrationHandler = endpointRegistrationHandler,
            unifiedPushNewGatewayHandler = FakeUnifiedPushNewGatewayHandler(handleResult = { _, _, _ -> error("must not register") }),
        )
        endpointRegistrationHandler.state.test {
            vectorUnifiedPushMessagingReceiver.onNewEndpoint(context, aPushEndpoint("https://ntfy.sh/upAnEndpoint01"), A_SECRET)
            advanceUntilIdle()
            val result = awaitItem()
            assertThat(result.clientSecret).isEqualTo(A_SECRET)
            assertThat(result.result.isFailure).isTrue()
        }
    }

    @Test
    fun `onNewEndpoint run the expected tasks`() = runTest {'''
    t = t.replace("\n    @Test\n    fun `onNewEndpoint run the expected tasks`() = runTest {", test, 1)
    rt.write_text(t)
print("receiver tests adapted")

# ---------------------------------------------------------------- phase 4: duress PIN (panic wipe)
# A second PIN of the same length as the real one. Typed on the lock screen it erases AVOQ from the device at once
# (no question, works offline) and the app starts again on an empty sign-in screen. PINs are 6 digits.
edit("appconfig/src/main/kotlin/io/element/android/appconfig/LockScreenConfig.kt", [
    ('"000000"', 'val FORBIDDEN_PIN_CODES: Set<String> = setOf("0000", "1234")',
     'val FORBIDDEN_PIN_CODES: Set<String> = setOf("0000", "1234", "000000", "123456", "111111", "654321") // Avoq: 6 digits'),
    ("PIN_SIZE: Int = 6", "const val PIN_SIZE: Int = 4", "const val PIN_SIZE: Int = 6 // Avoq: 6 digits (real and duress PIN have the same length)"),
])

LS = "features/lockscreen/impl/src/main/kotlin/io/element/android/features/lockscreen/impl"
edit(f"{LS}/storage/LockScreenStore.kt", [
    ("getEncryptedDuressCode", "    suspend fun setIsBiometricUnlockAllowed(isAllowed: Boolean)\n}",
     "    suspend fun setIsBiometricUnlockAllowed(isAllowed: Boolean)\n\n"
     "    // Avoq: the duress PIN, encrypted like the PIN code with its own key\n"
     "    suspend fun getEncryptedDuressCode(): String? = null\n"
     "    suspend fun saveEncryptedDuressCode(code: String) {}\n"
     "    suspend fun deleteEncryptedDuressCode() {}\n}"),
])
edit(f"{LS}/storage/PreferencesLockScreenStore.kt", [
    ("avoqDuressKey", '    private val biometricUnlockKey = booleanPreferencesKey("biometric_unlock_enabled")\n',
     '    private val biometricUnlockKey = booleanPreferencesKey("biometric_unlock_enabled")\n'
     '    private val avoqDuressKey = stringPreferencesKey("avoq_encoded_duress_pin_code")\n'),
    ("override suspend fun getEncryptedDuressCode", "    private fun Preferences.getRemainingPinCodeAttemptsNumber() =",
     "    override suspend fun getEncryptedDuressCode(): String? = dataStore.data.map { it[avoqDuressKey] }.first()\n\n"
     "    override suspend fun saveEncryptedDuressCode(code: String) {\n        dataStore.edit { it[avoqDuressKey] = code }\n    }\n\n"
     "    override suspend fun deleteEncryptedDuressCode() {\n        dataStore.edit { it.remove(avoqDuressKey) }\n    }\n\n"
     "    private fun Preferences.getRemainingPinCodeAttemptsNumber() ="),
])

(src / LS / "pin/AvoqDuress.kt").write_text('''/*
 * Avoq: duress PIN rules. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.features.lockscreen.impl.pin

enum class AvoqDuressError(val message: String) {
    NO_PIN("Set a PIN first."),
    NOT_DIGITS("Use digits only."),
    WRONG_LENGTH("The duress PIN must have as many digits as your PIN."),
    MISMATCH("The two entries do not match."),
    TOO_SIMPLE("This PIN is too easy to guess. Choose another."),
    SAME_AS_PIN("The duress PIN must be different from your PIN."),
}

/** Rules shared by the PIN and the duress PIN. */
object AvoqPinRules {
    /** Only the ASCII digits 0-9: other Unicode digits (Arabic-Indic, full-width and so on) never count as a PIN. */
    fun isAsciiDigits(pin: String): Boolean = pin.isNotEmpty() && pin.all { it in '0'..'9' }

    /**
     * Too easy to guess: a forbidden code, one digit repeated (222222), or digits that go up or down by one
     * (234567, 987654). Other patterns, palindromes included, stay allowed.
     */
    fun isTooSimple(pin: String, forbidden: Set<String>): Boolean {
        if (pin in forbidden) return true
        if (!isAsciiDigits(pin)) return true
        if (pin.length < 2) return false
        if (pin.toSet().size == 1) return true
        val steps = pin.zipWithNext { a, b -> b - a }.toSet()
        return steps == setOf(1) || steps == setOf(-1)
    }
}

object AvoqDuressRules {
    /** Checks everything except "different from the real PIN", which needs the stored PIN. */
    fun check(duress: String, confirmation: String, pinSize: Int, forbidden: Set<String>): AvoqDuressError? = when {
        !AvoqPinRules.isAsciiDigits(duress) -> AvoqDuressError.NOT_DIGITS
        duress.length != pinSize -> AvoqDuressError.WRONG_LENGTH
        duress != confirmation -> AvoqDuressError.MISMATCH
        AvoqPinRules.isTooSimple(duress, forbidden) -> AvoqDuressError.TOO_SIMPLE
        else -> null
    }
}
''')

edit(f"{LS}/pin/PinCodeManager.kt", [
    ("hasDuressPinCode", "    suspend fun getRemainingPinCodeAttemptsNumber(): Int\n}",
     "    suspend fun getRemainingPinCodeAttemptsNumber(): Int\n\n"
     "    // Avoq: duress PIN. Creating or deleting the PIN code also deletes it.\n"
     "    fun hasDuressPinCode(): Flow<Boolean>\n\n"
     "    /** @return null when saved, else why not. */\n"
     "    suspend fun setDuressPinCode(duress: String, confirmation: String): AvoqDuressError?\n\n"
     "    suspend fun deleteDuressPinCode()\n\n"
     "    /** True only for the duress PIN (never for the real PIN). */\n"
     "    suspend fun isDuressPinCode(pinCode: String): Boolean\n}"),
])

PM = f"{LS}/pin/DefaultPinCodeManager.kt"
edit(PM, [
    ("AVOQ_DURESS_KEY_ALIAS", 'internal const val SECRET_KEY_ALIAS = "elementx.SECRET_KEY_ALIAS_PIN_CODE"\n',
     'internal const val SECRET_KEY_ALIAS = "elementx.SECRET_KEY_ALIAS_PIN_CODE"\n'
     'internal const val AVOQ_DURESS_KEY_ALIAS = "avoq.SECRET_KEY_ALIAS_DURESS_PIN_CODE"\n'),
    ("avoqDuressChanged", "    private val migrationMutex = Mutex()\n",
     "    private val migrationMutex = Mutex()\n    private val avoqDuressChanged = kotlinx.coroutines.flow.MutableStateFlow(0)\n"),
    ("deleteDuressPinCode() // Avoq: a new PIN", "        lockScreenStore.saveEncryptedPinCode(encryptedPinCode)\n",
     "        // Avoq: a new PIN resets the duress PIN. It goes before the new PIN is saved, so the app stopping in between\n"
     "        // can never leave the old duress PIN next to a new PIN.\n"
     "        deleteDuressPinCode() // Avoq: a new PIN resets the duress PIN\n"
     "        lockScreenStore.saveEncryptedPinCode(encryptedPinCode)\n"),
    ("deleteDuressPinCode() // Avoq: no PIN", "        lockScreenStore.deleteEncryptedPinCode()\n",
     "        lockScreenStore.deleteEncryptedPinCode()\n        deleteDuressPinCode() // Avoq: no PIN, no duress PIN\n"),
    ("override suspend fun isDuressPinCode", """    override suspend fun getRemainingPinCodeAttemptsNumber(): Int {
        return lockScreenStore.getRemainingPinCodeAttemptsNumber()
    }
""", """    override suspend fun getRemainingPinCodeAttemptsNumber(): Int {
        return lockScreenStore.getRemainingPinCodeAttemptsNumber()
    }

    // ---------------------------------------------------------------- Avoq: duress PIN
    private suspend fun avoqDecrypt(alias: String, encrypted: String?): ByteArray? {
        encrypted ?: return null
        return runCatching {
            val key = secretKeyRepository.getOrCreateKey(alias, false)
            encryptionDecryptionService.decrypt(key, EncryptionResult.fromBase64(encrypted))
        }.getOrNull()
    }

    override fun hasDuressPinCode(): Flow<Boolean> =
        avoqDuressChanged.map { lockScreenStore.getEncryptedDuressCode() != null }

    override suspend fun setDuressPinCode(duress: String, confirmation: String): AvoqDuressError? {
        val pinCode = avoqDecrypt(SECRET_KEY_ALIAS, lockScreenStore.getEncryptedCode()) ?: return AvoqDuressError.NO_PIN
        AvoqDuressRules.check(duress, confirmation, pinCode.size, io.element.android.appconfig.LockScreenConfig.FORBIDDEN_PIN_CODES)
            ?.let { return it }
        if (pinCode.contentEquals(duress.toByteArray())) return AvoqDuressError.SAME_AS_PIN
        val key = secretKeyRepository.getOrCreateKey(AVOQ_DURESS_KEY_ALIAS, false)
        lockScreenStore.saveEncryptedDuressCode(encryptionDecryptionService.encrypt(key, duress.toByteArray()).toBase64())
        avoqDuressChanged.value++
        return null
    }

    override suspend fun deleteDuressPinCode() {
        lockScreenStore.deleteEncryptedDuressCode()
        secretKeyRepository.deleteKey(AVOQ_DURESS_KEY_ALIAS)
        avoqDuressChanged.value++
    }

    override suspend fun isDuressPinCode(pinCode: String): Boolean {
        val duress = avoqDecrypt(AVOQ_DURESS_KEY_ALIAS, lockScreenStore.getEncryptedDuressCode()) ?: return false
        val entered = pinCode.toByteArray()
        if (!duress.contentEquals(entered)) return false
        // never the real PIN, whatever happened to the stored values
        val real = avoqDecrypt(SECRET_KEY_ALIAS, lockScreenStore.getEncryptedCode())
        return real == null || !real.contentEquals(entered)
    }
"""),
])
t = (src / PM).read_text()
if "import kotlinx.coroutines.flow.map\n" not in t:
    t = t.replace("import kotlinx.coroutines.flow.first\n", "import kotlinx.coroutines.flow.first\nimport kotlinx.coroutines.flow.map\n", 1)
(src / PM).write_text(t)

(src / LS / "pin/AvoqPanicWipe.kt").write_text('''/*
 * Avoq: panic wipe behind the duress PIN. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.features.lockscreen.impl.pin

import android.content.Context
import android.content.Intent
import dev.zacsweers.metro.AppScope
import dev.zacsweers.metro.ContributesBinding
import io.element.android.features.lockscreen.api.AvoqWipe
import io.element.android.features.logout.api.LogoutUseCase
import io.element.android.libraries.di.annotations.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.unifiedpush.android.connector.UnifiedPush

interface AvoqPanicWipe {
    /** Erases everything AVOQ keeps on this device and starts the app again on the sign-in screen. Never asks. */
    suspend fun wipe()
}

/** The steps of the wipe that touch the system, so the order can be tested without a device. */
interface AvoqWipeSteps {
    fun markPending()
    fun clearSystemTraces()
    fun unregisterPush()
    fun deleteKeys()
    fun wipeFiles()
    fun finish()
    fun restart()
}

class AndroidAvoqWipeSteps(private val context: Context) : AvoqWipeSteps {
    override fun markPending() = AvoqWipe.markPending(context)
    override fun clearSystemTraces() = AvoqWipe.clearSystemTraces(context)

    // every UnifiedPush registration of the app is withdrawn at the distributor (ntfy), which forgets the topics
    override fun unregisterPush() {
        runCatching { UnifiedPush.removeDistributor(context) }
    }

    override fun deleteKeys() = AvoqWipe.deleteKeystoreEntries()
    override fun wipeFiles() = AvoqWipe.wipeFiles(context)
    override fun finish() = AvoqWipe.finish(context)

    override fun restart() {
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)?.component
        if (launch != null) {
            context.startActivity(Intent.makeRestartActivityTask(launch).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        Runtime.getRuntime().exit(0)
    }
}

@ContributesBinding(AppScope::class)
class DefaultAvoqPanicWipe(
    @ApplicationContext private val context: Context,
    private val logoutUseCase: LogoutUseCase,
) : AvoqPanicWipe {
    override suspend fun wipe() = runWipe(AndroidAvoqWipeSteps(context)) { logoutUseCase.logoutAll(ignoreSdkError = true) }

    companion object {
        private const val LOGOUT_GRACE_MS = 2_500L

        /** Nothing in here writes to a log: neither that a wipe happened nor for whom. */
        suspend fun runWipe(steps: AvoqWipeSteps, graceMs: Long = LOGOUT_GRACE_MS, logout: suspend () -> Unit) = withContext(NonCancellable + Dispatchers.IO) {
            // 0. from here on a killed process finishes the wipe at its next start (AvoqWipe.resumeIfPending)
            steps.markPending()
            // 1. what the system shows for the app: notifications in the status bar, conversation shortcuts
            steps.clearSystemTraces()
            // 2. the push registration at the distributor, while its data is still there
            steps.unregisterPush()
            // 3. keys: every key of this app in the Android Keystore (PIN, session and database keys)
            steps.deleteKeys()
            // 4. server logout in the background while the token is still in memory (fails quietly offline)
            val logoutJob = CoroutineScope(SupervisorJob() + Dispatchers.IO).launch { runCatching { logout() } }
            // 5. every file now: databases, preferences and DataStore, session stores, media and file caches
            steps.wipeFiles()
            // 6. give an online logout a moment, then delete whatever arrived or was written meanwhile
            withTimeoutOrNull(graceMs) { logoutJob.join() }
            steps.clearSystemTraces()
            steps.wipeFiles()
            // 7. done: the marker goes, and a fresh process starts on the empty sign-in screen
            steps.finish()
            steps.restart()
        }
    }
}
''')


PU = f"{LS}/unlock/PinUnlockPresenter.kt"
edit(PU, [
    ("avoqPanicWipe: io.element", "    private val pinUnlockHelper: PinUnlockHelper,\n) : Presenter<PinUnlockState> {",
     "    private val pinUnlockHelper: PinUnlockHelper,\n"
     "    private val avoqPanicWipe: io.element.android.features.lockscreen.impl.pin.AvoqPanicWipe,\n"
     ") : Presenter<PinUnlockState> {"),
    ("Avoq: the duress PIN erases", """            if (pinEntry.isComplete()) {
                val isVerified = pinCodeManager.verifyPinCode(pinEntry.toText())""",
     """            if (pinEntry.isComplete()) {
                // Avoq: the duress PIN erases this device at once, without a question
                if (pinCodeManager.isDuressPinCode(pinEntry.toText())) {
                    avoqPanicWipe.wipe()
                    return@LaunchedEffect
                }
                val isVerified = pinCodeManager.verifyPinCode(pinEntry.toText())"""),
])

# Settings: duress PIN switch, dialog, and the biometric warning
ST = f"{LS}/settings"
edit(f"{ST}/LockScreenSettingsState.kt", [
    ("avoqDuressEnabled", "    val showToggleBiometric: Boolean,\n",
     "    val showToggleBiometric: Boolean,\n"
     "    val avoqDuressEnabled: Boolean = false,\n"
     "    val avoqShowDuressDialog: Boolean = false,\n"
     "    val avoqDuressError: String? = null,\n"),
])
edit(f"{ST}/LockScreenSettingsEvent.kt", [
    ("AvoqOpenDuress", "    data object ToggleBiometricAllowed : LockScreenSettingsEvent\n",
     "    data object ToggleBiometricAllowed : LockScreenSettingsEvent\n"
     "    data object AvoqOpenDuress : LockScreenSettingsEvent\n"
     "    data object AvoqCloseDuress : LockScreenSettingsEvent\n"
     "    data class AvoqSaveDuress(val duress: String, val confirmation: String) : LockScreenSettingsEvent\n"
     "    data object AvoqRemoveDuress : LockScreenSettingsEvent\n"),
])
SP = f"{ST}/LockScreenSettingsPresenter.kt"
edit(SP, [
    ("avoqDuressEnabled by", "        val biometricUnlock = biometricAuthenticatorManager.rememberConfirmBiometricAuthenticator()\n",
     "        val biometricUnlock = biometricAuthenticatorManager.rememberConfirmBiometricAuthenticator()\n"
     "        // Avoq: duress PIN\n"
     "        val avoqDuressEnabled by remember { pinCodeManager.hasDuressPinCode() }.collectAsState(initial = false)\n"
     "        var avoqShowDuressDialog by remember { mutableStateOf(false) }\n"
     "        var avoqDuressError by remember { mutableStateOf<String?>(null) }\n"),
    ("LockScreenSettingsEvent.AvoqSaveDuress ->", "                LockScreenSettingsEvent.OnRemovePin -> showRemovePinConfirmation = true\n",
     """                LockScreenSettingsEvent.OnRemovePin -> showRemovePinConfirmation = true
                LockScreenSettingsEvent.AvoqOpenDuress -> {
                    avoqDuressError = null
                    avoqShowDuressDialog = true
                }
                LockScreenSettingsEvent.AvoqCloseDuress -> {
                    avoqDuressError = null
                    avoqShowDuressDialog = false
                }
                is LockScreenSettingsEvent.AvoqSaveDuress -> coroutineScope.launch {
                    val error = pinCodeManager.setDuressPinCode(event.duress, event.confirmation)
                    if (error == null) {
                        // fingerprint or face unlock would skip the duress PIN: off by default once it is set
                        lockScreenStore.setIsBiometricUnlockAllowed(false)
                        avoqShowDuressDialog = false
                    }
                    avoqDuressError = error?.message
                }
                LockScreenSettingsEvent.AvoqRemoveDuress -> coroutineScope.launch {
                    pinCodeManager.deleteDuressPinCode()
                }
"""),
    ("avoqDuressEnabled = avoqDuressEnabled", "            showToggleBiometric = biometricAuthenticatorManager.isDeviceSecured,\n",
     "            showToggleBiometric = biometricAuthenticatorManager.isDeviceSecured,\n"
     "            avoqDuressEnabled = avoqDuressEnabled,\n"
     "            avoqShowDuressDialog = avoqShowDuressDialog,\n"
     "            avoqDuressError = avoqDuressError,\n"),
])
t = (src / SP).read_text()
for imp in ("import androidx.compose.runtime.setValue\n", "import androidx.compose.runtime.mutableStateOf\n", "import androidx.compose.runtime.getValue\n",
            "import androidx.compose.runtime.collectAsState\n", "import androidx.compose.runtime.remember\n"):
    if imp not in t:
        t = t.replace("import androidx.compose.runtime.Composable\n", "import androidx.compose.runtime.Composable\n" + imp, 1)
(src / SP).write_text(t)

SV = f"{ST}/LockScreenSettingsView.kt"
edit(SV, [
    ("Fingerprint and face unlock skip the duress PIN", """                    isChecked = state.isBiometricEnabled,
                    onCheckedChange = {
                        state.eventSink(LockScreenSettingsEvent.ToggleBiometricAllowed)
                    }
                )
            }""", """                    isChecked = state.isBiometricEnabled,
                    onCheckedChange = {
                        state.eventSink(LockScreenSettingsEvent.ToggleBiometricAllowed)
                    },
                    // Avoq: biometrics bypass the duress PIN
                    subtitle = if (state.avoqDuressEnabled) "Fingerprint and face unlock skip the duress PIN. Keep this off while the duress PIN is on." else null,
                )
            }
            // Avoq: duress PIN
            PreferenceDivider()
            PreferenceSwitch(
                title = "Duress PIN",
                subtitle = if (state.avoqDuressEnabled) {
                    "On. Typing it on the lock screen erases AVOQ from this device at once, without asking."
                } else {
                    "A second PIN that erases AVOQ from this device at once, without asking."
                },
                isChecked = state.avoqDuressEnabled,
                onCheckedChange = {
                    state.eventSink(if (state.avoqDuressEnabled) LockScreenSettingsEvent.AvoqRemoveDuress else LockScreenSettingsEvent.AvoqOpenDuress)
                },
            )"""),
    ("AvoqDuressDialog(state)", """    if (state.showRemovePinConfirmation) {""", """    if (state.avoqShowDuressDialog) {
        AvoqDuressDialog(state)
    }
    if (state.showRemovePinConfirmation) {"""),
])
t = (src / SV).read_text()
if "private fun AvoqDuressDialog" not in t:
    t = t.replace("@PreviewsDayNight\n@Composable\ninternal fun LockScreenSettingsViewPreview(", '''// Avoq: duress PIN entry. The PIN never leaves this dialog except to be encrypted and stored.
@Composable
private fun AvoqDuressDialog(state: LockScreenSettingsState) {
    // plain remember on purpose: the digits never enter the saved instance state the system keeps for the app
    var duress by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf("") }
    var confirmation by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf("") }
    val pinKeyboard = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.NumberPassword)
    io.element.android.libraries.designsystem.components.dialogs.ListDialog(
        title = "Duress PIN",
        subtitle = "Same number of digits as your PIN, and different from it. Typed on the lock screen, it erases all AVOQ data " +
            "on this device (chats, keys, settings) and shows the sign-in screen. Your account is not deleted. " +
            "Fingerprint and face unlock are turned off, because they would skip it.",
        submitText = "Save",
        onSubmit = { state.eventSink(LockScreenSettingsEvent.AvoqSaveDuress(duress, confirmation)) },
        onDismissRequest = { state.eventSink(LockScreenSettingsEvent.AvoqCloseDuress) },
    ) {
        item {
            io.element.android.libraries.designsystem.theme.components.TextField(
                value = duress,
                onValueChange = { duress = it.filter(Char::isDigit) },
                label = "Duress PIN",
                singleLine = true,
                keyboardOptions = pinKeyboard,
                visualTransformation = androidx.compose.ui.text.input.PasswordVisualTransformation(),
            )
        }
        item {
            io.element.android.libraries.designsystem.theme.components.TextField(
                value = confirmation,
                onValueChange = { confirmation = it.filter(Char::isDigit) },
                label = "Duress PIN again",
                singleLine = true,
                keyboardOptions = pinKeyboard,
                visualTransformation = androidx.compose.ui.text.input.PasswordVisualTransformation(),
                supportingText = state.avoqDuressError,
                validity = if (state.avoqDuressError != null) {
                    io.element.android.libraries.designsystem.theme.components.TextFieldValidity.Invalid
                } else {
                    io.element.android.libraries.designsystem.theme.components.TextFieldValidity.None
                },
            )
        }
    }
}

@PreviewsDayNight
@Composable
internal fun LockScreenSettingsViewPreview(''', 1)
    for imp in ("import androidx.compose.runtime.getValue\n", "import androidx.compose.runtime.setValue\n"):
        if imp not in t:
            t = t.replace("import androidx.compose.runtime.Composable\n", "import androidx.compose.runtime.Composable\n" + imp, 1)
    (src / SV).write_text(t)
print("duress PIN applied")

# duress tests: in-memory store, unlock presenter factory, and the duress test class
LT = "features/lockscreen/impl/src/test/kotlin/io/element/android/features/lockscreen/impl"
edit(f"{LT}/pin/storage/InMemoryLockScreenStore.kt", [
    ("avoqDuress", "    private var isBiometricUnlockAllowed = MutableStateFlow(false)\n",
     "    private var isBiometricUnlockAllowed = MutableStateFlow(false)\n    private var avoqDuress: String? = null\n\n"
     "    override suspend fun getEncryptedDuressCode(): String? = avoqDuress\n\n"
     "    override suspend fun saveEncryptedDuressCode(code: String) {\n        avoqDuress = code\n    }\n\n"
     "    override suspend fun deleteEncryptedDuressCode() {\n        avoqDuress = null\n    }\n"),
])
edit(f"{LT}/unlock/PinUnlockPresenterTest.kt", [
    ("avoqPanicWipe = avoqPanicWipe", "        pinCodeManager: PinCodeManager = aPinCodeManager()\n    ): PinUnlockPresenter {",
     "        pinCodeManager: PinCodeManager = aPinCodeManager(),\n"
     "        avoqPanicWipe: io.element.android.features.lockscreen.impl.pin.AvoqPanicWipe = io.element.android.features.lockscreen.impl.pin.FakeAvoqPanicWipe(),\n"
     "    ): PinUnlockPresenter {"),
    ("avoqPanicWipe = avoqPanicWipe,\n        )", "            pinUnlockHelper = PinUnlockHelper(biometricAuthenticatorManager, pinCodeManager),\n        )",
     "            pinUnlockHelper = PinUnlockHelper(biometricAuthenticatorManager, pinCodeManager),\n            avoqPanicWipe = avoqPanicWipe,\n        )"),
])
(src / LT / "pin/AvoqDuressTest.kt").write_text('''/*
 * Avoq: duress PIN tests. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.features.lockscreen.impl.pin

import com.google.common.truth.Truth.assertThat
import com.google.common.truth.Truth.assertWithMessage
import io.element.android.features.lockscreen.impl.biometric.FakeBiometricAuthenticatorManager
import io.element.android.features.lockscreen.impl.fixtures.aPinCodeManager
import io.element.android.features.lockscreen.impl.pin.storage.InMemoryLockScreenStore
import io.element.android.features.lockscreen.impl.unlock.PinUnlockEvent
import io.element.android.features.lockscreen.impl.unlock.PinUnlockHelper
import io.element.android.features.lockscreen.impl.unlock.PinUnlockPresenter
import io.element.android.features.logout.test.FakeLogoutUseCase
import io.element.android.libraries.architecture.AsyncData
import io.element.android.tests.testutils.test
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Test
import java.io.File
import java.nio.file.Files

class FakeAvoqPanicWipe : AvoqPanicWipe {
    var calls = 0
    override suspend fun wipe() {
        calls++
    }
}

class AvoqDuressTest {
    private val pin = "1235"
    private val forbidden = setOf("0000", "1234")

    @Test
    fun `rules - digits only, same length as the PIN, both entries equal, not trivial`() {
        assertThat(AvoqDuressRules.check("", "", 4, forbidden)).isEqualTo(AvoqDuressError.NOT_DIGITS)
        assertThat(AvoqDuressRules.check("12a4", "12a4", 4, forbidden)).isEqualTo(AvoqDuressError.NOT_DIGITS)
        assertThat(AvoqDuressRules.check("123", "123", 4, forbidden)).isEqualTo(AvoqDuressError.WRONG_LENGTH)
        assertThat(AvoqDuressRules.check("123456", "123456", 4, forbidden)).isEqualTo(AvoqDuressError.WRONG_LENGTH)
        assertThat(AvoqDuressRules.check("9731", "9730", 4, forbidden)).isEqualTo(AvoqDuressError.MISMATCH)
        assertThat(AvoqDuressRules.check("1234", "1234", 4, forbidden)).isEqualTo(AvoqDuressError.TOO_SIMPLE)
        assertThat(AvoqDuressRules.check("7777", "7777", 4, forbidden)).isEqualTo(AvoqDuressError.TOO_SIMPLE)
        assertThat(AvoqDuressRules.check("2345", "2345", 4, forbidden)).isEqualTo(AvoqDuressError.TOO_SIMPLE)
        assertThat(AvoqDuressRules.check("9876", "9876", 4, forbidden)).isEqualTo(AvoqDuressError.TOO_SIMPLE)
        assertThat(AvoqDuressRules.check("9731", "9731", 4, forbidden)).isNull()
        assertThat(AvoqDuressRules.check("1221", "1221", 4, forbidden)).isNull()
    }

    @Test
    fun `pin rules - repeated digits and runs up or down are too simple, other patterns are not`() {
        val sixDigits = setOf("000000", "123456", "111111", "654321")
        listOf("222222", "999999", "234567", "345678", "987654", "876543", "012345").forEach {
            assertWithMessage(it).that(AvoqPinRules.isTooSimple(it, sixDigits)).isTrue()
        }
        listOf("123321", "445544", "121212", "135790", "246813", "902468", "112233").forEach {
            assertWithMessage(it).that(AvoqPinRules.isTooSimple(it, sixDigits)).isFalse()
        }
        assertThat(AvoqPinRules.isTooSimple("123456", emptySet())).isTrue()
        assertThat(AvoqPinRules.isTooSimple("", emptySet())).isTrue()
        assertThat(AvoqPinRules.isAsciiDigits("135790")).isTrue()
        assertThat(AvoqPinRules.isAsciiDigits("\\u0661\\u0663\\u0665\\u0667\\u0669\\u0660")).isFalse()
        assertThat(AvoqDuressRules.check("\\u0661\\u0663\\u0665\\u0667", "\\u0661\\u0663\\u0665\\u0667", 4, forbidden)).isEqualTo(AvoqDuressError.NOT_DIGITS)
    }

    @Test
    fun `manager - a new PIN removes the duress PIN before it is saved`() = runTest {
        val store = InMemoryLockScreenStore()
        val manager = aPinCodeManager(lockScreenStore = store).apply {
            createPinCode(pin)
            setDuressPinCode("9731", "9731")
        }
        val order = mutableListOf<String>()
        val recording = object : io.element.android.features.lockscreen.impl.storage.LockScreenStore by store {
            override suspend fun saveEncryptedPinCode(pinCode: String) {
                order += "pin:" + (store.getEncryptedDuressCode() == null)
                store.saveEncryptedPinCode(pinCode)
            }
        }
        val second = aPinCodeManager(lockScreenStore = recording)
        second.createPinCode("4592")
        // when the new PIN is written the duress PIN is already gone
        assertThat(order).containsExactly("pin:true")
        assertThat(manager.isDuressPinCode("9731")).isFalse()
    }

    @Test
    fun `manager - duress is stored only when different from the PIN and is recognised only for itself`() = runTest {
        val manager = aPinCodeManager().apply { createPinCode(pin) }
        assertThat(manager.hasDuressPinCode().first()).isFalse()
        assertThat(manager.setDuressPinCode(pin, pin)).isEqualTo(AvoqDuressError.SAME_AS_PIN)
        assertThat(manager.setDuressPinCode("97315", "97315")).isEqualTo(AvoqDuressError.WRONG_LENGTH)
        assertThat(manager.hasDuressPinCode().first()).isFalse()
        assertThat(manager.setDuressPinCode("9731", "9731")).isNull()
        assertThat(manager.hasDuressPinCode().first()).isTrue()
        assertThat(manager.isDuressPinCode("9731")).isTrue()
        assertThat(manager.isDuressPinCode(pin)).isFalse()
        assertThat(manager.isDuressPinCode("1111")).isFalse()
        // the duress PIN is not the PIN: it never unlocks
        assertThat(manager.verifyPinCode("9731")).isFalse()
    }

    @Test
    fun `manager - without a PIN there is no duress PIN, and a new or removed PIN clears it`() = runTest {
        val manager = aPinCodeManager()
        assertThat(manager.setDuressPinCode("9731", "9731")).isEqualTo(AvoqDuressError.NO_PIN)
        manager.createPinCode(pin)
        assertThat(manager.setDuressPinCode("9731", "9731")).isNull()
        manager.createPinCode("4592")
        assertThat(manager.hasDuressPinCode().first()).isFalse()
        assertThat(manager.isDuressPinCode("9731")).isFalse()
        assertThat(manager.setDuressPinCode("9731", "9731")).isNull()
        manager.deletePinCode()
        assertThat(manager.hasDuressPinCode().first()).isFalse()
        assertThat(manager.isDuressPinCode("9731")).isFalse()
    }

    private suspend fun TestScope.createPinUnlockPresenter(manager: PinCodeManager, wipe: AvoqPanicWipe): PinUnlockPresenter {
        val biometric = FakeBiometricAuthenticatorManager()
        return PinUnlockPresenter(
            forDeviceUnlock = false,
            pinCodeManager = manager,
            biometricAuthenticatorManager = biometric,
            logoutUseCase = FakeLogoutUseCase(logoutLambda = {}),
            coroutineScope = this,
            pinUnlockHelper = PinUnlockHelper(biometric, manager),
            avoqPanicWipe = wipe,
        )
    }

    @Test
    fun `unlock - the duress PIN wipes at once, without unlocking or counting a wrong attempt`() = runTest {
        val manager = aPinCodeManager(lockScreenStore = InMemoryLockScreenStore()).apply {
            createPinCode(pin)
            setDuressPinCode("9731", "9731")
        }
        val wipe = FakeAvoqPanicWipe()
        createPinUnlockPresenter(manager, wipe).test {
            val ready = awaitItemMatching { it.pinEntry is AsyncData.Success }
            ready.eventSink(PinUnlockEvent.OnPinEntryChanged("9731"))
            advanceUntilIdle()
            assertThat(wipe.calls).isEqualTo(1)
            cancelAndIgnoreRemainingEvents()
        }
        assertThat(manager.getRemainingPinCodeAttemptsNumber()).isEqualTo(3)
    }

    @Test
    fun `unlock - the real PIN unlocks and a wrong PIN counts, neither wipes`() = runTest {
        val manager = aPinCodeManager().apply {
            createPinCode(pin)
            setDuressPinCode("9731", "9731")
        }
        val wipe = FakeAvoqPanicWipe()
        createPinUnlockPresenter(manager, wipe).test {
            val ready = awaitItemMatching { it.pinEntry is AsyncData.Success }
            ready.eventSink(PinUnlockEvent.OnPinEntryChanged("1111"))
            advanceUntilIdle()
            assertThat(manager.getRemainingPinCodeAttemptsNumber()).isEqualTo(2)
            ready.eventSink(PinUnlockEvent.OnPinEntryChanged(pin))
            advanceUntilIdle()
            cancelAndIgnoreRemainingEvents()
        }
        assertThat(wipe.calls).isEqualTo(0)
        assertThat(manager.getRemainingPinCodeAttemptsNumber()).isEqualTo(3)
    }

    @Test
    fun `wipe - every file and folder goes except the lib link`() {
        val root = Files.createTempDirectory("avoq-wipe").toFile()
        File(root, "databases").mkdirs()
        File(root, "databases/session.db").writeText("x")
        File(root, "shared_prefs/a.xml").apply { parentFile!!.mkdirs(); writeText("x") }
        File(root, "files/datastore/pin_code_store.preferences_pb").apply { parentFile!!.mkdirs(); writeText("x") }
        File(root, "cache/image_cache/1").apply { parentFile!!.mkdirs(); writeText("x") }
        File(root, "lib").mkdirs()
        io.element.android.features.lockscreen.api.AvoqWipe.wipeFolder(root)
        assertThat(root.list()!!.toList()).containsExactly("lib")
        root.deleteRecursively()
    }
}

private suspend fun <T> app.cash.turbine.ReceiveTurbine<T>.awaitItemMatching(predicate: (T) -> Boolean): T {
    while (true) {
        val item = awaitItem()
        if (predicate(item)) return item
    }
}
''')
print("duress tests written")

# ================================================================ follow-up edits: wipe, notifications, ISO media, push endpoint
# Everything below is applied on top of the phases above, on a fresh checkout as well as on one patched earlier
# (each edit has its own marker). Kotlin sources that are whole files live in clients/android/kotlin/.
import shutil

KOTLIN = pathlib.Path(__file__).resolve().parent / "kotlin"


def place(name, rel_dir):
    target = src / rel_dir
    target.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(KOTLIN / name, target / name)


def add_import(rel, imp, after):
    q = src / rel
    t = q.read_text()
    if imp not in t:
        assert after in t, f"{rel}: import anchor not found: {after!r}"
        q.write_text(t.replace(after, after + imp, 1))


# ---------------------------------------------------------------- media: the bytes decide first, video is never sent raw
place("AvoqIsoMediaCleaner.kt", MU)
MU_TEST = "libraries/mediaupload/impl/src/test/kotlin/io/element/android/libraries/mediaupload/impl"
place("AvoqIsoMediaCleanerTest.kt", MU_TEST)
place("AvoqMediaGateTest.kt", MU_TEST)
place("AvoqUploadCleanup.kt", "libraries/mediaupload/api/src/main/kotlin/io/element/android/libraries/mediaupload/api")

edit(PRE, [
    # 1. sniff() runs on the bytes before the declared type is looked at
    ("val avoqIsImage = ", """            // Avoq: an image by its bytes (whatever its name or declared type) is replaced by a clean copy first
            val avoqClean = if (resolvedMimeType == MimeTypes.Svg || resolvedMimeType.isMimeTypeVideo() || resolvedMimeType.isMimeTypeAudio()) {
                null
            } else {
                val head = contentResolver.openInputStream(uri)?.use { input ->
                    val bytes = ByteArray(AvoqImageSanitizer.HEAD_BYTES)
                    val n = input.read(bytes)
                    if (n > 0) bytes.copyOf(n) else ByteArray(0)
                } ?: ByteArray(0)
                when {
                    AvoqImageSanitizer.sniff(head) != null -> {
                        val original = copyToTmpFile(uri)
                        try {
                            AvoqImageSanitizer.clean(original, File(baseTmpFileDir, "avoq-" + UUID.randomUUID()), resolvedMimeType.isMimeTypeImage())
                        } finally {
                            original.delete()
                        }
                    }
                    // declared as an image, but no image format we can clean: refused rather than sent as it is
                    resolvedMimeType.isMimeTypeImage() -> throw AvoqImageRefusedException("declared image with unknown bytes")
                    else -> null
                }
            }
""", """            // Avoq: the bytes decide first, whatever the name or the declared type says (a photo renamed to .mp4, .mp3
            // or .dat is still a photo and is cleaned as one); only then is the declared type used to choose how the
            // clean file is sent
            val avoqHead = contentResolver.openInputStream(uri)?.use { input ->
                val bytes = ByteArray(AvoqImageSanitizer.HEAD_BYTES)
                val n = input.read(bytes)
                if (n > 0) bytes.copyOf(n) else ByteArray(0)
            } ?: ByteArray(0)
            val avoqIsImage = AvoqImageSanitizer.sniff(avoqHead) != null
            val avoqIsIso = !avoqIsImage && AvoqIsoMediaCleaner.looksLikeIsoMedia(avoqHead)
            val avoqIsOtherVideo = !avoqIsImage && !avoqIsIso && AvoqIsoMediaCleaner.sniffOtherVideo(avoqHead)
            val avoqClean = when {
                avoqIsImage -> {
                    val original = avoqCopyRaw(uri)
                    try {
                        AvoqImageSanitizer.clean(original, File(baseTmpFileDir, "avoq-" + UUID.randomUUID()), true)
                    } finally {
                        original.delete()
                    }
                }
                // declared as an image, but no image format we can clean: refused rather than sent as it is
                resolvedMimeType.isMimeTypeImage() && resolvedMimeType != MimeTypes.Svg -> throw AvoqImageRefusedException("declared image with unknown bytes")
                else -> null
            }
"""),
    # 2. MP4 / QuickTime not declared as video is cleaned in place; another video container is transcoded or refused
    ("avoqIsIso && !resolvedMimeType.isMimeTypeVideo()", """                resolvedMimeType == MimeTypes.Svg -> processSvgImage(uri, resolvedMimeType)""",
     """                // Avoq: MP4 / QuickTime that is sent as a file or as audio is cleaned in place
                avoqIsIso && !resolvedMimeType.isMimeTypeVideo() -> avoqCleanIso(uri)
                // Avoq: any other video container goes through the transcoder (it writes a clean MP4) or is refused
                avoqIsOtherVideo && !resolvedMimeType.isMimeTypeVideo() -> processVideo(uri, MimeTypes.Mp4, mediaOptimizationConfig.videoCompressionPreset)
                resolvedMimeType == MimeTypes.Svg -> processSvgImage(uri, resolvedMimeType)"""),
    # 3. a video that cannot be transcoded is cleaned in place or refused: the original is never sent as it is
    ("return avoqCleanIso(uri)", """            Timber.d("Could not transcode video ${uri.path.orEmpty().hash()}, sending original file as plain file")
            // If the video could not be compressed, just use the original one, but send it as a file
            return processFile(uri, MimeTypes.OctetStream)""",
     """            // Avoq: the original is never sent as it is. An MP4 / QuickTime file is cleaned in place (location, device
            // and time removed, data tracks dropped); anything that cannot be cleaned with certainty is refused.
            Timber.d("Could not transcode video ${uri.path.orEmpty().hash()}, cleaning the original instead")
            return avoqCleanIso(uri)"""),
    # 3b. the transcoded file goes through the same cleaner: the muxer writes the moment of sending and its own handler names
    ("Avoq: the transcoder already drops", """        if (resultFile != null) {
            val thumbnailInfo = thumbnailFactory.createVideoThumbnail(resultFile)""",
     """        if (resultFile != null) {
            // Avoq: the transcoder already drops the metadata of the original; the cleaner then zeroes the times and
            // names the muxer wrote itself. If it refuses the file, the transcoded file is sent as it is.
            try {
                withContext(coroutineDispatchers.io) { AvoqIsoMediaCleaner.clean(resultFile) }
            } catch (e: java.io.IOException) {
                Timber.d("Transcoded video left as written by the transcoder")
            }
            val thumbnailInfo = thumbnailFactory.createVideoThumbnail(resultFile)"""),
    # 4. cleaned video is sent as video.mp4 / video.mov / audio.m4a, never under the name of the original
    ("result.avoqName(", "            result.postProcess(uri, avoqClean?.file?.name)\n",
     "            result.postProcess(uri, avoqClean?.file?.name ?: result.avoqName())\n"),
    ("AVOQ_RAW_PREFIX = ", "        private val notCompressibleImageTypes = listOf(MimeTypes.Gif, MimeTypes.WebP)\n",
     "        private val notCompressibleImageTypes = listOf(MimeTypes.Gif, MimeTypes.WebP)\n\n"
     "        // Avoq: a copy that still carries the original metadata has this prefix while it is being cleaned\n"
     "        private const val AVOQ_RAW_PREFIX = \"avoq-raw-\"\n"),
    ("startsWith(AVOQ_RAW_PREFIX)", '    private val baseTmpFileDir = File(cacheDir, "uploads")\n',
     '    private val baseTmpFileDir = File(cacheDir, "uploads")\n\n'
     "    init {\n"
     "        // Avoq: a raw copy left behind by a killed process may still hold the original metadata: it goes at once\n"
     "        baseTmpFileDir.listFiles { f -> f.name.startsWith(AVOQ_RAW_PREFIX) }?.forEach { it.delete() }\n"
     "    }\n"),
    ("private suspend fun avoqCleanIso", "    private suspend fun processFile(uri: Uri, mimeType: String): MediaUploadInfo {\n",
     """    // ---------------------------------------------------------------- Avoq
    private suspend fun avoqCopyRaw(uri: Uri): File = withContext(coroutineDispatchers.io) {
        baseTmpFileDir.mkdirs()
        val raw = File(baseTmpFileDir, AVOQ_RAW_PREFIX + UUID.randomUUID())
        (contentResolver.openInputStream(uri) ?: error("Could not copy the contents of the file to a temporary file")).use { input ->
            raw.outputStream().use { input.copyTo(it) }
        }
        raw
    }

    /** A copy of an MP4 / QuickTime file without metadata, named video.mp4 / video.mov / audio.m4a, or a refusal. */
    private suspend fun avoqCleanIso(uri: Uri): MediaUploadInfo {
        val raw = avoqCopyRaw(uri)
        val clean = try {
            withContext(coroutineDispatchers.io) { AvoqIsoMediaCleaner.clean(raw) }
        } catch (e: AvoqImageRefusedException) {
            raw.delete()
            throw e
        } catch (e: java.io.IOException) {
            raw.delete()
            throw AvoqImageRefusedException("video cannot be cleaned: ${e.javaClass.simpleName}")
        }
        val folder = File(baseTmpFileDir, "avoq-" + UUID.randomUUID()).apply { mkdirs() }
        val file = File(folder, clean.fileName)
        if (!raw.renameTo(file)) {
            raw.delete()
            throw AvoqImageRefusedException("the cleaned file could not be stored")
        }
        return MediaUploadInfo.AnyFile(file, FileInfo(mimetype = clean.mimeType, size = file.length(), thumbnailInfo = null, thumbnailSource = null))
    }

    /** The name a cleaned video or audio file is sent under; null when the file keeps its own name. */
    private fun MediaUploadInfo.avoqName(): String? = when {
        this is MediaUploadInfo.Video -> "video.mp4"
        file.parentFile?.name?.startsWith("avoq-") == true -> file.name
        else -> null
    }

    private suspend fun processFile(uri: Uri, mimeType: String): MediaUploadInfo {
"""),
])

# avatars and icons: the prepared copy and its folder are removed as soon as the bytes are read
for rel in (
    "features/preferences/impl/src/main/kotlin/io/element/android/features/preferences/impl/user/editprofile/EditUserProfilePresenter.kt",
    "features/roomdetailsedit/impl/src/main/kotlin/io/element/android/features/roomdetailsedit/impl/RoomDetailsEditPresenter.kt",
    "features/createroom/impl/src/main/kotlin/io/element/android/features/createroom/impl/configureroom/ConfigureRoomPresenter.kt",
):
    edit(rel, [("preprocessed.avoqReadBytesAndDelete()", "preprocessed.file.readBytes()", "preprocessed.avoqReadBytesAndDelete() /* Avoq: no copy stays in the cache */")])
    add_import(rel, "import io.element.android.libraries.mediaupload.api.avoqReadBytesAndDelete\n", "import io.element.android.libraries.mediaupload.api.MediaPreProcessor\n")
# test seam: the transcoder never finishes under Robolectric, so the tests replace it with one that fails
edit(f"{MU}/VideoCompressor.kt", [
    ("open class VideoCompressor", "class VideoCompressor(", "open class VideoCompressor( // Avoq: open for tests"),
    ("open fun compress", "    fun compress(uri: Uri, videoCompressionPreset: VideoCompressionPreset)", "    open fun compress(uri: Uri, videoCompressionPreset: VideoCompressionPreset)"),
])
print("media: bytes first, video cleaned or refused, avatar copies removed")

# ---------------------------------------------------------------- application: interrupted wipe finished first, every window secured
edit("app/src/main/kotlin/io/element/android/x/ElementXApplication.kt", [
    ("AvoqWipe.resumeIfPending", "    @OptIn(ExperimentalMaterial3Api::class)\n    override fun onCreate() {",
     "    // Avoq: before anything else of the app runs, a panic wipe that was interrupted is finished, and every window\n"
     "    // of the app is secured before its first frame (FLAG_SECURE read synchronously, for every activity)\n"
     "    override fun attachBaseContext(base: android.content.Context) {\n"
     "        super.attachBaseContext(base)\n"
     "        io.element.android.features.lockscreen.api.AvoqWipe.resumeIfPending(this)\n"
     "        io.element.android.features.lockscreen.api.AvoqScreenSecurity.install(this)\n"
     "    }\n\n"
     "    @OptIn(ExperimentalMaterial3Api::class)\n    override fun onCreate() {"),
])
edit("features/lockscreen/impl/build.gradle.kts", [
    ("libs.unifiedpush", "    implementation(libs.androidx.biometric)\n",
     "    implementation(libs.androidx.biometric)\n    implementation(libs.unifiedpush) // Avoq: the panic wipe withdraws the push registration\n"),
])
# the duress dialog of a checkout patched earlier: the PIN never enters the saved instance state
q = src / SV
t = q.read_text()
t = t.replace("androidx.compose.runtime.saveable.rememberSaveable { androidx.compose.runtime.mutableStateOf(\"\") }",
              "androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(\"\") }")
assert "rememberSaveable" not in t[t.index("private fun AvoqDuressDialog"):t.index("internal fun LockScreenSettingsViewPreview(")]
q.write_text(t)
# nothing in the wipe or in the sign-out it starts writes who was signed out
edit("features/logout/impl/src/main/kotlin/io/element/android/features/logout/impl/DefaultLogoutUseCase.kt", [
    ("Logging out a session", 'Timber.d("Logging out sessionId: $sessionId")', 'Timber.d("Logging out a session") // Avoq: no account id in the log'),
    ("Failed to get or restore the client of a session", 'Timber.e(error, "Failed to get or restore MatrixClient for sessionId: $sessionId")',
     'Timber.e("Failed to get or restore the client of a session") // Avoq: no account id in the log'),
])
wipe_source = (src / LS / "pin/AvoqPanicWipe.kt").read_text() + (src / LOCK_API / "AvoqScreenSecurity.kt").read_text()
assert "Timber" not in wipe_source and "Log." not in wipe_source, "the wipe must not log"
place("AvoqWipeTest.kt", LT + "/pin")
print("wipe: marker and resume, system traces, push registration, no logging; windows secured synchronously")

# ---------------------------------------------------------------- notifications: no content while hidden (default)
PUSH_N = "libraries/push/impl/src/main/kotlin/io/element/android/libraries/push/impl/notifications"
place("AvoqNotificationRedaction.kt", PUSH_N)
place("AvoqNotificationRedactionTest.kt", "libraries/push/impl/src/test/kotlin/io/element/android/libraries/push/impl/notifications")
edit(f"{PUSH_N}/NotificationRenderer.kt", [
    ("private suspend fun avoqRender(", """    suspend fun render(
        currentUser: MatrixUser,
        useCompleteNotificationFormat: Boolean,
        eventsToProcess: List<NotifiableEvent>,
        imageLoader: ImageLoader,
    ) {""", """    // Avoq: "Hide notification content" (on by default). Sender, chat name, text, picture and avatars are replaced
    // before any notification is built, so the shade and the heads-up banner say only that something arrived.
    suspend fun render(
        currentUser: MatrixUser,
        useCompleteNotificationFormat: Boolean,
        eventsToProcess: List<NotifiableEvent>,
        imageLoader: ImageLoader,
    ) {
        val hidden = io.element.android.features.lockscreen.api.AvoqNotificationPrivacy.hidden
        avoqRender(
            currentUser = AvoqNotificationRedaction.redact(currentUser, hidden),
            useCompleteNotificationFormat = useCompleteNotificationFormat,
            eventsToProcess = AvoqNotificationRedaction.redactAll(eventsToProcess, hidden),
            imageLoader = imageLoader,
        )
    }

    private suspend fun avoqRender(
        currentUser: MatrixUser,
        useCompleteNotificationFormat: Boolean,
        eventsToProcess: List<NotifiableEvent>,
        imageLoader: ImageLoader,
    ) {"""),
])
edit(f"{PUSH_N}/factories/NotificationCreator.kt", [
    ("AvoqNotificationPrivacy.hidden", "if (threadId == null && !roomInfo.showSessionId) {",
     "if (threadId == null && !roomInfo.showSessionId && !io.element.android.features.lockscreen.api.AvoqNotificationPrivacy.hidden) { // Avoq: no conversation shortcut while content is hidden"),
])
edit(f"{PUSH_N}/conversations/DefaultNotificationConversationService.kt", [
    ("AvoqNotificationPrivacy.hidden", "        val client = matrixClientProvider.getOrRestore(sessionId).getOrNull() ?: return\n",
     "        // Avoq: a conversation shortcut carries the chat name and avatar to the launcher: none while content is hidden\n"
     "        if (io.element.android.features.lockscreen.api.AvoqNotificationPrivacy.hidden) return\n"
     "        val client = matrixClientProvider.getOrRestore(sessionId).getOrNull() ?: return\n"),
])
edit(ROOT_VIEW, [
    ("Hide notification content", """            onClick = { io.element.android.features.lockscreen.api.AvoqScreenSecurity.setBlockScreenshots(avoqContext, !avoqBlock) },
        )
""", """            onClick = { io.element.android.features.lockscreen.api.AvoqScreenSecurity.setBlockScreenshots(avoqContext, !avoqBlock) },
        )
        // Avoq: notifications without sender, chat name and text by default
        val avoqHideNotifications by io.element.android.features.lockscreen.api.AvoqNotificationPrivacy.hideContent(avoqContext).collectAsState()
        ListItem(
            content = { Text("Hide notification content") },
            supportingContent = { Text("Notifications say only that something arrived: no sender, no chat name, no text.") },
            leadingContent = ListItemContent.Icon(IconSource.Vector(CompoundIcons.NotificationsOff())),
            trailingContent = ListItemContent.Switch(checked = avoqHideNotifications),
            onClick = { io.element.android.features.lockscreen.api.AvoqNotificationPrivacy.setHideContent(avoqContext, !avoqHideNotifications) },
        )
"""),
])
# upstream notification tests check sender, text and the conversation shortcut: they run with the content shown, and one
# more test checks that no shortcut id is attached while it is hidden
PUSH_T = "libraries/push/impl/src/test/kotlin/io/element/android/libraries/push/impl/notifications"
AVOQ_SHOWN = """
    // Avoq: the upstream tests below look at full notifications; "Hide notification content" is switched off for them
    @org.junit.Before
    fun avoqShowContent() {
        io.element.android.features.lockscreen.api.AvoqNotificationPrivacy.overrideForTests(hide = false)
    }

    @org.junit.After
    fun avoqHideContentAgain() {
        io.element.android.features.lockscreen.api.AvoqNotificationPrivacy.overrideForTests(hide = true)
    }
"""
AVOQ_HIDDEN_TEST = """
    @Test
    fun `avoq - while notification content is hidden a room notification is not tied to a conversation shortcut`() = runTest {
        io.element.android.features.lockscreen.api.AvoqNotificationPrivacy.overrideForTests(hide = true)
        val result = createNotificationCreator().createRoomNotification(
            events = listOf(aNotifiableMessageEvent(body = "A message")),
            showSessionId = false,
        )
        assertThat(NotificationCompat.getShortcutId(result)).isNull()
    }
"""
for name, extra in (
    ("factories/DefaultNotificationCreatorTest", AVOQ_HIDDEN_TEST),
    ("DefaultBaseRoomGroupMessageCreatorTest", ""),
    ("DefaultNotificationDrawerManagerTest", ""),
    ("conversations/DefaultNotificationConversationServiceTest", ""),
):
    q = src / f"{PUSH_T}/{name}.kt"
    t = q.read_text()
    if "avoqShowContent" in t:
        continue
    brace = t.index("{", t.index("class " + name.split("/")[-1]))
    q.write_text(t[:brace + 1] + AVOQ_SHOWN + extra + t[brace + 1:])
print("notifications: content hidden by default, with a switch")

# ---------------------------------------------------------------- push: https, default port, our host; stored endpoints checked again
place("AvoqPushEndpoint.kt", UP)
place("AvoqPushEndpointTest.kt", "libraries/pushproviders/unifiedpush/src/test/kotlin/io/element/android/libraries/pushproviders/unifiedpush")
edit(f"{UP}/VectorUnifiedPushMessagingReceiver.kt", [
    ("AvoqPushEndpoint.isAllowed", """            val avoqPushHost = java.net.URI(UnifiedPushConfig.DEFAULT_PUSH_GATEWAY_HTTP_URL).host
            val endpointHost = runCatching { java.net.URI(endpoint.url).host }.getOrNull()
            if (endpointHost == null || !endpointHost.equals(avoqPushHost, ignoreCase = true)) {""",
     """            // https, the default port, exactly our host, no user info (AvoqPushEndpoint)
            val avoqPushHost = AvoqPushEndpoint.host
            if (!AvoqPushEndpoint.isAllowed(endpoint.url)) {"""),
])
edit(f"{UP}/UnifiedPushProvider.kt", [
    ("AvoqPushEndpoint.isAllowed", """        val clientSecret = pushClientSecret.getSecretForUser(matrixClient.sessionId)
        return registerUnifiedPushUseCase.execute(distributor, clientSecret, matrixClient.sessionId)""",
     """        val clientSecret = pushClientSecret.getSecretForUser(matrixClient.sessionId)
        // Avoq: this runs at every start of the app. An endpoint stored earlier that is not on our push server (an older
        // version accepted any host, or plain http) is withdrawn from the homeserver and from the distributor before a
        // new registration is asked for. While that fails (offline), nothing new is registered and it is tried again.
        val avoqStored = unifiedPushStore.getEndpoint(clientSecret)
        if (avoqStored != null && !AvoqPushEndpoint.isAllowed(avoqStored)) {
            unRegisterUnifiedPushUseCase.unregister(matrixClient, clientSecret).onFailure { return Result.failure(it) }
        }
        return registerUnifiedPushUseCase.execute(distributor, clientSecret, matrixClient.sessionId)"""),
])
edit("libraries/pushproviders/unifiedpush/src/test/kotlin/io/element/android/libraries/pushproviders/unifiedpush/FakeUnifiedPushStore.kt", [
    ("Avoq: registerWith reads", "    private val getEndpointResult: (String) -> String? = { lambdaError() },",
     "    private val getEndpointResult: (String) -> String? = { null }, // Avoq: registerWith reads the stored endpoint at every start"),
])
if True:
    rtt = (src / RT).read_text()
    if "cleartext or another port" not in rtt:
        extra = '''
    @Test
    fun `onNewEndpoint, our host over cleartext or another port is refused as well`() = runTest {
        // Avoq: the host alone is not enough: https and the default port
        val context = InstrumentationRegistry.getInstrumentation().context
        val host = AvoqPushEndpoint.host
        for (endpoint in listOf("http://$host/upAnEndpoint01", "https://$host:8443/upAnEndpoint01", "https://$host@evil.example/upAnEndpoint01")) {
            val endpointRegistrationHandler = EndpointRegistrationHandler()
            val vectorUnifiedPushMessagingReceiver = createVectorUnifiedPushMessagingReceiver(
                unifiedPushStore = FakeUnifiedPushStore(),
                unifiedPushGatewayResolver = FakeUnifiedPushGatewayResolver(getGatewayResult = { error("must not be contacted") }),
                unifiedPushGatewayUrlResolver = FakeUnifiedPushGatewayUrlResolver(resolveResult = { _, _ -> error("must not resolve") }),
                endpointRegistrationHandler = endpointRegistrationHandler,
                unifiedPushNewGatewayHandler = FakeUnifiedPushNewGatewayHandler(handleResult = { _, _, _ -> error("must not register") }),
            )
            endpointRegistrationHandler.state.test {
                vectorUnifiedPushMessagingReceiver.onNewEndpoint(context, aPushEndpoint(endpoint), A_SECRET)
                advanceUntilIdle()
                assertThat(awaitItem().result.isFailure).isTrue()
            }
        }
    }

    @Test
    fun `onNewEndpoint run the expected tasks`() = runTest {'''
        assert "\n    @Test\n    fun `onNewEndpoint run the expected tasks`() = runTest {" in rtt
        rtt = rtt.replace("\n    @Test\n    fun `onNewEndpoint run the expected tasks`() = runTest {", extra, 1)
        (src / RT).write_text(rtt)
print("push: strict endpoint check, stored endpoints checked at start")

# ---------------------------------------------------------------- keyboard: every Compose text field is incognito
DS_THEME = "libraries/designsystem/src/main/kotlin/io/element/android/libraries/designsystem/theme"
place("AvoqIncognitoInput.kt", DS_THEME)
place("AvoqIncognitoInputTest.kt", "libraries/designsystem/src/test/kotlin/io/element/android/libraries/designsystem/theme")
edit(f"{DS_THEME}/ElementThemeApp.kt", [
    ("AvoqIncognitoInput(content)", "            content = content,\n",
     "            content = { AvoqIncognitoInput(content) }, // Avoq: incognito keyboard for every Compose text field below\n"),
])
print("keyboard: Compose text fields incognito")

# ================================================================ follow-up edits: transcoded video, SVG, file names, wipe restart
# Applied after everything above, on a fresh checkout and on one patched earlier (each edit has its own marker).
place("AvoqSvg.kt", MU)

edit(PRE, [
    # a transcoded file the cleaner refuses is never sent; the transcoder output is deleted and the video refused
    ("transcoded video cannot be checked", """            // names the muxer wrote itself. If it refuses the file, the transcoded file is sent as it is.
            try {
                withContext(coroutineDispatchers.io) { AvoqIsoMediaCleaner.clean(resultFile) }
            } catch (e: java.io.IOException) {
                Timber.d("Transcoded video left as written by the transcoder")
            }""", """            // names the muxer wrote itself. A transcoded file the cleaner refuses is never sent: it is deleted and the
            // video is refused.
            try {
                withContext(coroutineDispatchers.io) { AvoqIsoMediaCleaner.clean(resultFile) }
            } catch (e: java.io.IOException) {
                resultFile.delete()
                throw AvoqImageRefusedException("transcoded video cannot be checked")
            }"""),
    # SVG is refused, by name, declared type or content (first 1024 bytes), unless the bytes are a real picture
    ("val avoqIsSvg = ", "            val avoqIsOtherVideo = !avoqIsImage && !avoqIsIso && AvoqIsoMediaCleaner.sniffOtherVideo(avoqHead)\n",
     "            val avoqIsOtherVideo = !avoqIsImage && !avoqIsIso && AvoqIsoMediaCleaner.sniffOtherVideo(avoqHead)\n"
     "            val avoqIsSvg = !avoqIsImage && !avoqIsIso && AvoqSvg.looksLikeSvg(context.getFileName(uri).orEmpty(), resolvedMimeType, avoqSvgHead(uri))\n"),
    ("avoqIsSvg -> throw", "                // declared as an image, but no image format we can clean: refused rather than sent as it is\n",
     "                // Avoq: SVG is text that can carry the author, file paths and embedded photos: refused, like on the web\n"
     "                avoqIsSvg -> throw AvoqImageRefusedException(\"SVG is not sent\")\n"
     "                // declared as an image, but no image format we can clean: refused rather than sent as it is\n"),
    # every file gets a neutral name (audio.<ext>, file.<ext>), never the name it had on the device
    ("result.avoqName(uri)", "result.postProcess(uri, avoqClean?.file?.name ?: result.avoqName())\n",
     "result.postProcess(uri, avoqClean?.file?.name ?: result.avoqName(uri))\n"),
    ("Avoq: every file is sent under a neutral name", """    /** The name a cleaned video or audio file is sent under; null when the file keeps its own name. */
    private fun MediaUploadInfo.avoqName(): String? = when {
        this is MediaUploadInfo.Video -> "video.mp4"
        file.parentFile?.name?.startsWith("avoq-") == true -> file.name
        else -> null
    }
""", """    /**
     * Avoq: every file is sent under a neutral name, never the name it had on the device (camera and recorder names
     * carry the date and time, document names often more). Only the extension of the original is kept. The content
     * of audio files and documents is not cleaned.
     */
    private fun MediaUploadInfo.avoqName(uri: Uri): String? = when {
        this is MediaUploadInfo.Video -> "video.mp4"
        file.parentFile?.name?.startsWith("avoq-") == true -> file.name
        this is MediaUploadInfo.VoiceMessage -> null
        this is MediaUploadInfo.Audio -> "audio" + avoqExtension(uri)
        else -> "file" + avoqExtension(uri)
    }

    private fun avoqExtension(uri: Uri): String {
        val ext = context.getFileName(uri)?.substringAfterLast('.', "")?.lowercase().orEmpty()
        return if (AVOQ_EXTENSION.matches(ext)) ".$ext" else ""
    }

    private suspend fun avoqSvgHead(uri: Uri): ByteArray = withContext(coroutineDispatchers.io) {
        contentResolver.openInputStream(uri)?.use { input ->
            val bytes = ByteArray(AvoqSvg.HEAD_BYTES)
            var n = 0
            while (n < bytes.size) {
                val r = input.read(bytes, n, bytes.size - n)
                if (r <= 0) break
                n += r
            }
            bytes.copyOf(n)
        } ?: ByteArray(0)
    }
"""),
    ("AVOQ_EXTENSION = ", "        private const val AVOQ_RAW_PREFIX = \"avoq-raw-\"\n",
     "        private const val AVOQ_RAW_PREFIX = \"avoq-raw-\"\n        private val AVOQ_EXTENSION = Regex(\"^[a-z0-9]{1,8}$\")\n"),
])

# push: a refused endpoint is also withdrawn at the distributor, and no endpoint URL (it holds the secret topic) is logged
edit(f"{UP}/VectorUnifiedPushMessagingReceiver.kt", [
    ('Timber.tag(loggerTag.value).w("onNewEndpoint") // Avoq', '        Timber.tag(loggerTag.value).w("onNewEndpoint: $endpoint")\n',
     '        Timber.tag(loggerTag.value).w("onNewEndpoint") // Avoq: the endpoint URL holds the secret topic, it is not logged\n'),
    ("AvoqPushEndpoint.unregister(context, instance)", """                Timber.tag(loggerTag.value).w("onNewEndpoint: endpoint is not on $avoqPushHost, refused")
""", """                Timber.tag(loggerTag.value).w("onNewEndpoint: endpoint is not on $avoqPushHost, refused")
                // the distributor forgets this registration too, so the topic on the other server is not kept alive
                runCatching { AvoqPushEndpoint.unregister(context, instance) }
"""),
])

# interrupted wipe: the first restored activity is replaced by a clean task; the wipe needs the push connector
edit("app/src/main/kotlin/io/element/android/x/ElementXApplication.kt", [
    ("AvoqWipe.installFreshStartGuard", "        io.element.android.features.lockscreen.api.AvoqWipe.resumeIfPending(this)\n",
     "        io.element.android.features.lockscreen.api.AvoqWipe.resumeIfPending(this)\n"
     "        io.element.android.features.lockscreen.api.AvoqWipe.installFreshStartGuard(this)\n"),
])
edit("features/lockscreen/api/build.gradle.kts", [
    ("libs.unifiedpush", "    implementation(projects.libraries.architecture)\n",
     "    implementation(projects.libraries.architecture)\n    implementation(libs.unifiedpush) // Avoq: an interrupted wipe withdraws the push registration\n"),
])
print("follow-up: video refused when uncheckable, neutral names, SVG refused, push unregister, clean restart after wipe")

# test: a refused endpoint is withdrawn at the distributor
rtq = src / RT
rtt = rtq.read_text()
if "is withdrawn at the distributor" not in rtt:
    extra = '''
    @Test
    fun `onNewEndpoint, a refused endpoint is withdrawn at the distributor`() = runTest {
        // Avoq: the ntfy app must not keep a topic on another server alive for this app
        val context = InstrumentationRegistry.getInstrumentation().context
        val withdrawn = mutableListOf<String>()
        val saved = AvoqPushEndpoint.unregister
        AvoqPushEndpoint.unregister = { _, instance -> withdrawn += instance }
        try {
            val endpointRegistrationHandler = EndpointRegistrationHandler()
            val receiver = createVectorUnifiedPushMessagingReceiver(
                unifiedPushStore = FakeUnifiedPushStore(),
                unifiedPushGatewayResolver = FakeUnifiedPushGatewayResolver(getGatewayResult = { error("must not be contacted") }),
                unifiedPushGatewayUrlResolver = FakeUnifiedPushGatewayUrlResolver(resolveResult = { _, _ -> error("must not resolve") }),
                endpointRegistrationHandler = endpointRegistrationHandler,
                unifiedPushNewGatewayHandler = FakeUnifiedPushNewGatewayHandler(handleResult = { _, _, _ -> error("must not register") }),
            )
            endpointRegistrationHandler.state.test {
                receiver.onNewEndpoint(context, aPushEndpoint("https://ntfy.sh/upAnEndpoint01"), A_SECRET)
                advanceUntilIdle()
                assertThat(awaitItem().result.isFailure).isTrue()
            }
            assertThat(withdrawn).containsExactly(A_SECRET)
        } finally {
            AvoqPushEndpoint.unregister = saved
        }
    }

    @Test
    fun `onNewEndpoint run the expected tasks`() = runTest {'''
    anchor = "\n    @Test\n    fun `onNewEndpoint run the expected tasks`() = runTest {"
    assert anchor in rtt
    rtq.write_text(rtt.replace(anchor, extra, 1))
print("push receiver test: refused endpoint withdrawn")

# upstream preprocessor tests: every file now has a neutral name, and SVG is refused
ut = src / UT
t = ut.read_text()
t = t.replace('data.file.name.matches(Regex("image\\\\.(jpg|png|gif)"))',
              'data.file.name.matches(Regex("(image\\\\.(jpg|png|gif)|video\\\\.(mp4|mov)|(audio|file)(\\\\.[a-z0-9]{1,8})?)"))')
for name in ("test processing svg", "test processing svg without compression"):
    start = t.index(f"fun `{name}`()")
    end = t.index("\n    @Test", start)
    if "Avoq: SVG is refused" in t[start:end]:
        continue
    compress = "true" if name == "test processing svg" else "false"
    body = f"""fun `{name}`() = runTest {{
        // Avoq: SVG is refused (it is text that can carry the author, file paths and embedded photos)
        val context = InstrumentationRegistry.getInstrumentation().context
        val sut = createAndroidMediaPreProcessor(context = context)
        val result = sut.process(
            uri = getFileFromAssets(context, assetImageSvg.filename).toUri(),
            mimeType = assetImageSvg.mimeType,
            deleteOriginal = false,
            mediaOptimizationConfig = MediaOptimizationConfig(compressImages = {compress}, videoCompressionPreset = VideoCompressionPreset.STANDARD),
        )
        assertThat(result.exceptionOrNull()?.cause).isInstanceOf(AvoqImageRefusedException::class.java)
    }}
"""
    t = t[:start] + body + t[end:]
ut.write_text(t)
print("upstream preprocessor tests: neutral names, SVG refused")

# ---------------------------------------------------------------- troubleshooter: the push server takes notifications from the AVOQ server only
# The push server answers 403 to every notification that does not come from the AVOQ server, so the test push a device
# sends to itself ("Test Push loop back") is refused there by design. That answer proves only that the server refuses
# the test, not that messages arrive, so the test says so instead of showing an error.
from urllib.parse import urlparse as _urlparse
push_host = _urlparse(push_base).hostname
server_only_text = (f"{push_host} blocks direct test pushes from devices, so this self-test cannot run here. "
                    "Verify push by receiving a real message.")
PUSH_API = "libraries/push/api/src/main/kotlin/io/element/android/libraries/push/api"
PUSH_IMPL = "libraries/push/impl/src/main/kotlin/io/element/android/libraries/push/impl"
PUSH_TEST = "libraries/push/impl/src/test/kotlin/io/element/android/libraries/push/impl"
edit(f"{PUSH_API}/gateway/PushGatewayFailure.kt", [
    ("class ServerOnly", "    class RateLimited : PushGatewayFailure()\n}",
     "    class RateLimited : PushGatewayFailure()\n\n"
     "    /**\n"
     "     * Avoq: the push server takes notifications from the AVOQ server only, so it refused one sent by this device.\n"
     "     */\n"
     "    class ServerOnly : PushGatewayFailure()\n}"),
])
edit(f"{PUSH_IMPL}/pushgateway/PushGatewayNotifyRequest.kt", [
    ("PushGatewayFailure.ServerOnly()", """            if (httpException.code() in RATE_LIMITED_STATUS_CODES) {
                throw PushGatewayFailure.RateLimited()
            }
""", """            if (httpException.code() in RATE_LIMITED_STATUS_CODES) {
                throw PushGatewayFailure.RateLimited()
            }
            // Avoq: our push server answers 403 to every notification that does not come from the AVOQ server
            if (httpException.code() == 403 && params.url.startsWith(AVOQ_PUSH_SERVER)) {
                throw PushGatewayFailure.ServerOnly()
            }
"""),
    ("AVOQ_PUSH_SERVER =", "private val RATE_LIMITED_STATUS_CODES = setOf(429, 507)\n",
     "private val RATE_LIMITED_STATUS_CODES = setOf(429, 507)\n\n"
     "/** Avoq: our push server. */\n"
     'internal const val AVOQ_PUSH_SERVER = ""\n'),
])
edit(f"{PUSH_IMPL}/troubleshoot/PushLoopbackTest.kt", [
    ("PushGatewayFailure.ServerOnly", """        } catch (e: Exception) {
            Timber.e(e, "Failed to test push")""", """        } catch (_: PushGatewayFailure.ServerOnly) {
            // Avoq: the push server refuses test pushes sent by devices, so this test cannot run against it
            delegate.updateState(
                description = AVOQ_SERVER_ONLY_DESCRIPTION,
                status = NotificationTroubleshootTestState.Status.Success,
            )
            job.cancel()
            return
        } catch (e: Exception) {
            Timber.e(e, "Failed to test push")"""),
    ("AVOQ_SERVER_ONLY_DESCRIPTION =", "@ContributesIntoSet(SessionScope::class)\nclass PushLoopbackTest(",
     "/** Avoq: shown instead of an error when the push server refuses the test push. */\n"
     'internal const val AVOQ_SERVER_ONLY_DESCRIPTION = ""\n\n'
     "@ContributesIntoSet(SessionScope::class)\nclass PushLoopbackTest("),
])
# the push server address can change between runs (AVOQ_PUSH_URL), so these two values are set on every run
for rel, name, value in [
    (f"{PUSH_IMPL}/pushgateway/PushGatewayNotifyRequest.kt", "AVOQ_PUSH_SERVER", push_base + "/"),
    (f"{PUSH_IMPL}/troubleshoot/PushLoopbackTest.kt", "AVOQ_SERVER_ONLY_DESCRIPTION", server_only_text),
]:
    q = src / rel
    t, n = re.subn(rf'internal const val {name} = "[^"]*"', lambda _m: f'internal const val {name} = "{value}"', q.read_text(), count=1)
    assert n == 1, f"{rel}: {name} not found"
    q.write_text(t)

edit(f"{PUSH_TEST}/pushgateway/DefaultPushGatewayNotifyRequestTest.kt", [
    ("notify refused by our push server", "class DefaultPushGatewayNotifyRequestTest {\n",
     """class DefaultPushGatewayNotifyRequestTest {
    // Avoq: a 403 from our push server means it takes notifications from the AVOQ server only
    @Test
    fun `notify refused by our push server throws ServerOnly`() {
        val factory = FakePushGatewayApiFactory(
            notifyResponse = {
                throw HttpException(Response.error<Unit>(403, "".toResponseBody()))
            }
        )
        val pushGatewayNotifyRequest = DefaultPushGatewayNotifyRequest(
            pushGatewayApiFactory = factory,
        )
        assertThrows(PushGatewayFailure.ServerOnly::class.java) {
            runTest {
                pushGatewayNotifyRequest.execute(
                    PushGatewayNotifyRequest.Params(
                        url = AVOQ_PUSH_SERVER + "_matrix/push/v1/notify",
                        appId = "anAppId",
                        pushKey = "aPushKey",
                        eventId = DefaultTestPush.TEST_EVENT_ID,
                        roomId = DefaultTestPush.TEST_ROOM_ID,
                    )
                )
            }
        }
    }

    // Avoq: a 403 from any other gateway stays an ordinary error
    @Test
    fun `notify refused by another gateway stays an http error`() {
        val factory = FakePushGatewayApiFactory(
            notifyResponse = {
                throw HttpException(Response.error<Unit>(403, "".toResponseBody()))
            }
        )
        val pushGatewayNotifyRequest = DefaultPushGatewayNotifyRequest(
            pushGatewayApiFactory = factory,
        )
        assertThrows(HttpException::class.java) {
            runTest {
                pushGatewayNotifyRequest.execute(
                    PushGatewayNotifyRequest.Params(
                        url = "https://gateway.example.org/_matrix/push/v1/notify",
                        appId = "anAppId",
                        pushKey = "aPushKey",
                        eventId = DefaultTestPush.TEST_EVENT_ID,
                        roomId = DefaultTestPush.TEST_ROOM_ID,
                    )
                )
            }
        }
    }

"""),
])
edit(f"{PUSH_TEST}/troubleshoot/PushLoopbackTestTest.kt", [
    ("PushLoopbackTest ServerOnly", "class PushLoopbackTestTest {\n",
     """class PushLoopbackTestTest {
    // Avoq: our push server refusing the test push means the test cannot run, which is not an error
    @Test
    fun `test PushLoopbackTest ServerOnly says the test cannot run here`() = runTest {
        val sut = createPushLoopbackTest(
            pushService = FakePushService(
                testPushBlock = {
                    throw PushGatewayFailure.ServerOnly()
                }
            ),
        )
        sut.runAndTestState {
            assertThat(awaitItem().status).isEqualTo(NotificationTroubleshootTestState.Status.Idle(true))
            assertThat(awaitItem().status).isEqualTo(NotificationTroubleshootTestState.Status.InProgress)
            val lastItem = awaitItem()
            assertThat(lastItem.status).isEqualTo(NotificationTroubleshootTestState.Status.Success)
            assertThat(lastItem.description).isEqualTo(AVOQ_SERVER_ONLY_DESCRIPTION)
        }
    }

"""),
])
print("troubleshooter: push server refusing the test push is expected")

# ---------------------------------------------------------------- PIN rules: the PIN follows the same rules as the duress PIN
LSI = "features/lockscreen/impl/src/main/kotlin/io/element/android/features/lockscreen/impl"
edit(f"{LSI}/setup/pin/validation/PinValidator.kt", [
    ("AvoqPinRules.isTooSimple(pinAsText", "        val isForbidden = lockScreenConfig.forbiddenPinCodes.any { it == pinAsText }\n",
     "        // Avoq: every place filled with an ASCII digit 0-9, and the same rules as for the duress PIN (one digit\n"
     "        // repeated, digits going up or down by one)\n"
     "        val isForbidden = !pinEntry.isComplete() ||\n"
     "            !io.element.android.features.lockscreen.impl.pin.AvoqPinRules.isAsciiDigits(pinAsText) ||\n"
     "            io.element.android.features.lockscreen.impl.pin.AvoqPinRules.isTooSimple(pinAsText, lockScreenConfig.forbiddenPinCodes)\n"),
])
pv_test = src / "features/lockscreen/impl/src/test/kotlin/io/element/android/features/lockscreen/impl/setup/pin/validation/AvoqPinValidatorTest.kt"
pv_test.parent.mkdir(parents=True, exist_ok=True)
pv_test.write_text('''/*
 * Avoq: PIN rules tests. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.features.lockscreen.impl.setup.pin.validation

import com.google.common.truth.Truth.assertWithMessage
import io.element.android.features.lockscreen.impl.fixtures.aLockScreenConfig
import io.element.android.features.lockscreen.impl.pin.model.PinEntry
import org.junit.Test

class AvoqPinValidatorTest {
    private val validator = PinValidator(
        aLockScreenConfig(forbiddenPinCodes = setOf("000000", "123456", "111111", "654321"), pinSize = 6)
    )

    private fun validate(pin: String) = validator.isPinValid(PinEntry.createEmpty(6).fillWith(pin))

    @Test
    fun `repeated digits and runs up or down are refused`() {
        listOf("000000", "111111", "222222", "999999", "123456", "234567", "987654", "654321").forEach {
            assertWithMessage(it).that(validate(it)).isEqualTo(PinValidator.Result.Invalid(SetupPinFailure.ForbiddenPin))
        }
    }

    @Test
    fun `only ASCII digits count, other Unicode digits are refused`() {
        // Arabic-Indic, Extended Arabic-Indic, full-width and Devanagari digits: Char.isDigit() is true for all of them
        listOf("\\u0661\\u0663\\u0665\\u0667\\u0669\\u0660", "\\u06f1\\u06f3\\u06f5\\u06f7\\u06f9\\u06f0",
            "\\uff11\\uff13\\uff15\\uff17\\uff19\\uff10", "\\u0967\\u0969\\u096b\\u096d\\u096f\\u0966", "13579a", "1357 9").forEach {
            assertWithMessage(it).that(validate(it)).isEqualTo(PinValidator.Result.Invalid(SetupPinFailure.ForbiddenPin))
        }
    }

    @Test
    fun `other patterns are accepted, palindromes included`() {
        listOf("123321", "445544", "121212", "135790", "902468").forEach {
            assertWithMessage(it).that(validate(it)).isEqualTo(PinValidator.Result.Valid)
        }
    }
}
''')
print("PIN rules: one set of rules for the PIN and the duress PIN")

# ---------------------------------------------------------------- update check: one static file, at most once a day
(src / LOCK_API / "AvoqUpdateCheck.kt").write_text('''/*
 * Avoq: tells the user that a newer version exists. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.features.lockscreen.api

import android.content.Context
import android.content.SharedPreferences
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import okhttp3.ConnectionSpec
import okhttp3.CookieJar
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

data class AvoqUpdate(val versionCode: Int, val versionName: String, val pageUrl: String)

/**
 * "Check for updates": on by default. At most once in 24 hours the app reads one static file from our server and, when
 * it names a newer version, shows a banner that opens the download page in the browser. The app itself downloads and
 * installs nothing. The request carries no account, device or app version, no cookie and no phone model. Switched off,
 * no request is made.
 */
object AvoqUpdateCheck {
    const val URL = "https://app.avoq.fi/download/version.json"
    const val INTERVAL_MS = 24 * 60 * 60 * 1000L
    const val MAX_BYTES = 4096L
    private const val TIMEOUT_SECONDS = 8L

    /** In the private folder of the app, so the panic wipe deletes it with everything else. */
    const val PREFS = "avoq_updates"
    private const val KEY_ENABLED = "enabled"
    private const val KEY_LAST_CHECK = "last_check"
    private const val KEY_DISMISSED = "dismissed_version_code"
    private const val KEY_ANSWER = "answer"

    private val VERSION_NAME = Regex("^[0-9]{2}\\\\.[0-9]{1,2}\\\\.[0-9]{1,2}$")
    private val PAGES = listOf("https://www.avoq.fi/", "https://app.avoq.fi/download/")
    private val PLAIN_URL = Regex("https://[A-Za-z0-9._~/#?=&-]{1,200}")

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val enabledState = MutableStateFlow(true)
    private val availableState = MutableStateFlow<AvoqUpdate?>(null)

    private fun prefs(context: Context): SharedPreferences =
        avoqAppContext(context).getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun isEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_ENABLED, true)

    fun enabled(context: Context): StateFlow<Boolean> = enabledState.also { it.value = isEnabled(context) }

    /** The newer version to show, or null. */
    fun available(context: Context): StateFlow<AvoqUpdate?> = availableState.also { it.value = pending(context) }

    /** A wipe is running or has run in this process: the state of the update check is not written any more. */
    private fun wiping(context: Context): Boolean = AvoqWipe.started || AvoqWipe.isPending(context)

    fun setEnabled(context: Context, enabled: Boolean) {
        if (wiping(context)) return
        prefs(context).edit().putBoolean(KEY_ENABLED, enabled).apply()
        enabledState.value = enabled
        availableState.value = pending(context)
        if (enabled) start(context)
    }

    /** Hides the banner until a version newer than [update] appears. */
    fun dismiss(context: Context, update: AvoqUpdate) {
        if (wiping(context)) return
        prefs(context).edit().putInt(KEY_DISMISSED, update.versionCode).apply()
        availableState.value = pending(context)
    }

    /** Called when the app comes to the foreground with an account signed in. */
    fun start(context: Context) {
        scope.launch { runCatching { check(context) } }
    }

    /** One request if the check is on and the last one is at least 24 hours old. Returns whether a request was made. */
    fun check(context: Context, now: Long = System.currentTimeMillis(), fetch: () -> String? = ::download): Boolean {
        synchronized(this) {
            if (wiping(context) || !isEnabled(context)) return false
            // a last check in the future means the clock was set back
            if (now - prefs(context).getLong(KEY_LAST_CHECK, 0) in 0 until INTERVAL_MS) return false
            // written before the request: a failed one counts too
            prefs(context).edit().putLong(KEY_LAST_CHECK, now).commit()
        }
        val answer = runCatching { fetch() }.getOrNull()?.takeIf { parse(it) != null }
        // a panic wipe that started while the request was on its way: the answer is dropped, nothing is written
        synchronized(this) {
            if (answer != null && !wiping(context)) {
                prefs(context).edit().putString(KEY_ANSWER, answer).commit()
                availableState.value = pending(context)
            }
        }
        return true
    }

    /** The last valid answer, if it is newer than the [installed] version and the user has not dismissed it. */
    fun pending(context: Context, installed: Int = installedVersion(context)): AvoqUpdate? {
        val prefs = prefs(context)
        if (!prefs.getBoolean(KEY_ENABLED, true)) return null
        return prefs.getString(KEY_ANSWER, null)?.let(::parse)
            ?.takeIf { it.versionCode > installed && it.versionCode > prefs.getInt(KEY_DISMISSED, 0) }
    }

    @Suppress("DEPRECATION")
    private fun installedVersion(context: Context): Int = context.packageManager.getPackageInfo(context.packageName, 0).versionCode

    /** Null unless every field is exactly what our file carries. */
    fun parse(text: String): AvoqUpdate? = runCatching {
        val json = Json.parseToJsonElement(text) as JsonObject
        val code = (json["versionCode"] as JsonPrimitive).takeIf { !it.isString }?.intOrNull?.takeIf { it > 0 }
        val name = (json["versionName"] as JsonPrimitive).takeIf { it.isString }?.content?.takeIf { VERSION_NAME.matches(it) }
        val page = (json["pageUrl"] as JsonPrimitive).takeIf { it.isString }?.content?.takeIf { isAllowedPage(it) }
        AvoqUpdate(code!!, name!!, page!!)
    }.getOrNull()

    /** Only our own pages, written plainly: no user part, port, escapes, backslashes or steps up the path. */
    fun isAllowedPage(url: String): Boolean = PLAIN_URL.matches(url) && ".." !in url && PAGES.any { url.startsWith(it) }

    private fun download(): String? {
        val client = OkHttpClient.Builder()
            .callTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .connectionSpecs(listOf(ConnectionSpec.MODERN_TLS))
            .cookieJar(CookieJar.NO_COOKIES)
            .followRedirects(false)
            .followSslRedirects(false)
            .build()
        return try {
            // the same neutral header from every phone
            val request = Request.Builder().url(URL).header("User-Agent", "AVOQ").header("Accept-Encoding", "identity").build()
            client.newCall(request).execute().use { response ->
                val source = response.body.source()
                if (response.code != 200 || source.request(MAX_BYTES + 1)) null else source.buffer.readUtf8()
            }
        } finally {
            client.connectionPool.evictAll()
            client.dispatcher.executorService.shutdown()
        }
    }
}
''')
edit("features/lockscreen/api/build.gradle.kts", [
    ("libs.network.okhttp)", "    implementation(projects.libraries.architecture)\n",
     "    implementation(projects.libraries.architecture)\n"
     "    implementation(platform(libs.network.okhttp.bom)) // Avoq: update check\n"
     "    implementation(libs.network.okhttp)\n"
     "    implementation(libs.serialization.json)\n"),
])
edit("appnav/src/main/kotlin/io/element/android/appnav/LoggedInFlowNode.kt", [
    ("AvoqUpdateCheck", "    override fun View(modifier: Modifier) {\n",
     "    override fun View(modifier: Modifier) {\n"
     "        // Avoq: at most one update check a day, only with an account signed in\n"
     "        val avoqContext = androidx.compose.ui.platform.LocalContext.current\n"
     "        androidx.lifecycle.compose.LifecycleResumeEffect(Unit) {\n"
     "            io.element.android.features.lockscreen.api.AvoqUpdateCheck.start(avoqContext)\n"
     "            onPauseOrDispose {}\n"
     "        }\n"),
])
edit(ROOT_VIEW, [
    ("Check for updates", """            onClick = { io.element.android.features.lockscreen.api.AvoqNotificationPrivacy.setHideContent(avoqContext, !avoqHideNotifications) },
        )
""", """            onClick = { io.element.android.features.lockscreen.api.AvoqNotificationPrivacy.setHideContent(avoqContext, !avoqHideNotifications) },
        )
        // Avoq: one static file a day, nothing about the account or the phone in the request
        val avoqUpdates by io.element.android.features.lockscreen.api.AvoqUpdateCheck.enabled(avoqContext).collectAsState()
        ListItem(
            content = { Text("Check for updates") },
            supportingContent = { Text("Asks app.avoq.fi for the latest version at most once a day. The request carries no account or device identifier.") },
            leadingContent = ListItemContent.Icon(IconSource.Vector(CompoundIcons.Download())),
            trailingContent = ListItemContent.Switch(checked = avoqUpdates),
            onClick = { io.element.android.features.lockscreen.api.AvoqUpdateCheck.setEnabled(avoqContext, !avoqUpdates) },
        )
"""),
])
HOME = "features/home/impl/src/main/kotlin/io/element/android/features/home/impl/components"
(src / HOME / "AvoqUpdateBanner.kt").write_text('''/*
 * Avoq: "a newer version is available" on the home screen. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.features.home.impl.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import io.element.android.compound.theme.ElementTheme
import io.element.android.features.lockscreen.api.AvoqUpdateCheck
import io.element.android.libraries.androidutils.system.openUrlInExternalApp
import io.element.android.libraries.designsystem.theme.components.Button
import io.element.android.libraries.designsystem.theme.components.ButtonSize
import io.element.android.libraries.designsystem.theme.components.Surface
import io.element.android.libraries.designsystem.theme.components.Text
import io.element.android.libraries.designsystem.theme.components.TextButton

@Composable
internal fun AvoqUpdateBanner(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val available by remember { AvoqUpdateCheck.available(context) }.collectAsState()
    val update = available ?: return
    Surface(
        modifier = modifier.roomListBannerPadding().fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        color = ElementTheme.colors.bgSubtleSecondary,
    ) {
        Column(Modifier.padding(start = 16.dp, top = 12.dp, end = 12.dp, bottom = 8.dp)) {
            Text(
                text = "AVOQ ${update.versionName} is available",
                style = ElementTheme.typography.fontBodyLgMedium,
                color = ElementTheme.colors.textPrimary,
            )
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, androidx.compose.ui.Alignment.End)) {
                TextButton(text = "Dismiss", size = ButtonSize.Small, onClick = { AvoqUpdateCheck.dismiss(context, update) })
                Button(text = "Update", size = ButtonSize.Small, onClick = { context.openUrlInExternalApp(update.pageUrl) })
            }
        }
    }
}
''')
edit("features/home/impl/build.gradle.kts", [
    ("features.lockscreen.api", "    implementation(projects.features.leaveroom.api)\n",
     "    implementation(projects.features.leaveroom.api)\n    implementation(projects.features.lockscreen.api) // Avoq: update banner\n"),
])
edit(f"{HOME}/RoomListContentView.kt", [
    ("Column { // Avoq: the update banner of an empty list", """        RoomListBannerContainer(
            banner = state.securityBannerState.toRoomListBanner(),
        ) { banner ->
            RoomListBannerView(
                banner = banner,
                onActionClick = {
                    when (banner) {
                        RoomListBanner.SetUpRecovery -> onSetUpRecoveryClick()
                        RoomListBanner.RecoveryKeyConfirmation -> onConfirmRecoveryKeyClick()
                        else -> Unit
                    }
                },
                onDismissClick = { eventSink(RoomListEvent.DismissBanner) },
            )
        }
""", """        androidx.compose.foundation.layout.Column { // Avoq: the update banner of an empty list
            AvoqUpdateBanner()
            RoomListBannerContainer(
                banner = state.securityBannerState.toRoomListBanner(),
            ) { banner ->
                RoomListBannerView(
                    banner = banner,
                    onActionClick = {
                        when (banner) {
                            RoomListBanner.SetUpRecovery -> onSetUpRecoveryClick()
                            RoomListBanner.RecoveryKeyConfirmation -> onConfirmRecoveryKeyClick()
                            else -> Unit
                        }
                    },
                    onDismissClick = { eventSink(RoomListEvent.DismissBanner) },
                )
            }
        }
"""),
    ("AvoqUpdateBanner() // Avoq", "        item {\n            RoomListBannerContainer(\n                banner = banner,\n",
     "        item {\n            AvoqUpdateBanner() // Avoq\n            RoomListBannerContainer(\n                banner = banner,\n"),
])
(src / LT / "pin/AvoqUpdateCheckTest.kt").write_text('''/*
 * Avoq: update check tests. Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.features.lockscreen.impl.pin

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import com.google.common.truth.Truth.assertThat
import com.google.common.truth.Truth.assertWithMessage
import io.element.android.features.lockscreen.api.AvoqUpdate
import io.element.android.features.lockscreen.api.AvoqUpdateCheck
import io.element.android.features.lockscreen.api.AvoqWipe
import io.element.android.tests.testutils.robolectric.RobolectricTest
import org.junit.Test
import java.io.File

class AvoqUpdateCheckTest : RobolectricTest() {
    private val app: Application get() = ApplicationProvider.getApplicationContext()
    private val now = 1_800_000_000_000L
    private val page = "https://www.avoq.fi/messenger#install"

    private fun answer(code: String = "202611050", name: String = "26.11.5", pageUrl: String = page) =
        """{ "versionCode": $code, "versionName": "$name", "apkUrl": "https://app.avoq.fi/download/AVOQ-Beta.apk", "pageUrl": "$pageUrl", "sha256": "${"a".repeat(64)}" }"""

    private val update = AvoqUpdate(202611050, "26.11.5", page)

    @org.junit.Before
    fun noWipeFromAnEarlierTest() = AvoqWipe.resetStartedForTests()

    @org.junit.After
    fun noWipeLeftBehind() = AvoqWipe.resetStartedForTests()

    @Test
    fun `a newer version is shown, the same and an older one are not`() {
        assertThat(AvoqUpdateCheck.check(app, now) { answer() }).isTrue()
        assertThat(AvoqUpdateCheck.pending(app, installed = 202611040)).isEqualTo(update)
        assertThat(AvoqUpdateCheck.pending(app, installed = 202611050)).isNull()
        assertThat(AvoqUpdateCheck.pending(app, installed = 202611060)).isNull()
    }

    @Test
    fun `only our own plainly written pages can be opened`() {
        listOf(page, "https://www.avoq.fi/", "https://app.avoq.fi/download/AVOQ-Beta.apk").forEach {
            assertWithMessage(it).that(AvoqUpdateCheck.parse(answer(pageUrl = it))).isNotNull()
        }
        listOf(
            "http://www.avoq.fi/messenger", "https://avoq.fi/messenger", "https://www.avoq.fi.evil.com/", "https://www.avoq.fi@evil.com/",
            "https://www.avoq.fi", "https://www.avoq.fi:444/", "https://evil.com/https://www.avoq.fi/", "https://app.avoq.fi/other",
            "https://app.avoq.fi/download/../x", "https://www.avoq.fi/%2e%2e/x", "https://www.avoq.fi/a b", " $page", "$page\\\\n",
            "HTTPS://www.avoq.fi/", "intent://www.avoq.fi/", "javascript:alert(1)", "",
        ).forEach { assertWithMessage(it).that(AvoqUpdateCheck.parse(answer(pageUrl = it))).isNull() }
    }

    @Test
    fun `anything that is not exactly our file is refused`() {
        listOf("0", "-1", "1.5", "99999999999", "\\"202611050\\"", "null", "true").forEach {
            assertWithMessage(it).that(AvoqUpdateCheck.parse(answer(code = it))).isNull()
        }
        listOf("26.11", "26.11.5-rc1", "2026.11.5", "26.11.123", "Free gift", "").forEach {
            assertWithMessage(it).that(AvoqUpdateCheck.parse(answer(name = it))).isNull()
        }
        listOf("", "[]", "{}", "<!doctype html>", answer().dropLast(1)).forEach { assertWithMessage(it).that(AvoqUpdateCheck.parse(it)).isNull() }
        // a refused answer shows nothing
        assertThat(AvoqUpdateCheck.check(app, now) { answer(pageUrl = "https://evil.com/") }).isTrue()
        assertThat(AvoqUpdateCheck.pending(app, installed = 1)).isNull()
    }

    @Test
    fun `at most one request in 24 hours, a failed one counts`() {
        var requests = 0
        val fetch = { requests++; error("offline") }
        assertThat(AvoqUpdateCheck.check(app, now, fetch)).isTrue()
        assertThat(AvoqUpdateCheck.check(app, now + 1, fetch)).isFalse()
        assertThat(AvoqUpdateCheck.check(app, now + AvoqUpdateCheck.INTERVAL_MS - 1, fetch)).isFalse()
        assertThat(requests).isEqualTo(1)
        assertThat(AvoqUpdateCheck.check(app, now + AvoqUpdateCheck.INTERVAL_MS, fetch)).isTrue()
        assertThat(requests).isEqualTo(2)
    }

    @Test
    fun `switched off, no request is made and nothing is shown`() {
        AvoqUpdateCheck.check(app, now) { answer() }
        AvoqUpdateCheck.setEnabled(app, false)
        var requests = 0
        assertThat(AvoqUpdateCheck.check(app, now + 2 * AvoqUpdateCheck.INTERVAL_MS) { requests++; answer() }).isFalse()
        assertThat(requests).isEqualTo(0)
        assertThat(AvoqUpdateCheck.pending(app, installed = 1)).isNull()
    }

    @Test
    fun `a dismissed version stays away, the next one is shown`() {
        AvoqUpdateCheck.check(app, now) { answer() }
        AvoqUpdateCheck.dismiss(app, update)
        assertThat(AvoqUpdateCheck.pending(app, installed = 202611040)).isNull()
        AvoqUpdateCheck.check(app, now + AvoqUpdateCheck.INTERVAL_MS) { answer(code = "202611060", name = "26.11.6") }
        assertThat(AvoqUpdateCheck.pending(app, installed = 202611040)?.versionName).isEqualTo("26.11.6")
    }

    @Test
    fun `the panic wipe deletes the state, and no check runs while it is going on`() {
        AvoqUpdateCheck.check(app, now) { answer() }
        AvoqUpdateCheck.dismiss(app, update)
        val file = File(app.dataDir, "shared_prefs/${AvoqUpdateCheck.PREFS}.xml")
        assertThat(file.exists()).isTrue()
        AvoqWipe.markPending(app)
        AvoqWipe.wipeFiles(app)
        assertThat(file.exists()).isFalse()
        assertThat(AvoqUpdateCheck.check(app, now + AvoqUpdateCheck.INTERVAL_MS) { answer() }).isFalse()
        assertThat(file.exists()).isFalse()
        // the marker goes just before the process is replaced: until then still no request and no file
        AvoqWipe.finish(app)
        assertThat(AvoqWipe.isPending(app)).isFalse()
        var requests = 0
        assertThat(AvoqUpdateCheck.check(app, now + 2 * AvoqUpdateCheck.INTERVAL_MS) { requests++; answer() }).isFalse()
        AvoqUpdateCheck.dismiss(app, update)
        AvoqUpdateCheck.setEnabled(app, false)
        assertThat(requests).isEqualTo(0)
        assertThat(file.exists()).isFalse()
    }

    @Test
    fun `a request on its way when the panic wipe runs writes nothing afterwards`() {
        val file = File(app.dataDir, "shared_prefs/${AvoqUpdateCheck.PREFS}.xml")
        // the whole wipe happens between the request and its answer, marker removed again
        val made = AvoqUpdateCheck.check(app, now) {
            AvoqWipe.markPending(app)
            AvoqWipe.wipeFiles(app)
            AvoqWipe.finish(app)
            answer()
        }
        assertThat(made).isTrue()
        assertThat(file.exists()).isFalse()
        assertThat(File(app.dataDir, "shared_prefs").listFiles().orEmpty().toList()).isEmpty()
    }
}
''')
print("update check applied")

# ---------------------------------------------------------------- upstream tests follow the AVOQ behaviour
# Room icon: the prepared file is gone after each attempt, so the retry is handed a new one (as the real pre-processor does).
edit("features/createroom/impl/src/test/kotlin/io/element/android/features/createroom/impl/ConfigureRoomPresenterTest.kt", [
    ("MediaUploadInfo.Image(file, mockk(), null)", "MediaUploadInfo.Image(file, mockk(), mockk())", "MediaUploadInfo.Image(file, mockk(), null)"),
    ("Avoq: the first attempt removed its file",
     "                matrixClient.givenUploadMediaResult(Result.success(AN_AVATAR_URL))\n",
     "                assertThat(file.exists()).isFalse() // Avoq: the first attempt removed its file, the retry prepares a new one\n"
     "                file.writeBytes(byteArrayOf(1))\n"
     "                matrixClient.givenUploadMediaResult(Result.success(AN_AVATAR_URL))\n"),
])
edit("features/messages/impl/build.gradle.kts", [
    ("projects.libraries.sessionStorage.test", "    testImplementation(projects.libraries.push.test)\n",
     "    testImplementation(projects.libraries.push.test)\n    testImplementation(projects.libraries.sessionStorage.test)\n"),
])
edit("features/messages/impl/src/test/kotlin/io/element/android/features/messages/impl/MessagesPresenterTest.kt", [
    ("avoqSessionStore", "            sessionCoroutineScope = backgroundScope,\n        )\n    }\n}",
     "            sessionCoroutineScope = backgroundScope,\n"
     "            avoqSessionStore = io.element.android.libraries.sessionstorage.test.InMemorySessionStore(),\n        )\n    }\n}"),
])
edit("features/enterprise/impl-foss/build.gradle.kts", [
    ("projects.libraries.preferences.test", "    testImplementation(projects.libraries.matrix.test)\n",
     "    testImplementation(projects.libraries.matrix.test)\n    testImplementation(projects.libraries.preferences.test)\n"),
])
edit("features/enterprise/impl-foss/src/test/kotlin/io/element/android/features/enterprise/impl/DefaultEnterpriseServiceTest.kt", [
    ("accountProviderAllowList()).hasSize(1)", "accountProviderAllowList()).isEmpty()", "accountProviderAllowList()).hasSize(1)"),
    ("canConnectToAnyAccountProvider is always false", "canConnectToAnyAccountProvider is always true", "canConnectToAnyAccountProvider is always false"),
    ("canConnectToAnyAccountProvider()).isFalse()", "canConnectToAnyAccountProvider()).isTrue()", "canConnectToAnyAccountProvider()).isFalse()"),
    ("is true only for the AVOQ server", "is true for all account providers", "is true only for the AVOQ server"),
    ("isAllowedToConnectToAccountProvider(anAccountProviderGeneric())).isFalse()",
     "        assertThat(defaultEnterpriseService.isAllowedToConnectToAccountProvider(anAccountProviderGeneric())).isTrue()\n",
     "        assertThat(defaultEnterpriseService.isAllowedToConnectToAccountProvider(anAccountProviderGeneric())).isFalse()\n"
     "        val avoq = defaultEnterpriseService.accountProviderAllowList().single()\n"
     "        assertThat(defaultEnterpriseService.isAllowedToConnectToAccountProvider(avoq)).isTrue()\n"),
    ("semanticColorsFlow starts with the AVOQ colours`", "semanticColorsFlow always emits the same value`", "semanticColorsFlow starts with the AVOQ colours`"),
    ("semanticColorsFlow starts with the AVOQ colours for a session", "semanticColorsFlow always emits the same value for a session",
     "semanticColorsFlow starts with the AVOQ colours for a session"),
    ("brandColorsFlow starts with the AVOQ accent", "brandColorsFlow always emits null", "brandColorsFlow starts with the AVOQ accent"),
    ("isEqualTo(AvoqAccent.Ice.dark)", "            assertThat(initialState).isNull()\n            awaitComplete()\n",
     "            assertThat(initialState).isEqualTo(AvoqAccent.Ice.dark)\n            cancelAndIgnoreRemainingEvents()\n"),
    ("overrideBrandColor changes the accent", "overrideBrandColor has no effect", "overrideBrandColor changes the accent"),
    ("isEqualTo(AvoqAccent.Rose.dark)", '        defaultEnterpriseService.overrideBrandColor(A_SESSION_ID, "aColor")\n',
     "        defaultEnterpriseService.overrideBrandColor(A_SESSION_ID, AvoqAccent.Rose.id)\n"
     "        defaultEnterpriseService.brandColorsFlow(null).test {\n"
     "            assertThat(awaitItem()).isEqualTo(AvoqAccent.Rose.dark)\n            cancelAndIgnoreRemainingEvents()\n        }\n"),
    ("unifiedPushDefaultPushGateway is the AVOQ push server", "unifiedPushDefaultPushGateway returns null", "unifiedPushDefaultPushGateway is the AVOQ push server"),
    (push_gateway, "unifiedPushDefaultPushGateway()).isNull()", f'unifiedPushDefaultPushGateway()).isEqualTo("{push_gateway}")'),
    ("FakePreferenceDataStoreFactory()", "        dispatchers = testCoroutineDispatchers(),\n    )\n",
     "        dispatchers = testCoroutineDispatchers(),\n"
     "        preferenceDataStoreFactory = io.element.android.libraries.preferences.test.FakePreferenceDataStoreFactory(),\n    )\n"),
])
ent_test = src / "features/enterprise/impl-foss/src/test/kotlin/io/element/android/features/enterprise/impl/DefaultEnterpriseServiceTest.kt"
ent_test.write_text(ent_test.read_text().replace(
    "            assertThat(initialState).isEqualTo(SemanticColorsLightDark.default)\n            awaitComplete()\n",
    "            assertThat(initialState).isEqualTo(AvoqAccent.Ice.semanticColors())\n            cancelAndIgnoreRemainingEvents()\n",
).replace("import io.element.android.compound.colors.SemanticColorsLightDark\n", ""))

# ---------------------------------------------------------------- app packages (.apk) from a chat are never installed
# Upstream asks for REQUEST_INSTALL_PACKAGES and offers "Install APK" on a file received in a chat. A messenger is the
# easiest way to hand someone a malicious app, so the permission is removed (also if a library brings it), such a file
# is never opened from the app, and the "Install APK" action is not shown. Saving the file and sharing it stay.
MV = "libraries/mediaviewer/impl/src/main/kotlin/io/element/android/libraries/mediaviewer/impl"
place("AvoqApk.kt", f"{MV}/local")
place("AvoqApkTest.kt", "libraries/mediaviewer/impl/src/test/kotlin/io/element/android/libraries/mediaviewer/impl/local")
edit("libraries/mediaviewer/impl/src/main/AndroidManifest.xml", [
    ("Avoq: no permission to install packages", """    <!-- To be able to install APK from the application -->
    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />
""", """    <!-- Avoq: no permission to install packages: an app package received in a chat is never installed from here -->
"""),
])
edit("app/src/main/AndroidManifest.xml", [
    ('android.permission.REQUEST_INSTALL_PACKAGES" tools:node="remove"', "    <application\n",
     '    <!-- Avoq: never asked for, whatever a library declares -->\n'
     '    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" tools:node="remove" />\n\n'
     "    <application\n"),
])
edit(f"{MV}/local/AndroidLocalMediaActions.kt", [
    ("AvoqApk.isPackage(localMedia", """        runCatchingExceptions {
            when (localMedia.info.mimeType) {
                MimeTypes.Apk -> {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        if (PermissionChecker.checkPermission(
                                context,
                                Manifest.permission.REQUEST_INSTALL_PACKAGES,
                                -1,
                                -1,
                                context.packageName
                            ) == PermissionChecker.PERMISSION_GRANTED &&
                            activityContext?.packageManager?.canRequestPackageInstalls() == false) {
                            pendingMedia = localMedia
                            activityContext?.startInstallFromSourceIntent(apkInstallLauncher!!).let { }
                        } else {
                            openFile(localMedia)
                        }
                    } else {
                        openFile(localMedia)
                    }
                }
                else -> openFile(localMedia)
            }
        }""", """        runCatchingExceptions {
            // Avoq: an app package is never opened from the app, so it never reaches the system installer from a chat
            if (AvoqApk.isPackage(localMedia.info.mimeType, localMedia.info.filename)) throw AvoqApk.NotOpened()
            openFile(localMedia)
        }"""),
])
edit(f"{MV}/details/MediaDetailsBottomSheet.kt", [
    ("AvoqApk.isPackage(mimeType", """                ListItem(
                    leadingContent = icon,
                    content = { Text(wording) },
                    onClick = {
                        onOpenWith(state.eventId)
                    }
                )
""", """                // Avoq: no "Install APK" (or "Open with") for an app package
                if (!io.element.android.libraries.mediaviewer.impl.local.AvoqApk.isPackage(mimeType, state.mediaInfo.filename)) {
                    ListItem(
                        leadingContent = icon,
                        content = { Text(wording) },
                        onClick = {
                            onOpenWith(state.eventId)
                        }
                    )
                }
"""),
])
print("app packages: no install permission, never opened from a chat")

# ---------------------------------------------------------------- upstream code-style checks (tests/konsist) and the fork
# Files added by the fork carry their own notice ("Licensed like the surrounding code (AGPL-3.0)"), not the Element
# copyright line the upstream check asks for; the few state fields the fork adds keep a default value so that upstream
# previews and tests stay untouched.
KON = "tests/konsist/src/test/kotlin/io/element/android/tests/konsist"
edit(f"{KON}/KonsistLicenseTest.kt", [
    ("Avoq: files added by the fork carry their own notice",
     """                it.moduleName.startsWith("enterprise").not() &&
""", """                // Avoq: files added by the fork carry their own notice, not the Element copyright line
                it.name.startsWith("Avoq").not() &&
                    it.moduleName.startsWith("enterprise").not() &&
"""),
    ("Avoq: nor is that line counted in them",
     """                it.moduleName.endsWith("rustls-tls").not() &&
""", """                // Avoq: nor is that line counted in them
                it.name.startsWith("Avoq").not() &&
                it.moduleName.endsWith("rustls-tls").not() &&
"""),
])
edit(f"{KON}/KonsistArchitectureTest.kt", [
    ("Avoq: state fields added by the fork", """            .constructors
            .parameters
            .assertTrue { parameterDeclaration ->
                parameterDeclaration.defaultValue == null &&""", """            .constructors
            .parameters
            // Avoq: state fields added by the fork keep a default, so upstream previews and tests stay as they are
            .filterNot { it.name.startsWith("avoq") || it.name == "accent" || it.name == "availableAccentOptions" }
            .assertTrue { parameterDeclaration ->
                parameterDeclaration.defaultValue == null &&"""),
])
print("upstream style checks: fork files and fork state fields")
