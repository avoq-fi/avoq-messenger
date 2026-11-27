# Patches

- `tuwunel-avoq.patch`: cumulative diff against Tuwunel **v1.9.4** (commit f473d9a4, git archive sha256
  `530e12ebc116cef040341eab28161104e642a3d9535764290b3d7128cc4db4db`, source reviewed). Seven
  changes, each small (the 1.8.0 patch had nine; four are now upstream features or settings):
  1. User directory: a search term made of digits (with optional `+`, spaces, dashes) is compared by digit
     sequence against display names, so "69639605176", "+696 3960" and "696-3960-5176" all find "+696 3960 5176".
  2. Config check: `max_request_size` below 10 MiB is accepted when `allow_federation = false` (beta upload cap 2 MiB).
  3. Message retention (`message_retention_seconds`, `retention_interval_seconds`): the retention worker also removes
     timeline events older than the period from every room (PDU body, event-id and timestamp indexes, search tokens).
     State events are never removed. `timeline::delete_pdu` added. The worker reads the period when it wakes: after a
     change, restart (a config reload alone waits for the next run).
  4. `max_room_creations_per_day`: per-user daily cap on `createRoom` (appservices and admins exempt). A reverse proxy
     only sees IP addresses, so the per-user count stays in the server.
  5. Local development only: OAuth client registration accepts `http://localhost` / `127.0.0.1` for web clients and
     the scheme `localhost` for the local app builds (only when the client's own URI is on localhost); the code
     hand-back accepts that scheme with the same "Continue" page production apps get. Production schemes are
     reverse-DNS (e.g. `org.example.id`) and take the upstream path unchanged.
  6. Server pages (sign-in "Finish signing in" / "Continue sign-in", device approval, account pages) in the Avoq
     look: Midnight Navy `#070e1d` and Ice Blue `#89cff0`, in light and dark mode, appended to `account.css` and
     `sso.css`, so nothing flashes white inside the dark apps.
  7. Media purge keeps avatars: `media delete-range` (the hourly 72 h purge) never removes the current avatar of a
     user profile or the current icon (`m.room.avatar`) of a room, with their thumbnails. Everything else, chat
     pictures, videos and files, and an avatar that was replaced, still goes after 72 h (`media::avatars_in_use`).
  Replaced by upstream 1.9.4:
  - display name lock (old 4) -> setting `enable_set_displayname = false`;
  - admin sets another user's name (old 9) -> admin command `users set-profile-key <user> displayname -- "<json>"`,
    which Avoq ID now sends through the admin room (falls back to the old profile API when talking to 1.8.0);
  - name copied on every SSO login (old 1) -> SSO registration sets it; Avoq ID pushes the name 15 s after every login
    and on every change;
  - `media delete-range` with nothing eligible (old 8) -> no longer an error upstream.
  New in 1.9.4 and switched on: sign in with a QR code (`rendezvous_enabled`, MSC4108/MSC4388 + OAuth device grant).
  Build: `cd vendor/tuwunel-next && git apply ../../patches/tuwunel-avoq.patch && cargo build --release --locked`
  (dependencies fetched with `cargo fetch --locked`, then `--offline`).
- `tuwunel-avoq-1.8.0.patch`: the previous patch against v1.8.0 (commit 55d59989), kept for rollback. Nine changes:
  SSO name sync, loopback OIDC registration, digit search, `lock_displayname`, upload cap check, message retention,
  room creation cap, quiet `media delete-range`, admin sets another user's name.
- `element-x-android-0001-avoq-branding.patch`: snapshot of what `clients/android/apply-avoq.sh` produces
  (text files only); the script is the source of truth.
- No iOS app is distributed; its changes will be published in the same way when a build is.
