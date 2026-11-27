# Avoq Android app

Element X Android (`vendor/element-x-android`, tag v26.11.1, AGPL-3.0) with the smallest possible set of
changes, applied by `apply-avoq.sh`:

- package `com.avoq.messenger` (debug builds add `.debug`), name "Avoq", Avoq launcher icon;
- OAuth client metadata points at Avoq ID (`client_uri`, logo);
- only the Avoq homeserver is offered and accepted at sign-in (`DefaultEnterpriseService` allow-list);
- Firebase push excluded (UnifiedPush only, no Google services); Element deep links off.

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
