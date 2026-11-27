# Avoq Messenger

Avoq Messenger is a private messenger built on the Matrix protocol. Messages are end-to-end encrypted, the server
forgets them after 72 hours, and an account needs no email address and no password: you sign in with a one-time
code from a Telegram bot. Holders of a +696 number can sign in with a wallet signature once the numbers contract
is live.

This repository is the source of the published builds and of the server-side changes behind them, so that anyone
can check what the apps and the server actually do.

## What is here

| Path | What it is |
|---|---|
| `patches/` | Our changes to Element Web, Element X Android and the Tuwunel homeserver, as patches against exact upstream versions |
| `clients/web/`, `clients/android/` | Configuration, assets and scripts that turn the upstream clients into the Avoq builds |
| `services/avoq-id/` | Avoq ID: the sign-in service (OpenID Connect provider) and the +696 number portal, with its tests |
| `infra/` | Server templates: homeserver configuration, retention and media purge timers, backup scripts |
| `scripts/` | Build scripts for the web client and the Android release |
| `UPSTREAM.md` | The exact upstream commits each build is made from |

## Privacy properties you can verify

- **72 hour retention.** `patches/tuwunel-avoq.patch` adds a retention worker that removes timeline events older
  than the configured period; `infra/tuwunel.toml.template` sets it to 72 hours, and
  `infra/systemd/tuwunel-media-purge.timer` deletes media of the same age every hour.
- **What Avoq ID stores.** A Telegram sign-in identity is kept only as a keyed hash (HMAC-SHA256 with a
  server-side secret), never the Telegram ID, a phone number or a name. See `services/avoq-id/src/auth/`.
  Wallet addresses are different: once the +696 numbers contract is live and you link a wallet, its address is
  stored as it is, because it is public blockchain data and the service must match it to the numbers it owns.
  A +696 number, the wallet that holds it and the Messenger account that shows it can therefore be linked by
  anyone, as on the chain itself. An account that only uses a @username has no wallet on record.
- **Account deletion.** `services/avoq-id/src/accountDelete.ts` removes the account and deactivates the Matrix
  user.
- **Backups expire.** `infra/backup/avoq-backup.sh` encrypts every archive and enforces the lifetimes stated in
  the privacy policy.

## Building

1. Clone each upstream project at the commit listed in `UPSTREAM.md` into `vendor/<name>`.
2. Apply the patch or run the apply script named there.
3. Web: `scripts/build-production.sh --dry-run`, then `scripts/build-web-deploy.sh`.
   Android: `scripts/release-android-prod.sh` (needs your own signing key).

Avoq ID:

```sh
cd services/avoq-id
pnpm install
pnpm test
pnpm start
```

Configuration is read from the environment; `infra/env/avoq-id.env.template` lists every setting.

## Licence

- Code written for Avoq: AGPL-3.0-only, see `LICENSE`.
- Patches follow the licence of the project they change, see `NOTICE.md`.
- The Avoq name, logo, icons and artwork are not open source. All rights reserved, see `TRADEMARKS.md`.
  A fork must use its own name and artwork.

## Security

Please report security issues privately to contact@avoq.fi before disclosing them.
