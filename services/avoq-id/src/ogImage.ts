import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { config } from "./config.js";

/**
 * Link-preview image (og:image) of a number card: the live 3D card rendered once by a headless Chromium on this
 * server, 1200 x 630 (the square card centred), cached on disk per look. The browser only ever loads our own card page
 * from 127.0.0.1, with a throw-away profile and every background service of Chromium switched off. One render at a time.
 * CHROME_BIN points at chromium / chrome-headless-shell on the server; locally the installed Chrome is used.
 */
const CHROME =
  process.env.CHROME_BIN ?? (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "chromium");
const DIR = path.join(config.dataDir, "og");
mkdirSync(DIR, { recursive: true });

/** Everything that changes the picture; the hash is the file name and the ?v= of the og:image URL. */
export function ogVersion(parts: (string | number | boolean | null | undefined)[]): string {
  const tpl = existsSync(TEMPLATE) ? readFileSync(TEMPLATE) : Buffer.alloc(0);
  return createHash("sha256").update(JSON.stringify(parts)).update(tpl).digest("hex").slice(0, 16);
}
const TEMPLATE = new URL("../public/avoq/card/template.html", import.meta.url).pathname;

let queue: Promise<unknown> = Promise.resolve();

export async function ogPng(number: string, version: string): Promise<Buffer> {
  if (!/^\d{11}$/.test(number) || !/^[0-9a-f]{16}$/.test(version)) throw new Error("bad og request");
  const file = path.join(DIR, `${number}-${version}.png`);
  if (existsSync(file)) return readFileSync(file);
  const job = queue.then(() => (existsSync(file) ? undefined : render(number, file)));
  queue = job.catch(() => undefined);
  await job;
  return readFileSync(file);
}

function render(number: string, file: string): Promise<void> {
  const profile = mkdtempSync(path.join(tmpdir(), "avoq-og-"));
  const shot = path.join(profile, "shot.png");
  const url = `http://127.0.0.1:${config.port}/card/${number}?still&og=1`;
  const args = [
    "--headless=new",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-default-apps",
    "--disable-domain-reliability",
    "--disable-breakpad",
    "--metrics-recording-only",
    "--no-pings",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--window-size=1200,630",
    "--virtual-time-budget=4000",
    `--screenshot=${shot}`,
    url,
  ];
  return new Promise((resolve, reject) => {
    execFile(CHROME, args, { timeout: 30_000 }, (err) => {
      try {
        if (err && !existsSync(shot)) return reject(err);
        copyFileSync(shot, file); // the profile lives in tmp, possibly another filesystem
        resolve();
      } catch (e) {
        reject(e);
      } finally {
        rmSync(profile, { recursive: true, force: true });
      }
    });
  });
}
