# Avoq Android app

Element X Android (`vendor/element-x-android`, tag v26.11.1, AGPL-3.0) with the smallest possible set of
changes, applied by `apply-avoq.sh`:

- package `com.avoq.messenger` (debug builds add `.debug`), name "Avoq", Avoq launcher icon;
- OAuth client metadata points at Avoq ID (`client_uri`, logo);
- only the Avoq homeserver is offered and accepted at sign-in (`DefaultEnterpriseService` allow-list);
- Firebase push excluded (UnifiedPush only, no Google services); Element deep links off.
- privacy hardening (`security-patch.py`, whole Kotlin files in `kotlin/`):
  - screen: screenshots, screen recording and the recent-apps preview blocked by default ("Block screenshots" in
    Settings). The flag is set synchronously for every activity before it is created (main window, call screens,
    incoming call, link trampoline, PIN pad), so the first frame of a cold start is covered too;
  - notifications: "Hide notification content" (Settings, on by default): a notification says only that something
    arrived, with no sender, chat name, text, picture or avatar, and no conversation shortcut is published. This
    covers the notification shade and the heads-up banner on an unlocked phone. Incoming call notifications still
    show the caller. Message notifications are also private on the lock screen;
  - keyboard: incognito (`IME_FLAG_NO_PERSONALIZED_LEARNING`) on the message composers and on every Compose text
    field (searches, profile and room names, polls, reports), through one interceptor at the root of the UI;
  - media: the first bytes of a file decide what it is, before its name or declared type is looked at. Every photo
    is re-encoded without metadata (messages, "send as file", avatars, room icons; sent as image.jpg / image.png /
    image.gif); camera RAW, JPEG 2000, PSD and other pictures that cannot be decoded are refused whatever they are
    called. Video is transcoded to a clean MP4; a video that cannot be transcoded, and any MP4 / QuickTime file sent
    as a file or as audio, is cleaned in place (`AvoqIsoMediaCleaner`: udta, meta, XMP, data tracks, unused media
    bytes, times and encoder names removed, samples untouched) and sent as video.mp4 / video.mov / audio.m4a, or
    refused when it cannot be checked (fragmented files, other containers). The original is never sent as it is.
    Not covered: metadata inside the encoded pictures and sound themselves (for example the encoder's own
    identification in an H.264 or AAC stream), tags of MP3/Ogg/FLAC audio files, and SVG files on Android;
  - push: UnifiedPush only through our own push server: an endpoint must be `https` on the default port of that
    host, endpoints stored by an earlier version are checked again at every start and withdrawn if they are not.
- duress PIN (Settings > Screen lock, PINs are 6 digits): a second PIN of the same length, different from the PIN.
  Typed on the lock screen it erases the app at once without asking, offline too. Order: a marker file (a process
  killed in the middle finishes the wipe at its next start, before anything else runs), notifications on screen and
  conversation shortcuts, the push registration at the distributor, every Android Keystore key of the app, all app
  files in both storage areas and the external app folders, a best-effort server logout when online, then a fresh
  process on the sign-in screen. Nothing of it is written to a log. Avoq ID asks for a new sign-in on every
  authorization request, so the browser of a wiped phone cannot open the account again. Setting the duress PIN
  turns biometric unlock off (the switch stays, with a warning); a new or removed PIN clears it.

Everything else is upstream. Because the client is AGPL, the modified source must be offered to users of a
distributed build: the patch script is the complete list of modifications, and this
repository is where it is published together with the exact upstream version (`UPSTREAM.md`).

## Build (local, debug, no accounts)

```
export JAVA_HOME=<path to a JDK 21>          # or have java 21 on PATH
export ANDROID_HOME=<path to the Android SDK>
clients/android/apply-avoq.sh                 # defaults: localhost stack
cd vendor/element-x-android && ./gradlew :app:assembleFdroidDebug
```

APK: `vendor/element-x-android/app/build/outputs/apk/fdroid/debug/`.

## Run against the local stack in an emulator

The app talks to `localhost`, so forward the emulator's localhost to the host:

```
adb reverse tcp:8008 tcp:8008   # Tuwunel
adb reverse tcp:4100 tcp:4100   # Avoq ID (login pages, portal, markets)
adb install -r <apk>
```

Sign-in opens Avoq ID in a Custom Tab; the phone code is printed by the Avoq ID log in dev mode.

## Production

Run `apply-avoq.sh` with `AVOQ_SERVER_NAME=<matrix.domain> AVOQ_BASE_URL=https://<matrix.domain>
AVOQ_ID_URL=https://696.avoq.fi`, build the `release` type with a signing key held by the project, and
publish it under the project's accounts.

## Release signing (no store accounts)

The release key and its password live only on the build machine, outside git (`release.sh` says where it
expects them). Losing the key means a new app identity, so back it up offline.

```
clients/android/release.sh          # builds the fdroid flavour (no Google services), zipaligns, signs, verifies
```

The signed APKs land in `dist/android/` and are offered as a direct download with their SHA-256 checksums.
`ANDROID_HOME` must point at the Android SDK; `JAVA_HOME` is used when set.
