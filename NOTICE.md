# Licences and notices

## Code written for Avoq

Copyright (c) 2026 Avoq.

The code written for Avoq in this repository (`services/`, `scripts/`, `infra/`, and the apply scripts, build
scripts and configuration under `clients/`) is licensed under the GNU Affero General Public License, version 3
only (AGPL-3.0-only). The full text is in `LICENSE`.

In short: you may use, study, change and share this code, but every changed version you distribute, or let
people use over a network, must be published under the same licence with its complete source.

### Not covered by the AGPL: brand and design files

The AGPL grant above does **not** extend to the following files, wherever they sit in the tree. They are
**all rights reserved** and are included only so that the published builds can be reproduced exactly
(see `TRADEMARKS.md`):

- everything under `services/avoq-id/public/avoq/`: the logo files and the +696 number card design
  (`card/template.html`, `card/materials.json`, `card/hero-knot.js`), in whatever form, source or data;
- `brand/`, `clients/android/icon/` and `clients/web/avoq/`.

Third-party files inside those folders keep their own licences: the Poppins fonts (SIL OFL 1.1) and
`card/vendor/mp4mux.min.mjs` (MPL-2.0), both described below. A fork must replace the reserved files with its
own name and artwork; the rest of `services/avoq-id/` runs without them apart from the card view.

## Patches to upstream projects

The files under `patches/` and the files the apply scripts add to the forked clients are derivative works of
the upstream projects and carry the upstream licences:

| Component | Upstream | Version / commit | Licence | Our changes | Distributed to users? | Obligation |
|---|---|---|---|---|---|---|
| Avoq web app | https://github.com/element-hq/element-web | v1.12.35 (7001d81e) | AGPL-3.0-only (or Element commercial) | `patches/element-web-avoq.patch`, config and assets in `clients/web/` | yes, served over the network | AGPL section 13: offer the complete corresponding source to every user (link in Help and on the sign-in page: `/source`) |
| Avoq Android app | https://github.com/element-hq/element-x-android | v26.11.1 (3a61e4fd) | AGPL-3.0-only (or Element commercial) | `clients/android/apply-avoq.sh`, `accent-patch.py`, assets; snapshot `patches/element-x-android-0001-avoq-branding.patch` | yes, signed APK | AGPL section 6: complete corresponding source for the distributed build (upstream tag, patch, scripts), licence text, "Source code" entry in About |
| Homeserver | https://github.com/matrix-construct/tuwunel | v1.9.4 (f473d9a4) | Apache-2.0 | `patches/tuwunel-avoq.patch` (`patches/tuwunel-avoq-1.8.0.patch` is the earlier version, kept for reference) | no (server side) | keep licence and notices; publishing the patch is voluntary (we do, so the 72 hour retention can be checked) |
| oidc-provider, express, better-sqlite3, viem | npm | `services/avoq-id/pnpm-lock.yaml` | MIT | none | no (server side) | keep notices |

An iOS app is not distributed. Its sources will be published in the same way when a build is.

## Mediabunny (MP4 multiplexer in the number card)

`services/avoq-id/public/avoq/card/vendor/mp4mux.min.mjs` (served as `/avoq/card/vendor/mp4mux.min.mjs`) is the
tree-shaken MP4 multiplexer of Mediabunny 1.65.2, MPL-2.0, https://github.com/Vanilagy/mediabunny. It is unmodified
upstream code in compiled form; its source is the npm package `mediabunny@1.65.2`. It was built with esbuild 0.28.2
from the exports `Output`, `Mp4OutputFormat`, `BufferTarget`, `EncodedVideoPacketSource` and `EncodedPacket`
(`--bundle --minify --format=esm --tree-shaking=true`); sha256
`f53aec45e4f6f4b0d838d2c8edb0cd1946bc4dda4263f616c9ead4a81fba20e5`.

## Fonts

The Poppins font files under `services/avoq-id/public/avoq/card/fonts/` are licensed under the SIL Open Font
License 1.1 (https://github.com/itfoundry/Poppins).

## Brand

The Avoq name, logo, icons, number card design and NFT media are not covered by any licence above. All rights
reserved; see `TRADEMARKS.md`.

"Element" and "Matrix" belong to their owners. The Avoq builds carry no Element branding, name or logo; references
to Element remain only in licence headers and upstream attributions, as required.

## What this source release contains

A clean single-commit export: `patches/`, `clients/web`, `clients/android`, `services/avoq-id`, the build scripts
in `scripts/`, the server templates in `infra/`, `LICENSE`, `NOTICE.md`, `TRADEMARKS.md` and `UPSTREAM.md` (exact
upstream commits and the commands that reproduce every distributed build).

Not included: signing keys, environment files, data directories and operator tooling. The +696 number contracts are
published when they are deployed on mainnet, where the verified source is public as well.
