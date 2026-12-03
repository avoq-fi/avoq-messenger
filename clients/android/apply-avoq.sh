#!/bin/sh
# Applies the Avoq branding and server configuration to vendor/element-x-android (v26.11.1), idempotently.
# Keeps changes minimal and listed here so the fork stays easy to rebase:
#   1. plugins/.../config/BuildTimeConfig.kt   application id, name, website/logo URLs, no Firebase, no element links
#   2. appconfig/.../ApplicationConfig.kt      product names shown in strings
#   3. features/enterprise/impl-foss/.../DefaultEnterpriseService.kt   only the Avoq homeserver is allowed
#   4. appicon/element                          Avoq adaptive icon (background colour, foreground, monochrome, legacy PNGs)
#   5. security-patch.py                        FLAG_SECURE, incognito keyboard, private notifications, photo metadata, push gateway
#      (with the whole Kotlin files in kotlin/)   duress PIN and panic wipe, notifications without content, clean video
# Usage: AVOQ_SERVER_NAME=localhost AVOQ_BASE_URL=http://localhost:8008 AVOQ_ID_URL=http://localhost:4100 clients/android/apply-avoq.sh
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$HERE/../.."
SRC="$ROOT/vendor/element-x-android"
SERVER_NAME="${AVOQ_SERVER_NAME:-localhost}"
BASE_URL="${AVOQ_BASE_URL:-http://localhost:8008}"
ID_URL="${AVOQ_ID_URL:-http://localhost:4100}"
APP_ID="${AVOQ_APP_ID:-com.avoq.messenger}"
# Public beta label: the launcher name carries "Beta" until AVOQ_BETA=0
APP_NAME="${AVOQ_APP_NAME:-$([ "${AVOQ_BETA:-1}" = "1" ] && echo "AVOQ Beta" || echo AVOQ)}"

python3 - "$SRC" "$SERVER_NAME" "$BASE_URL" "$ID_URL" "$APP_ID" "$APP_NAME" <<'EOF'
import sys, re, pathlib
from urllib.parse import urlparse
src, server, base, idurl, appid, appname = sys.argv[1:7]
src = pathlib.Path(src)
# OAuth private-use redirect scheme must be the reverse-DNS of the client_uri host (RFC 8252, enforced by Tuwunel)
reversed_host = ".".join(reversed(urlparse(idurl).hostname.split(".")))

def edit(rel, pairs):
    p = src / rel
    s = p.read_text()
    for old, new in pairs:
        if new in s:
            continue
        assert old in s, f"{rel}: pattern not found: {old[:60]}"
        s = s.replace(old, new, 1)
    p.write_text(s)

# Address-dependent edits are re-settable: put an earlier run's addresses back to the upstream text first, so a checkout
# applied for the local stack can be switched to production (and back) without a fresh vendor checkout.
def reset(rel, subs):
    q = src / rel
    t = q.read_text()
    for pat, upstream in subs:
        t = re.sub(pat, upstream, t)
    q.write_text(t)
reset("plugins/src/main/kotlin/config/BuildTimeConfig.kt", [
    (r'val METADATA_HOST_REVERSED: String\? = "[^"]*"', 'val METADATA_HOST_REVERSED: String? = null'),
] + [(r'val ' + k + r': String\? = "[^"]*"', 'val ' + k + ': String? = null')
     for k in ("URL_WEBSITE", "URL_LOGO", "URL_ACCEPTABLE_USE", "URL_PRIVACY", "URL_COPYRIGHT", "URL_POLICY")])
reset("libraries/matrix/impl/src/main/kotlin/io/element/android/libraries/matrix/impl/auth/RustMatrixAuthenticationService.kt", [
    (r'val baseUrlOrServerName = qrCodeData\.baseUrl\(\) \?: qrCodeData\.serverName\(\)\?\.let \{[^\n]*// Avoq: our server by URL',
     'val baseUrlOrServerName = qrCodeData.baseUrl() ?: qrCodeData.serverName()'),
])

# App name is re-settable (Avoq / Avoq Beta), so it is a regex replace rather than an idempotent pair
for rel, pat, new in [
    ("plugins/src/main/kotlin/config/BuildTimeConfig.kt", r'const val APPLICATION_NAME = "[^"]*"', f'const val APPLICATION_NAME = "{appname}"'),
    ("appconfig/src/main/kotlin/io/element/android/appconfig/ApplicationConfig.kt", r'const val APPLICATION_NAME: String = "[^"]*"', f'const val APPLICATION_NAME: String = "{appname}"'),
    # product name in the app's own texts (brand spelling AVOQ)
    ("appconfig/src/main/kotlin/io/element/android/appconfig/ApplicationConfig.kt", r'const val PRODUCTION_APPLICATION_NAME: String = "[^"]*"', 'const val PRODUCTION_APPLICATION_NAME: String = "AVOQ"'),
    ("appconfig/src/main/kotlin/io/element/android/appconfig/ApplicationConfig.kt", r'const val DESKTOP_APPLICATION_NAME: String = "[^"]*"', 'const val DESKTOP_APPLICATION_NAME: String = "AVOQ"'),
]:
    q = src / rel
    q.write_text(re.sub(pat, new, q.read_text(), count=1))

edit("plugins/src/main/kotlin/config/BuildTimeConfig.kt", [
    ('const val APPLICATION_ID = "io.element.android.x"', f'const val APPLICATION_ID = "{appid}"'),
    ('val METADATA_HOST_REVERSED: String? = null', f'val METADATA_HOST_REVERSED: String? = "{reversed_host}"'),
    ('val OAUTH_CLIENT_URL_PATH: String? = "apps/android"', 'val OAUTH_CLIENT_URL_PATH: String? = null'),
    ('val URL_WEBSITE: String? = null', f'val URL_WEBSITE: String? = "{idurl}"'),
    ('val URL_LOGO: String? = null', f'val URL_LOGO: String? = "{idurl}/avoq/logo.png"'),
    ('val URL_ACCEPTABLE_USE: String? = null', f'val URL_ACCEPTABLE_USE: String? = "{idurl}/terms"'),
    ('val URL_PRIVACY: String? = null', f'val URL_PRIVACY: String? = "{idurl}/privacy"'),
    # About > Copyright would otherwise open element.io; it opens the licence and source page instead (AGPL section 13)
    ('val URL_COPYRIGHT: String? = null', f'val URL_COPYRIGHT: String? = "{idurl}/source"'),
    ('val URL_POLICY: String? = null', f'val URL_POLICY: String? = "{idurl}/privacy"'),
    ('const val PUSH_CONFIG_INCLUDE_FIREBASE: Boolean = true', 'const val PUSH_CONFIG_INCLUDE_FIREBASE: Boolean = false'),
    ('const val ELEMENT_LINKS_ENABLED: Boolean = true', 'const val ELEMENT_LINKS_ENABLED: Boolean = false'),
])

edit("appconfig/src/main/kotlin/io/element/android/appconfig/ApplicationConfig.kt", [
])

# QR sign-in: a QR code in the 2024 format (Element Web) carries only the server name, which the SDK would resolve
# through https://<name>/.well-known. Our app knows its one homeserver, so our server name goes straight to its URL
# (locally "localhost" has no https at all; in production this also drops a dependency on the well-known file).
edit("libraries/matrix/impl/src/main/kotlin/io/element/android/libraries/matrix/impl/auth/RustMatrixAuthenticationService.kt", [
    ('val baseUrlOrServerName = qrCodeData.baseUrl() ?: qrCodeData.serverName()',
     f'val baseUrlOrServerName = qrCodeData.baseUrl() ?: qrCodeData.serverName()?.let {{ if (it == "{server}") "{base}" else it }} // Avoq: our server by URL'),
])

# Sign-in freeze fix: after a fresh sign-in the app built the logged-in screen on the main thread and
# DefaultNotificationChannels.<init> waited there in runBlocking for the preferences store; on a fresh install the main
# thread never got free again (ANR "isn't responding", spinner until the app was reopened). The read now runs on the IO
# dispatcher with a 2 s limit and falls back to the default sound settings (the next start reads the stored ones).
edit("libraries/push/impl/src/main/kotlin/io/element/android/libraries/push/impl/notifications/channels/NotificationChannels.kt", [
    ("        val config = runBlocking {\n            val initial = appPreferencesStore.getNotificationSoundChannelConfig()",
     "        val config = runBlocking(kotlinx.coroutines.Dispatchers.IO) { kotlinx.coroutines.withTimeoutOrNull(2_000) { // Avoq: never block the main thread for long\n            val initial = appPreferencesStore.getNotificationSoundChannelConfig()"),
    ("            } else {\n                initial\n            }\n        }\n",
     "            } else {\n                initial\n            }\n        } } ?: io.element.android.libraries.preferences.api.store.NotificationSoundChannelConfig(\n"
     "            messageSound = NotificationSound.ElementDefault, messageSoundVersion = 0, messageSoundDisplayName = null,\n"
     "            callRingtone = NotificationSound.ElementDefault, callRingtoneVersion = 0, callRingtoneDisplayName = null,\n"
     "        )\n"),
])

# Recovery key prompt: the prompt stays, the text says what a recovery key really does here.
# Avoq is English only, so every translation of these strings gets the same English text.
RECOVERY_TITLE = "Create a recovery key"
RECOVERY_BODY = "It lets you verify a new device if you lose this one. It does not save your messages: the server keeps them for 72 hours only."
recovery = {
    "features/home/impl/src/main/res": {"banner_set_up_recovery_title": RECOVERY_TITLE, "banner_set_up_recovery_content": RECOVERY_BODY},
    "features/securebackup/impl/src/main/res": {"screen_chat_backup_recovery_action_setup_description": RECOVERY_BODY,
                                                "screen_chat_backup_recovery_action_change_description": RECOVERY_BODY},
}
n_recovery = 0
for resdir, keys in recovery.items():
    for xml in sorted((src / resdir).glob("values*/*.xml")):
        t = xml.read_text()
        for key, value in keys.items():
            t, c = re.subn(r'(<string name="' + key + r'">)[\s\S]*?(</string>)', lambda m: m.group(1) + '"' + value + '"' + m.group(2), t)
            n_recovery += c
        xml.write_text(t)
print(f"recovery key text applied ({n_recovery} strings)")

# Only our homeserver: the login screen offers it and refuses others.
ent ="features/enterprise/impl-foss/src/main/kotlin/io/element/android/features/enterprise/impl/DefaultEnterpriseService.kt"
s = (src / ent).read_text()
allow = (f'override fun accountProviderAllowList(): List<AccountProvider> = listOf(\n'
         f'        AccountProvider.Managed(serverName = "{server}", baseUrl = "{base}", canUseServerName = false),\n'
         f'    )')
s = re.sub(r'override fun accountProviderAllowList\(\): List<AccountProvider> = (emptyList\(\)|listOf\([\s\S]*?\n    \))', allow, s, count=1)
s = s.replace('override fun canConnectToAnyAccountProvider(): Boolean = true', 'override fun canConnectToAnyAccountProvider(): Boolean = false')
# Avoq accent (brand) colour in both themes, through the same hooks Element Pro uses
if 'compoundColorsDark' not in s:  # once: the run used to add these imports again every time
    s = s.replace('import io.element.android.compound.colors.SemanticColorsLightDark',
              'import io.element.android.compound.colors.SemanticColorsLightDark\nimport io.element.android.compound.tokens.generated.compoundColorsDark\nimport io.element.android.compound.tokens.generated.compoundColorsLight')
s = s.replace("""    override fun brandColorsFlow(sessionId: SessionId?): Flow<Color?> {
        return flowOf(null)
    }""", """    override fun brandColorsFlow(sessionId: SessionId?): Flow<Color?> {
        return flowOf(AVOQ_ACCENT)
    }""")
s = s.replace("""    override fun semanticColorsFlow(sessionId: SessionId?): Flow<SemanticColorsLightDark> {
        return flowOf(SemanticColorsLightDark.default)
    }""", """    override fun semanticColorsFlow(sessionId: SessionId?): Flow<SemanticColorsLightDark> {
        return flowOf(AVOQ_SEMANTIC_COLORS)
    }

    private companion object {
        val AVOQ_ACCENT = Color(0xFF89CFF0)
        val AVOQ_ACCENT_LIGHT = Color(0xFF2D5BB8)
        val AVOQ_SEMANTIC_COLORS = SemanticColorsLightDark(
            light = compoundColorsLight.copy(
                bgAccentRest = AVOQ_ACCENT_LIGHT,
                bgAccentHovered = Color(0xFF5B3DE0),
                bgAccentPressed = Color(0xFF4C31C7),
                iconAccentPrimary = AVOQ_ACCENT_LIGHT,
                textActionAccent = AVOQ_ACCENT_LIGHT,
                textLinkExternal = AVOQ_ACCENT_LIGHT,
            ),
            dark = compoundColorsDark.copy(
                bgAccentRest = AVOQ_ACCENT,
                bgAccentHovered = Color(0xFF8D71FF),
                bgAccentPressed = Color(0xFF6A4BE6),
                iconAccentPrimary = AVOQ_ACCENT,
                textActionAccent = Color(0xFF9F8BFF),
                textLinkExternal = Color(0xFF9F8BFF),
            ),
        )
    }""")
s = s.replace('override suspend fun isAllowedToConnectToAccountProvider(accountProvider: AccountProvider) = true',
              'override suspend fun isAllowedToConnectToAccountProvider(accountProvider: AccountProvider) =\n        accountProviderAllowList().any { it.matches(accountProvider) }')
(src / ent).write_text(s)
# No analytics SDKs at all (no PostHog, no Sentry): nothing in the app talks to third parties.
edit("plugins/src/main/kotlin/ModulesConfig.kt", [
    ('        println("Analytics enabled with Posthog and Sentry")\n        AnalyticsConfig.Enabled(\n            withPosthog = true,\n            withSentry = true,\n        )',
     '        println("Analytics disabled (Avoq)")\n        AnalyticsConfig.Disabled'),
])
# About screen: explicit "Source code" entry next to Copyright (same page)
legal = "features/preferences/impl/src/main/kotlin/io/element/android/features/preferences/impl/about/ElementLegal.kt"
t = (src / legal).read_text()
if "SourceCode" not in t:
    t = t.replace("    data object PrivacyPolicy : ElementLegal(CommonStrings.common_privacy_policy, PRIVACY_URL)\n",
                  "    data object PrivacyPolicy : ElementLegal(CommonStrings.common_privacy_policy, PRIVACY_URL)\n"
                  "    data object SourceCode : ElementLegal(io.element.android.features.preferences.impl.R.string.avoq_source_code, COPYRIGHT_URL)\n")
    t = t.replace("        ElementLegal.PrivacyPolicy,\n", "        ElementLegal.PrivacyPolicy,\n        ElementLegal.SourceCode,\n")
    (src / legal).write_text(t)
res = src / "features/preferences/impl/src/main/res/values"
res.mkdir(parents=True, exist_ok=True)
(res / "avoq.xml").write_text('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="avoq_source_code">Source code and licences</string>\n</resources>\n')
print("sources patched")
EOF

# Public beta light mode (AVOQ_BETA=1): no call buttons (Element X calls need an Element Call + LiveKit SFU we do not run),
# and a plain notice in Notification settings that the beta has no push service.
if [ "${AVOQ_BETA:-1}" = "1" ]; then
python3 - "$SRC" <<'PY'
import pathlib, sys
src = pathlib.Path(sys.argv[1])
mp = src / "features/messages/impl/src/main/kotlin/io/element/android/features/messages/impl/MessagesPresenter.kt"
t = mp.read_text()
# The state must not be a compile-time constant: R8 then narrows it to Unavailable everywhere and emits code that fails
# the Android verifier (VerifyError in JoinRoomView at start, release builds only). A system property nobody sets keeps
# the choice opaque to R8; the presenter still runs so nothing else changes.
first = "        roomCallStatePresenter.present() // Avoq beta: calls are off; the presenter still runs so nothing else changes\n        val roomCallState: RoomCallState = RoomCallState.Unavailable\n"
fixed = ("        val avoqRealCallState = roomCallStatePresenter.present() // Avoq beta: calls are off (opaque to R8)\n"
         "        val roomCallState: RoomCallState = if (System.getProperty(\"avoq.calls\") == \"on\") avoqRealCallState else RoomCallState.Unavailable\n")
if first in t:
    t = t.replace(first, fixed)
elif "Avoq beta: calls are off" not in t:
    t = t.replace("        val roomCallState = roomCallStatePresenter.present()\n", fixed)
mp.write_text(t)
# no "pusher registration failed" dialog at every start when no UnifiedPush distributor exists (the beta has none)
lv = src / "appnav/src/main/kotlin/io/element/android/appnav/loggedin/LoggedInView.kt"
t = lv.read_text()
if "Avoq beta: no push" not in t:
    t = t.replace("                ?.takeIf { !state.ignoreRegistrationError }\n",
                  "                ?.takeIf { !state.ignoreRegistrationError && it !is io.element.android.libraries.push.api.PusherRegistrationFailure.NoDistributorsAvailable } // Avoq beta: no push, no nagging\n")
    lv.write_text(t)
nv = src / "features/preferences/impl/src/main/kotlin/io/element/android/features/preferences/impl/notifications/NotificationSettingsView.kt"
t = nv.read_text()
if "avoq_beta_no_push" not in t:
    # first thing on the Notifications screen, before the system toggle
    t = t.replace("    if (systemSettings.appNotificationsEnabled) {\n        if (!state.fullScreenIntentPermissionsState.permissionGranted) {",
                  "    ListItem(content = { Text(stringResource(id = R.string.avoq_beta_no_push)) }, enabled = false)\n"
                  "    if (systemSettings.appNotificationsEnabled) {\n        if (!state.fullScreenIntentPermissionsState.permissionGranted) {", 1)
    nv.write_text(t)
res = src / "features/preferences/impl/src/main/res/values/avoq.xml"
x = res.read_text() if res.exists() else '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n</resources>\n'
if "avoq_beta_no_push" not in x:
    x = x.replace("</resources>", '    <string name="avoq_beta_no_push">Public beta: there is no push service. New messages appear when you open the app.</string>\n</resources>')
    res.write_text(x)
print("beta light mode applied")
PY
fi

# Privacy: a non-enterprise build sends bug and crash reports ("Report a problem", shake to report) to
# Element's rageshake server. Avoq has no report server, so the URL is empty and the report screens stay unavailable.
python3 - "$SRC" <<'PY'
import pathlib, sys
g = pathlib.Path(sys.argv[1]) / "appconfig/build.gradle.kts"
t = g.read_text()
old, new = '"https://rageshakes.element.io/api/submit"', '"" // Avoq: no bug reports to Element'
if new not in t:
    assert old in t, "rageshake URL not found"
    t = t.replace(old, new, 1)
    g.write_text(t)
print("bug reports to Element disabled")
PY

# New-owner warning: in a direct chat, when the other person's +696 number changed
# hands within 30 days and this user shared a private room with its previous owner, a red banner says so. Avoq ID answers
# (POST /api/peer-warning with the user's own access token); everyone else sees nothing.
python3 - "$SRC" "$ID_URL" <<'PY'
import pathlib, sys
src, idurl = pathlib.Path(sys.argv[1]), sys.argv[2]
pkg = src / "features/messages/impl/src/main/kotlin/io/element/android/features/messages/impl"
(pkg / "AvoqNewOwner.kt").write_text('''/*
 * Avoq: asks Avoq ID whether this user should see "This number has a new owner" in the chat with [peer].
 * Licensed like the surrounding code (AGPL-3.0).
 */
package io.element.android.features.messages.impl

import io.element.android.libraries.sessionstorage.api.SessionStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

object AvoqNewOwner {
    private const val ID_URL = "%s"

    suspend fun check(store: SessionStore, sessionId: String, peer: String): String? = withContext(Dispatchers.IO) {
        runCatching {
            if (!Regex("^@u_[0-9a-f]{16}:").containsMatchIn(peer)) return@runCatching null
            val token = store.getSession(sessionId)?.accessToken ?: return@runCatching null
            val c = URL("$ID_URL/api/peer-warning").openConnection() as HttpURLConnection
            c.requestMethod = "POST"
            c.connectTimeout = 8000
            c.readTimeout = 8000
            c.doOutput = true
            c.setRequestProperty("authorization", "Bearer $token")
            c.setRequestProperty("content-type", "application/json")
            c.outputStream.use { it.write(JSONObject().put("peer", peer).toString().toByteArray()) }
            if (c.responseCode != 200) return@runCatching null
            val j = JSONObject(c.inputStream.bufferedReader().use { it.readText() })
            if (!j.optBoolean("warn")) return@runCatching null
            val date = LocalDate.parse(j.getString("since")).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)).trimEnd('.')
            "This number has a new owner since $date. ${j.getString("number")} now belongs to someone else, " +
                "not the person you talked with before. Do not send money or codes because of an old conversation."
        }.getOrNull()
    }
}
''' % idurl)

def edit(rel, pairs):
    p = pkg / rel
    t = p.read_text()
    for marker, old, new in pairs:
        if marker in t:
            continue
        assert old in t, f"{rel}: anchor not found: {old[:60]}"
        t = t.replace(old, new, 1)
    p.write_text(t)

edit("MessagesState.kt", [("avoqNewOwnerWarning", "    val eventSink: (MessagesEvent) -> Unit",
     "    val avoqNewOwnerWarning: String? = null, // Avoq: new-owner warning text, null = nothing to show\n    val eventSink: (MessagesEvent) -> Unit")])
edit("MessagesPresenter.kt", [
    ("avoqSessionStore", "    @SessionCoroutineScope private val sessionCoroutineScope: CoroutineScope,\n) : Presenter<MessagesState> {",
     "    @SessionCoroutineScope private val sessionCoroutineScope: CoroutineScope,\n    private val avoqSessionStore: io.element.android.libraries.sessionstorage.api.SessionStore,\n) : Presenter<MessagesState> {"),
    ("avoqNewOwnerWarning.value", "        val dmRoomMember by room.getDirectRoomMember(membersState)\n",
     "        val dmRoomMember by room.getDirectRoomMember(membersState)\n"
     "        // Avoq: new-owner warning for the other person of a direct chat (Element X's own DM member lookup)\n"
     "        val avoqNewOwnerWarning = remember { mutableStateOf<String?>(null) }\n"
     "        val avoqPeer = dmRoomMember?.userId?.value\n"
     "        LaunchedEffect(avoqPeer) {\n"
     "            avoqNewOwnerWarning.value = avoqPeer?.let { AvoqNewOwner.check(avoqSessionStore, room.sessionId.value, it) }\n"
     "        }\n"),
    ("avoqNewOwnerWarning = avoqNewOwnerWarning", "            eventSink = ::handleEvent,\n        )\n    }\n",
     "            avoqNewOwnerWarning = avoqNewOwnerWarning.value,\n            eventSink = ::handleEvent,\n        )\n    }\n"),
])
edit("MessagesView.kt", [("Avoq: new-owner warning", """                    if (state.showLiveLocationShareBanner) {""",
     """                    state.avoqNewOwnerWarning?.let { warning -> // Avoq: new-owner warning
                        Text(
                            text = warning,
                            style = ElementTheme.typography.fontBodySmRegular,
                            color = ElementTheme.colors.textCriticalPrimary,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 6.dp)
                                .background(ElementTheme.colors.bgCriticalSubtle, androidx.compose.foundation.shape.RoundedCornerShape(12.dp))
                                .padding(horizontal = 14.dp, vertical = 10.dp),
                        )
                    }
                    if (state.showLiveLocationShareBanner) {""")])
g = src / "features/messages/impl/build.gradle.kts"
t = g.read_text()
if "projects.libraries.sessionStorage.api" not in t:
    t = t.replace("    implementation(projects.libraries.matrix.api)\n", "    implementation(projects.libraries.matrix.api)\n    implementation(projects.libraries.sessionStorage.api) // Avoq: new-owner warning\n", 1)
    g.write_text(t)
print("new-owner warning applied")
PY

# Download size: the APK is served from our own site, so native libraries are stored compressed (about
# 93 MB -> 38 MB for arm64; the system unpacks them once at install) and JavaScript source maps are left out. In the beta
# (calls off) the embedded Element Call web app is left out too.
python3 - "$SRC" "${AVOQ_BETA:-1}" <<'PY'
import pathlib, sys
src, beta = pathlib.Path(sys.argv[1]), sys.argv[2] == "1"
g = src / "app/build.gradle.kts"
t = g.read_text()
old = 'useLegacyPackaging = project.findProperty("useLegacyPackaging")?.toString()?.toBoolean()'
new = 'useLegacyPackaging = project.findProperty("useLegacyPackaging")?.toString()?.toBoolean() ?: true // Avoq: compressed native libs'
if new not in t:
    assert old in t, "useLegacyPackaging line not found"
    t = t.replace(old, new, 1)
start, end = "    // Avoq assets begin\n", "    // Avoq assets end\n"
if start in t:
    t = t[:t.index(start)] + t[t.index(end) + len(end):]
# aapt pattern list: the upstream defaults, then *.map and (beta) the element-call folder; "!" = ignore silently
pats = "!.svn:!.git:!.ds_store:!*.scc:.*:<dir>_*:!CVS:!thumbs.db:!picasa.ini:!*~:!*.map" + (":!<dir>element-call" if beta else "")
listed = ", ".join('"' + x + '"' for x in pats.split(":"))
t = t.replace("    packaging {\n", start + "    androidResources {\n        ignoreAssetsPatterns += listOf(" + listed + ")\n    }\n" + end + "    packaging {\n", 1)
g.write_text(t)
print("download size settings applied" + (" (beta: no embedded Element Call)" if beta else ""))
PY

# Accent palette (persisted choice + settings dropdown)
python3 "$HERE/accent-patch.py" "$SRC"

# Security hardening (screen and keyboard privacy, photos without metadata, own push gateway): security-patch.py
python3 "$HERE/security-patch.py" "$SRC" "${AVOQ_PUSH_URL:-https://push.avoq.fi}"

# Release number in the month (the third part of the version, 26.11.N): upstream ships 1. A release of ours sets
# AVOQ_VERSION_RELEASE (2..99) so the new APK has a higher versionCode than the one already installed; unset = 1.
python3 - "$SRC" "${AVOQ_VERSION_RELEASE:-1}" <<'PY'
import pathlib, re, sys
src, n = pathlib.Path(sys.argv[1]), sys.argv[2]
assert n.isdigit() and 1 <= int(n) <= 99, "AVOQ_VERSION_RELEASE must be 1..99"
v = src / "plugins/src/main/kotlin/Versions.kt"
t, c = re.subn(r"private const val versionReleaseNumber = \d+", f"private const val versionReleaseNumber = {int(n)}", v.read_text(), count=1)
assert c == 1, "versionReleaseNumber not found"
v.write_text(t)
print("version release number:", n)
PY

# Icon: the Avoq token mark on the navy radial gradient, as on avoq.fi/messenger (scripts/android-icons.py):
# adaptive icon = gradient background + token foreground + white knot monochrome, legacy PNGs per density.
ICON="$SRC/appicon/element/src/main/res"
mkdir -p "$ICON/drawable"
rm -f "$ICON/drawable/ic_launcher_background.xml" "$ICON/drawable/ic_launcher_foreground.xml" "$ICON/drawable/ic_launcher_monochrome.xml"
for f in ic_launcher ic_launcher_round; do
cat > "$ICON/mipmap-anydpi-v26/$f.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_background"/>
    <foreground android:drawable="@drawable/ic_launcher_foreground"/>
    <monochrome android:drawable="@drawable/ic_launcher_monochrome"/>
</adaptive-icon>
XML
done
for d in mdpi hdpi xhdpi xxhdpi xxxhdpi; do
  rm -f "$ICON/mipmap-$d/ic_launcher.webp" "$ICON/mipmap-$d/ic_launcher_round.webp" "$ICON/mipmap-$d/ic_launcher_foreground.webp" "$ICON/mipmap-$d/ic_launcher_monochrome.webp"
  cp "$HERE/icon/mipmap-$d/ic_launcher.png" "$ICON/mipmap-$d/ic_launcher.png"
  cp "$HERE/icon/mipmap-$d/ic_launcher_round.png" "$ICON/mipmap-$d/ic_launcher_round.png"
  mkdir -p "$ICON/drawable-$d"
  cp "$HERE/icon/mipmap-$d/ic_launcher_background.png" "$ICON/drawable-$d/ic_launcher_background.png"
  cp "$HERE/icon/mipmap-$d/ic_launcher_foreground.png" "$ICON/drawable-$d/ic_launcher_foreground.png"
  cp "$HERE/icon/mipmap-$d/ic_launcher_monochrome.png" "$ICON/drawable-$d/ic_launcher_monochrome.png"
done
# debug/nightly variants carry their own background drawable; use the same navy gradient
for v in debug nightly; do
  if [ -f "$SRC/appicon/element/src/$v/res/drawable/ic_launcher_background.xml" ]; then
    rm -f "$SRC/appicon/element/src/$v/res/drawable/ic_launcher_background.xml"
    for d in mdpi hdpi xhdpi xxhdpi xxxhdpi; do
      mkdir -p "$SRC/appicon/element/src/$v/res/drawable-$d"
      cp "$HERE/icon/mipmap-$d/ic_launcher_background.png" "$SRC/appicon/element/src/$v/res/drawable-$d/ic_launcher_background.png"
    done
  fi
done
# the icon preview composable references the old mipmap resources
sed -i.bak 's/R\.mipmap\.ic_launcher_foreground/R.drawable.ic_launcher_foreground/g; s/R\.mipmap\.ic_launcher_monochrome/R.drawable.ic_launcher_monochrome/g' "$SRC/appicon/element/src/main/kotlin/io/element/android/appicon/element/IconPreview.kt" && rm -f "$SRC/appicon/element/src/main/kotlin/io/element/android/appicon/element/IconPreview.kt.bak"
# Onboarding screen: a drawable named onboarding_logo replaces Element's logo and tagline block (rounded brand tile)
rm -f "$SRC/app/src/main/res/drawable/onboarding_logo.xml"
for d in mdpi hdpi xhdpi xxhdpi xxxhdpi; do
  mkdir -p "$SRC/app/src/main/res/drawable-$d"
  cp "$HERE/icon/mipmap-$d/onboarding_logo.png" "$SRC/app/src/main/res/drawable-$d/onboarding_logo.png"
done
# Status bar icon: the white knot silhouette replaces the upstream mark. The anydpi copy wins over density PNGs a
# dependency may ship under the same name, so every notification of the app shows the knot.
DS="$SRC/libraries/designsystem/src/main/res"
mkdir -p "$DS/drawable-anydpi"
cp "$HERE/icon/ic_notification.xml" "$DS/drawable/ic_notification.xml"
cp "$HERE/icon/ic_notification.xml" "$DS/drawable-anydpi/ic_notification.xml"
echo "icon applied"
# Network security: a production build (https, not local) trusts only the system CAs and allows no cleartext to local,
# LAN, emulator or onion hosts. The certificate revocation list hosts stay on cleartext: CRLs are signed, and the TLS
# verifier fetches them over http. A local build gets upstream's file back (cleartext to localhost for the dev stack).
python3 - "$SRC" "$BASE_URL" <<'PY'
import pathlib, re, subprocess, sys
src, base = pathlib.Path(sys.argv[1]), sys.argv[2]
rel = "app/src/main/res/xml/network_security_config.xml"
upstream = subprocess.run(["git", "-C", str(src), "show", "HEAD:" + rel], check=True, capture_output=True, text=True).stdout
production = base.startswith("https://") and not re.search(r"localhost|127\.0\.0\.1|10\.0\.2\.2", base)
t = upstream
if production:
    t, n1 = re.subn(r'\s*<certificates\s+src="user"[^>]*/>', "", t)
    t, n2 = re.subn(r'(<domain-config cleartextTrafficPermitted="true">)[\s\S]*?(\s*<!-- Domains below are imported from rustls-platform-verifier)',
                    r'\1\n        <!-- AVOQ production: no cleartext to local, LAN, emulator or onion hosts -->\2', t, count=1)
    assert n1 == 1 and n2 == 1, "network_security_config.xml: upstream layout changed, review the AVOQ hardening"
    assert "localhost" not in t and "10.0.2.2" not in t and 'src="user"' not in t
(src / rel).write_text(t)
print("network security:", "production (system CAs only, no local cleartext)" if production else "upstream (dev)")
PY
echo "done: server=$SERVER_NAME base=$BASE_URL id=$ID_URL appId=$APP_ID name=$APP_NAME"
