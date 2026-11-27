# Upstream sources

Every distributed Avoq build is reproducible from these exact upstream commits plus the patches and scripts in this repository.

| Component | Repository | Commit | Tag/branch | Apply |
|---|---|---|---|---|
| tuwunel | https://github.com/matrix-construct/tuwunel.git | f473d9a4a8342514302884041e0ccfea1ad503fc | v1.9.4 | `git apply patches/tuwunel-avoq.patch && cargo build --release --locked` |
| element-web | https://github.com/element-hq/element-web.git | 7001d81efc9ff634e29494d714a986cd514aff74 | v1.12.35 | `git apply patches/element-web-avoq.patch`, then `clients/web/serve.sh` (see clients/web) |
| element-x-android | https://github.com/element-hq/element-x-android.git | 3a61e4fdcd2d0ec316d33bcaad753837152119e9 | v26.11.1 | `clients/android/apply-avoq.sh` then `clients/android/release.sh` |

Clone each upstream at the listed commit into `vendor/<name>` before running the apply scripts.
