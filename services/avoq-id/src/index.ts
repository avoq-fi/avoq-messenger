import express from "express";
import cookieParser from "cookie-parser";
import { config } from "./config.js";
import { buildProvider } from "./oidc.js";
import { interactionRoutes } from "./routes/interaction.js";
import { portalRoutes } from "./routes/portal.js";
import { devWalletRoutes } from "./routes/devwallet.js";
import { marketsRoutes } from "./routes/markets.js";
import { legalRoutes } from "./routes/legal.js";
import { adminRoutes } from "./routes/admin.js";
import { messengerRoutes } from "./routes/messenger.js";
import { fetchCoins } from "./routes/markets.js";
import { startMarketsBot } from "./marketsBot.js";
import { allocatorAddress, syncNumbers } from "./chain.js";
import { sweepExpiredOidcRows } from "./oidcAdapter.js";
import { rateLimit, sameOriginOnly } from "./guards.js";
import { contentSecurityPolicy } from "./csp.js";
import { startMatrixDeactivationWorker } from "./accountDelete.js";
import { startTelegramLoginBot, sweepTelegramLogins } from "./auth/telegramLogin.js";

const provider = buildProvider();
const app = express();
// only the local reverse proxy (Caddy on the same host) may set the client address; anything else is the peer itself
app.set("trust proxy", "loopback");
app.disable("x-powered-by");
app.use(express.urlencoded({ extended: false }));
app.use(express.json({ limit: "64kb" }));
app.use(cookieParser());
app.use((req, res, next) => {
  res.setHeader("referrer-policy", "same-origin");
  res.setHeader("x-content-type-options", "nosniff");
  if (!req.path.startsWith("/markets")) res.setHeader("x-frame-options", "DENY");
  next();
});

app.use(contentSecurityPolicy());
app.use(rateLimit({ windowSeconds: 60, max: 120 }));
app.use(["/interaction", "/portal"], sameOriginOnly);
app.use("/avoq", express.static(new URL("../public/avoq", import.meta.url).pathname, { maxAge: "1d", immutable: false }));
const FAVICON = new URL("../public/avoq/favicon.ico", import.meta.url).pathname;
app.get("/favicon.ico", (_req, res) => res.type("image/x-icon").set("cache-control", "public, max-age=86400").sendFile(FAVICON));
app.get("/", (_req, res) => res.redirect("/portal"));
app.get("/healthz", (_req, res) => res.json({ ok: true, allocator: allocatorAddress }));
app.use(interactionRoutes(provider));
app.use(portalRoutes());
app.use(devWalletRoutes());
app.use(marketsRoutes());
app.use(legalRoutes());
app.use(adminRoutes());
app.use(messengerRoutes());
app.use(provider.callback());

app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  res.status(err.status ?? 500).type("html").send(`<!doctype html><meta charset="utf-8"><body style="font-family:system-ui;background:#070e1d;color:#fff;padding:2rem"><h1>Something went wrong</h1><p>${
    config.devMode ? String(err.message) : "Please try again."
  }</p></body>`);
});

async function main() {
  startMatrixDeactivationWorker();
  if (config.chain.numbersAddress !== "0x0000000000000000000000000000000000000000") {
    try {
      const s = await syncNumbers();
      console.log(`[numbers] synced blocks ${s.from}..${s.to}, ${s.events} transfer events`);
      setInterval(() => syncNumbers().catch((e) => console.error("[numbers] sync failed", e)), 30_000);
    } catch (e) {
      console.error("[numbers] initial sync failed", e);
    }
  } else {
    console.warn("[numbers] NUMBERS_ADDRESS not set; portal actions will fail until it is");
  }
  setInterval(() => sweepExpiredOidcRows(), 10 * 60_000).unref();
  sweepTelegramLogins();
  setInterval(() => sweepTelegramLogins(), 60 * 60_000).unref(); // expired Telegram sign-in links and code records
  startMarketsBot(fetchCoins);
  startTelegramLoginBot();
  app.listen(config.port, config.bind, () => {
    console.log(`AVOQ ID listening on ${config.issuer} (${config.bind}:${config.port}), allocator ${allocatorAddress}`);
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
