# Production layout

Templates for running the Avoq services on your own host. Replace the placeholders with your own domains and accounts.
All files assume one Linux host (Debian 12 or Ubuntu 24.04), plain systemd, no Docker.

```
<app.domain>        Element Web static files (Caddy, file_server)      clients/web + vendor/element-dist
<matrix.domain>     Tuwunel :8008 behind Caddy                           vendor/tuwunel binary
696.avoq.fi         Avoq ID :4100 behind Caddy (OIDC, portal, markets)   services/avoq-id
<turn.domain>       coturn :3478/udp+tcp, :5349/tls, relay 49160-49999   infra/coturn
```

## Files

- `Caddyfile.template`: TLS, headers, reverse proxies, Matrix well-known.
- `systemd/avoq-id.service`, `systemd/tuwunel.service`, `systemd/coturn.service`: hardened units
  (dedicated users, read-only filesystem, private tmp, no new privileges).
- `env/avoq-id.env.template`: every setting Avoq ID reads, with notes on which are secrets.
- `tuwunel.toml.template`: production homeserver config (federation off, SSO only, TURN, auto-join rooms).
- `coturn/turnserver.conf.template`.

## Order of operations

1. Domains at the registrar and DNS at Cloudflare under the project's accounts.
2. Host: create users `avoq-id`, `tuwunel`, `turnserver`; copy binaries and files; `systemctl enable --now`.
3. Secrets on the host only: Avoq ID data dir (pepper, cookie and session keys, OIDC signing key, Tuwunel
   client secret), allocator private key (a fresh key; set as `allocator` at contract deployment), SMS
   provider credentials, coturn static secret (same as `turn_secret` in Tuwunel).
4. Contracts: `forge script script/Deploy.s.sol:DeployMainnet` from a hardware or keystore account with
   `AVOQ_GOVERNOR`, `AVOQ_ALLOCATOR`, `AVOQ_TREASURY` set to the Safe and the allocator address; verify
   source on Etherscan from the standard JSON input; set `NUMBERS_ADDRESS` and `NUMBERS_DEPLOY_BLOCK` in
   Avoq ID.
5. Create the service account and the public rooms on the production homeserver; add `auto_join_rooms`.
6. Backups and monitoring: `infra/backup/avoq-backup.sh` (nightly, age-encrypted, timer `avoq-backup.timer`;
   Tuwunel's RocksDB backup engine runs on every SIGUSR2 together with the media purge), restore drill in
   `infra/backup/restore.md`; `infra/monitor/avoq-health.sh` every minute posts state changes to an internal Matrix
   room through the service account (no third-party monitoring).

## Public beta light mode

- No calls: `turn_*` removed from the Tuwunel config, `coturn.service` not installed in the beta, call buttons
  hidden in all clients (`AVOQ_BETA=1`, the default in the apply scripts).
- Small uploads only: Tuwunel `max_request_size = "2 MiB"`, Caddy `request_body max_size 3MB`.
- No push service: nothing from `infra/push/` is deployed; the apps say so in settings and on `/beta`.
- Rate limits: Caddy rate-limit zones (see template; needs `xcaddy build --with github.com/mholt/caddy-ratelimit`),
  Tuwunel `oidc_rc_*` and `media_rc_*`, Avoq ID per-IP and per-phone limits plus the signup waiting room
  (`BETA_SIGNUP_CAP_PER_DAY`, invite codes) for `500 → 5,000 → 20,000 → open` waves.
- Presence is off (`allow_local_presence = false` and both federation directions; the web client lists the homeserver
  as `false` in `enable_presence_by_hs_url`): nobody's online status or last activity is recorded or shown.
- Retention: 72 h for media (`tuwunel-media-purge.timer`, SIGUSR2 + `admin_signal_execute`; current profile pictures
  and room icons are kept, Tuwunel patch change 7) and for messages
  (Tuwunel patch, `message_retention_seconds`). An empty media purge is a success in Tuwunel 1.9.4, so the
  purge and the RocksDB backup on the same signal never block each other.
- Backup lifetimes match the promise: the Tuwunel archive (whole database incl. the 72 h message window, and media) is
  kept one night locally and off-host; the Avoq ID archive (accounts, keys, no messages) 14 days. So a message exists at
  most 72 h live + up to 26 h in the encrypted backup rotation (hourly RocksDB set, kept 1, then one nightly archive
  deleted by the next night's run, also off-host through `BACKUP_PRUNE_REMOTE`; the Avoq ID archives are deleted off-host
  after 14 days by `BACKUP_PRUNE_REMOTE_ID`, and the script ends with an error when an upload is configured without both). On the off-host bucket turn OFF object versioning, soft delete / trash
  and any retention lock, and set a lifecycle rule that expires `tuwunel-*` after 1 day and `avoq-id-*` after 14 days;
  the local `find -delete` in the script cannot reach copies the provider keeps on its own.

## Hardening checklist

- Caddy: HSTS, `X-Content-Type-Options`, `Referrer-Policy`, CSP for the web app as in the template.
- Tuwunel: `allow_federation = false`, `login_with_password = false`, registration only via SSO,
  `url_preview` disabled, media retention limits, admin room notices on, rate limits default.
- Avoq ID: `AVOQ_ID_DEV=0` (removes the dev wallet and on-page codes; the pepper, cookie key and session key are then
  required and never generated), the Telegram sign-in bot (`TELEGRAM_LOGIN_BOT_*`), `SMS_PROVIDER=none` in the beta,
  listening on 127.0.0.1 only (`AVOQ_ID_BIND`), `secure`
  cookies behind TLS (automatic when dev mode is off), `oidc_registration_allowed_redirect_hosts` in
  Tuwunel limited to the app domain.
- coturn: `denied-peer-ip` ranges as in the template, quotas, TLS only on 5349, no CLI.
- Host: ufw allow 80/443, 3478 udp+tcp, 5349, 49160-49999 udp; everything else closed; unattended
  security upgrades; SSH keys only.
