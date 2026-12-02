# Push notifications without Google or Apple accounts of our own

The apps contain no Firebase. Android uses UnifiedPush; iOS uses APNs through a push gateway.

## Android: UnifiedPush with our own ntfy server

- Run ntfy (Apache-2.0 / GPL-2.0 dual licensed, single Go binary) on `<push.domain>` with
  `infra/push/ntfy-server.yml`. It is both the UnifiedPush distributor backend and the Matrix push gateway
  (ntfy implements `/_matrix/push/v1/notify`, so no Sygnal is needed for Android).
- Users install the ntfy Android app from F-Droid (or we ship the APK from our site) and point it at
  `<push.domain>`; Element X Android then offers it as the push distributor. For a seamless v1.1 the
  distributor can be embedded in the Avoq app itself (UnifiedPush "embedded FCM-less distributor" pattern);
  tracked as a follow-up.
- Tuwunel needs nothing extra: the app registers a pusher whose gateway URL points at `<push.domain>`.
  Element X Android reads the default gateway from `unifiedPushDefaultPushGateway()` in the enterprise
  service; `apply-avoq.sh` can set it to `https://<push.domain>/_matrix/push/v1/notify` when the domain exists.
- Privacy: the push body contains only the event id and room id (Element X default); the device fetches the
  encrypted event itself.

## iOS: APNs through Sygnal

- APNs requires the project's Apple developer team and an APNs key (.p8). Run Sygnal
  (`infra/push/sygnal.yaml.template`) on `<push.domain>` and point the app's push gateway at `https://<push.domain>`.
- The NSE (notification service extension) decrypts locally, as in Element X.

## Access rules

Run ntfy with `auth-default-access: deny-all` and open only the UnifiedPush topics (`up*`) to anonymous clients; let
only the homeserver publish (in the reverse proxy) and keep subscribing (GET) open. The app sends pushers with
`format: event_id_only`, so a push carries event id, room id, unread count and a per-device secret only, and the
Android app accepts endpoints on its own push server only (see `clients/android/security-patch.py`). The exact
production values are kept with the operations notes, outside this repository.

## Status

Templates only: adapt the addresses and secrets to your own deployment.
