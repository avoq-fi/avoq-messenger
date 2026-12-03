import { Router, type Request, type Response, type NextFunction } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import { formatEther, type Address } from "viem";
import { config, numbersLive } from "../config.js";
import { SmsError, startSms, verifySms } from "../auth/sms.js";
import { SiweError, newSiweMessage, verifySiwe } from "../auth/siwe.js";
import {
  createSession,
  createUser,
  destroySession,
  findUserByIdentity,
  hasPhone,
  hasTelegram,
  linkIdentity,
  needsUsername,
  numbersOwnedBy,
  sessionSecondsLeft,
  sessionUser,
  setUsername,
  usernameOf,
  walletsOf,
} from "../db.js";
import { UsernameError, validateUsername } from "../username.js";
import { inviteEnabled, inviteStartCheck, signUpFrom } from "../beta.js";
import {
  HoldError,
  KIND_CHOSEN,
  KIND_CHOSEN_PREMIUM_LOOK,
  KIND_ORDINARY,
  KIND_PAID,
  KIND_PAID_CHOSEN,
  contractParams,
  holdCheck,
  isProjectNumber,
  isAvailableOnChain,
  isGenesis,
  mintedIn,
  pickRandomFreeNumber,
  serialOf,
  publicClient,
  signAssignment,
  creditsFromAmount,
  creditCost,
  buyState,
  chainDeadline,
  txFor,
  walletStatus,
} from "../chain.js";
import { isHeld, markHoldsUsed, takeHold } from "../holds.js";
import { confirmResult, syncAfterReceipt } from "../confirm.js";
import { format, isPremiumId, parseNumber } from "../numbers.js";
import { formatWithLabel, isValidLabel, labelMatches, lettersToDigits, parseVanityInput, reservedReason } from "../vanity.js";
import { page, usernamePage, walletJs } from "../views.js";
import { codeError, firstSignInMethod, loginTab, loginMethods, renderLogin, wantsJson } from "./loginMethods.js";
import { TelegramLoginError, devBotCode, startTelegramLogin, telegramLink, verifyTelegramLogin } from "../auth/telegramLogin.js";
import { cardHeaders, cardHtml } from "../card.js";
import { allowed, levelOf, lookOf, materials, pickTx, presetFor, LEVEL_NAMES, type Material } from "../looks.js";
import { ogPng, ogVersion } from "../ogImage.js";
import { DISPLAY_MODES, displayMode, displayNameFor, etherscanTokenUrl, ownershipOf, ownershipText, pushDisplayName, setDisplayMode, type DisplayMode } from "../display.js";
import { escapeHtml as e } from "../oidc.js";
import { rateLimit } from "../guards.js";
import { deactivateMatrixUser, deleteAccountData, matrixUserOf } from "../accountDelete.js";
import { networkKey, verifyTurnstile } from "../smsPolicy.js";

const smsLimiter = rateLimit({ windowSeconds: 3600, max: 10 });
const smsNetLimiter = rateLimit({ windowSeconds: 3600, max: 40, key: (req) => networkKey(req.ip) });
/** Telegram start links cost nothing to send but fill a table: 20 per IP per hour, 60 per network. Code guesses: 30 per IP per hour. */
const tgStartLimiter = rateLimit({ windowSeconds: 3600, max: 20 });
const tgStartNetLimiter = rateLimit({ windowSeconds: 3600, max: 60, key: (req) => networkKey(req.ip) });
const tgVerifyLimiter = rateLimit({ windowSeconds: 3600, max: 30 });

const COOKIE = "avoq_portal";
/** A portal sign-in lasts 30 minutes; deleting the account or linking a wallet needs one from the last 10 minutes. */
const PORTAL_SESSION_SECONDS = 30 * 60;
const FRESH_SIGN_IN_SECONDS = 10 * 60;

function sign(v: string): string {
  return createHmac("sha256", config.secrets.sessionKey).update(v).digest("base64url");
}
function setSessionCookie(res: Response, sid: string) {
  res.cookie(COOKIE, `${sid}.${sign(sid)}`, { httpOnly: true, sameSite: "lax", secure: !config.devMode, path: "/portal", maxAge: PORTAL_SESSION_SECONDS * 1000 });
}
function readSession(req: Request): string | undefined {
  const raw = req.cookies?.[COOKIE] as string | undefined;
  if (!raw) return undefined;
  const i = raw.lastIndexOf(".");
  if (i < 0) return undefined;
  const sid = raw.slice(0, i), mac = raw.slice(i + 1);
  const want = sign(sid);
  if (mac.length !== want.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return undefined;
  // a session longer than the portal allows (made before sessions were shortened) is no longer accepted
  const left = sessionSecondsLeft(sid);
  if (left === undefined || left > PORTAL_SESSION_SECONDS) return undefined;
  return sessionUser(sid);
}

/** The portal session id of the request, when its cookie is valid. */
function sessionId(req: Request): string | undefined {
  const raw = req.cookies?.[COOKIE] as string | undefined;
  if (!raw) return undefined;
  const i = raw.lastIndexOf(".");
  if (i < 0) return undefined;
  const sid = raw.slice(0, i), mac = raw.slice(i + 1);
  const want = sign(sid);
  return mac.length === want.length && timingSafeEqual(Buffer.from(mac), Buffer.from(want)) ? sid : undefined;
}

/** For the irreversible steps: the sign-in must be at most ten minutes old, else the user signs in again. */
function requireFreshSignIn(req: Request, res: Response, next: NextFunction) {
  const sid = sessionId(req);
  const left = sessionSecondsLeft(sid);
  if (sid && left !== undefined && PORTAL_SESSION_SECONDS - left <= FRESH_SIGN_IN_SECONDS) return next();
  if (sid) destroySession(sid);
  res.clearCookie(COOKIE, { path: "/portal" });
  if (req.accepts(["html", "json"]) === "json") return res.status(401).json({ error: "please sign in again" });
  return res.redirect("/portal/login");
}
function requireUser(req: Request, res: Response, next: NextFunction) {
  const u = readSession(req);
  if (!u) {
    if (req.accepts(["html", "json"]) === "json") return res.status(401).json({ error: "not signed in" });
    return res.redirect("/portal/login");
  }
  (req as Request & { userId: string }).userId = u;
  next();
}
const uid = (req: Request) => (req as Request & { userId: string }).userId;

const avoq = (raw: bigint) => (Number(raw) / 1e9).toLocaleString("en-US");
const utc = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";
const HEADSTART_LINE = "For the first 24 hours, only presale buyers choose.";
const PRESALE_URL = process.env.PRESALE_URL ?? "https://presale.avoq.fi";

export function portalRoutes(): Router {
  const r = Router();
  const base = "/portal/login";

  // ------------------------------------------------------------ login (same two methods as the OIDC step)
  r.get("/portal/login", (req, res) => {
    if (readSession(req)) return res.redirect("/portal");
    const tab = loginTab(req);
    res.type("html").send(renderLogin({ base, tab, showInvite: inviteEnabled() }));
  });
  r.post("/portal/login/sms/start", smsLimiter, smsNetLimiter, async (req, res) => {
    const phoneInput = String(req.body?.phone ?? "");
    const invite = String(req.body?.invite ?? "").trim();
    try {
      if (!loginMethods().phone) throw new SmsError("Phone sign-in is not available. Use Telegram instead.");
      if (!(await verifyTurnstile(req.body?.["cf-turnstile-response"], req.ip))) throw new SmsError("Please complete the human check and try again.");
      const inviteErr = inviteStartCheck(invite, req.ip);
      if (inviteErr) throw new SmsError(inviteErr);
      const { phone, devCode } = await startSms(phoneInput);
      res.type("html").send(renderLogin({ base, tab: "phone", phone, codeSent: true, devCode, invite }));
    } catch (err) {
      if (err instanceof SmsError) return res.status(400).type("html").send(renderLogin({ base, tab: "phone", phone: phoneInput, error: err.message, invite, showInvite: inviteEnabled() }));
      throw err;
    }
  });
  r.post("/portal/login/sms/verify", (req, res) => {
    const phone = String(req.body?.phone ?? "");
    const invite = String(req.body?.invite ?? "").trim();
    try {
      const ph = verifySms(phone, String(req.body?.code ?? ""));
      let userId = findUserByIdentity("phone", ph);
      if (!userId) {
        const a = signUpFrom(req.ip, invite || undefined, () => {
          const id = createUser();
          linkIdentity("phone", ph, id);
          return id;
        });
        if (!a.ok && wantsJson(req)) return res.status(403).json({ error: a.reason, restart: true });
        if (!a.ok) return res.status(403).type("html").send(renderLogin({ base, tab: "phone", error: a.reason, showInvite: true, phone, invite }));
        userId = a.userId;
      }
      setSessionCookie(res, createSession(userId, PORTAL_SESSION_SECONDS));
      if (wantsJson(req)) return res.json({ redirect: "/portal" });
      res.redirect("/portal");
    } catch (err) {
      if (err instanceof SmsError && wantsJson(req)) return codeError(res, 400, err.message);
      if (err instanceof SmsError) return res.status(400).type("html").send(renderLogin({ base, tab: "phone", phone, codeSent: true, error: err.message, invite }));
      throw err;
    }
  });
  const showInvite = inviteEnabled;
  r.post("/portal/login/telegram/start", tgStartLimiter, tgStartNetLimiter, async (req, res) => {
    const invite = String(req.body?.invite ?? "").trim();
    if (!loginMethods().telegram) return res.redirect(base);
    if (!(await verifyTurnstile(req.body?.["cf-turnstile-response"], req.ip))) {
      return res.status(400).type("html").send(renderLogin({ base, tab: "telegram", error: "Please complete the human check and try again.", invite, showInvite: showInvite() }));
    }
    // a typed invite is checked before the bot step, so a wrong code never costs a Telegram round trip
    const inviteErr = inviteStartCheck(invite, req.ip);
    if (inviteErr) return res.status(400).type("html").send(renderLogin({ base, tab: "telegram", error: inviteErr, invite, showInvite: true }));
    const { token, link } = startTelegramLogin();
    res.type("html").send(renderLogin({ base, tab: "telegram", tg: { token, link }, invite, devCode: await devBotCode(token) }));
  });
  r.post("/portal/login/telegram/verify", tgVerifyLimiter, (req, res) => {
    const token = String(req.body?.token ?? "");
    const invite = String(req.body?.invite ?? "").trim();
    let tgHash: string;
    try {
      tgHash = verifyTelegramLogin(token, String(req.body?.code ?? "").trim());
    } catch (err) {
      if (!(err instanceof TelegramLoginError)) throw err;
      if (wantsJson(req)) return codeError(res, 400, err.message);
      const again = /expired|Start again/.test(err.message);
      return res.status(400).type("html").send(renderLogin({ base, tab: "telegram", error: err.message, invite, tg: again ? undefined : { token, link: telegramLink(token) }, showInvite: showInvite() }));
    }
    let userId = findUserByIdentity("telegram", tgHash);
    if (!userId) {
      const a = signUpFrom(req.ip, invite || undefined, () => {
        const id = createUser();
        linkIdentity("telegram", tgHash, id);
        return id;
      });
      if (!a.ok && wantsJson(req)) return res.status(403).json({ error: a.reason, restart: true });
      if (!a.ok) return res.status(403).type("html").send(renderLogin({ base, tab: "telegram", error: a.reason, showInvite: true, invite }));
      userId = a.userId;
    }
    setSessionCookie(res, createSession(userId, PORTAL_SESSION_SECONDS));
    if (wantsJson(req)) return res.json({ redirect: "/portal" });
    res.redirect("/portal");
  });
  r.get("/portal/login/wallet/nonce", (req, res) => {
    const address = String(req.query.address ?? "");
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "bad address" });
    res.json(newSiweMessage(address as Address, "portal-login"));
  });
  r.post("/portal/login/wallet/verify", async (req, res) => {
    const { message, signature } = req.body ?? {};
    if (typeof message !== "string" || typeof signature !== "string") return res.status(400).json({ error: "bad request" });
    try {
      const address = await verifySiwe(message, signature as `0x${string}`, "portal-login");
      let userId = findUserByIdentity("wallet", address);
      if (!userId) {
        if (numbersOwnedBy([address]).length === 0) return res.status(403).json({ error: `This wallet holds no AVOQ number. Sign in with ${firstSignInMethod()} first, then connect the wallet here.` });
        userId = createUser();
        linkIdentity("wallet", address, userId);
      }
      setSessionCookie(res, createSession(userId, PORTAL_SESSION_SECONDS));
      res.json({ redirect: "/portal" });
    } catch (err) {
      if (err instanceof SiweError) return res.status(400).json({ error: err.message });
      throw err;
    }
  });
  r.post("/portal/logout", (req, res) => {
    const raw = req.cookies?.[COOKIE] as string | undefined;
    if (raw) {
      const sid = raw.slice(0, raw.lastIndexOf("."));
      const who = sessionUser(sid);
      destroySession(sid);
      if (who) endOidcSessions(who);
    }
    res.clearCookie(COOKIE, { path: "/portal" });
    res.redirect("/portal/login");
  });

  // ------------------------------------------------------------ permanent account deletion (GDPR erasure)
  r.get("/portal/account/delete", requireUser, (req, res) => {
    const err = req.query.error ? '<p class="err">Type DELETE in capital letters to confirm.</p>' : "";
    res.type("html").send(
      page(
        "Delete account",
        `<div class="card"><h1>Delete your account</h1>
        <p>This permanently deletes your AVOQ account. It cannot be undone.</p>
        <h2>Deleted at once</h2>
        <ul><li>the hashed phone number or hashed Telegram account you sign in with, and every wallet link</li>
        <li>your username, sessions and sign-in tokens</li>
        <li>your messenger account: name and picture removed, every room left, every device signed out, and the account can never sign in again</li></ul>
        <h2>Not deleted</h2>
        <ul><li>your +696 number: it is an NFT in your own wallet. It stays yours and you can sign in with it again, which creates a new, empty account</li>
        <li>messages other people already received: they stay on their devices; our server keeps no message longer than 72 hours anyway</li>
        <li>encrypted backups: what they hold is overwritten within 14 days</li></ul>
        ${err}
        <form method="post" action="/portal/account/delete">
          <label>Type <b class="mono">DELETE</b> to confirm</label>
          <input name="confirm" autocomplete="off" required>
          <button class="danger">Delete my account permanently</button>
        </form>
        <p><a href="/portal">Cancel</a></p></div>`,
      ),
    );
  });
  r.post("/portal/account/delete", requireUser, requireFreshSignIn, async (req, res) => {
    if (String(req.body?.confirm ?? "") !== "DELETE") return res.redirect("/portal/account/delete?error=1");
    const userId = uid(req);
    const matrixUser = matrixUserOf(userId);
    deleteAccountData(userId);
    res.clearCookie(COOKIE, { path: "/portal" });
    // the queue entry is removed by the worker or right here when the homeserver confirms at once
    const m = await deactivateMatrixUser(matrixUser);
    if (m.ok) db.prepare("DELETE FROM matrix_deactivations WHERE matrix_user = ?").run(matrixUser);
    res.type("html").send(
      page(
        "Account deleted",
        `<div class="card"><h1>Your account is deleted</h1>
        <p>AVOQ ID no longer holds the hash of your phone number or Telegram account, your wallets or your username.</p>
        <p>${m.ok ? "Your messenger account is deactivated and signed out everywhere." : "Your messenger account will be deactivated within the next few minutes."}</p>
        <p><small>Backups that still hold your data are overwritten within 14 days.</small></p></div>`,
      ),
    );
  });

  // ------------------------------------------------------------ link a wallet to the signed-in user
  r.get("/portal/wallet/nonce", requireUser, (req, res) => {
    const address = String(req.query.address ?? "");
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "bad address" });
    res.json(newSiweMessage(address as Address, "portal-link"));
  });
  r.post("/portal/wallet/verify", requireUser, requireFreshSignIn, async (req, res) => {
    const { message, signature } = req.body ?? {};
    if (typeof message !== "string" || typeof signature !== "string") return res.status(400).json({ error: "bad request" });
    try {
      const address = await verifySiwe(message, signature as `0x${string}`, "portal-link");
      const existing = findUserByIdentity("wallet", address);
      if (existing && existing !== uid(req)) return res.status(409).json({ error: "This wallet is already linked to another AVOQ account." });
      if (!existing) linkIdentity("wallet", address, uid(req));
      res.json({ redirect: "/portal" });
    } catch (err) {
      if (err instanceof SiweError) return res.status(400).json({ error: err.message });
      throw err;
    }
  });

  // ------------------------------------------------------------ username (required without a +696 number)
  r.get("/portal/username", requireUser, (req, res) => {
    res.type("html").send(usernamePage({ action: "/portal/username", current: usernameOf(uid(req)) }));
  });
  r.post("/portal/username", requireUser, (req, res) => {
    const value = String(req.body?.username ?? "");
    try {
      const name = validateUsername(value);
      if (!setUsername(uid(req), name)) throw new UsernameError("That username is taken.");
      void pushDisplayName(uid(req));
      res.redirect("/portal");
    } catch (e) {
      if (e instanceof UsernameError) return res.status(400).type("html").send(usernamePage({ action: "/portal/username", error: e.message, value, current: usernameOf(uid(req)) }));
      throw e;
    }
  });

  // ------------------------------------------------------------ dashboard
  r.get("/portal", requireUser, async (req, res) => {
    const userId = uid(req);
    if (needsUsername(userId)) return res.redirect("/portal/username");
    if (!numbersLive()) {
      // Wave 1 beta: the messenger works with @username; nothing here touches the chain until the contract exists.
      const un = usernameOf(userId);
      return res.type("html").send(page("Portal", `
      <div class="card"><h1>+696 digital numbers arrive at launch</h1>
        <p>During the beta you use AVOQ Messenger with your username${un ? ` <span class="mono">@${e(un)}:avoq.fi</span>` : ""}. Numbers, credits and wallets open here when +696 launches.</p></div>
      <div class="card"><p>Username: ${un ? `<span class="mono">@${e(un)}</span>` : '<span class="muted">none yet</span>'} · <a href="/portal/username">${un ? "change" : "choose one"}</a></p>
        <p><small>Account ${e(userId)} · sign-in: ${[hasTelegram(userId) && "Telegram", hasPhone(userId) && "phone"].filter(Boolean).join(", ") || "wallet only"}</small></p>
        <form method="post" action="/portal/logout"><button class="secondary">Sign out</button></form>
        <p><small><a href="/portal/account/delete">Delete account</a></small></p></div>`));
    }
    const wallets = walletsOf(userId);
    const numbers = numbersOwnedBy(wallets);
    const params = await contractParams();
    const statuses = await Promise.all(wallets.map((w) => walletStatus(w as Address)));
    const rows = statuses
      .map(
        (s) => `<tr><td class="mono">${e(s.address.slice(0, 6))}…${e(s.address.slice(-4))}</td><td>${avoq(s.eligibility)} $VOQ</td><td>${s.left} of ${s.credits} credits left</td></tr>`,
      )
      .join("");
    const best = statuses.reduce<(typeof statuses)[number] | null>((a, s) => (!a || s.left > a.left ? s : a), null);
    const canClaim = !!best && best.left >= 1;

    const genesisOf = new Map<string, boolean>(await Promise.all(numbers.map(async (n) => [n, await isGenesis(BigInt(n)).catch(() => false)] as [string, boolean])));
    // looks: the collection (add-only) and, per number, its level and the pick in force
    const mats: Material[] = await materials().catch(() => []);
    const lookInfo = new Map(await Promise.all(numbers.map(async (n) => {
      const g = genesisOf.get(n) ?? false;
      const [lv, lk] = await Promise.all([levelOf(BigInt(n)).catch(() => 1), lookOf(BigInt(n), g).catch(() => null)]);
      return [n, { level: lv, look: lk }] as const;
    })));
    const lookForm = (n: string) => {
      if (mats.length < 2) return `<p class="muted"><small>Materials for your card arrive with the first collection.</small></p>`;
      const info = lookInfo.get(n), g = genesisOf.get(n) ?? false, cur = info?.look?.materialId ?? 0;
      const opts = mats.map((m) => { const ok = allowed(m, info?.level ?? 1, g); const tag = m.id === 0 ? "Default" : m.name.charAt(0) + m.name.slice(1).toLowerCase();
        return `<option value="${m.id}"${m.id === cur ? " selected" : ""}${ok ? "" : " disabled"}>${e(tag)}${ok || m.id === 0 ? "" : ` (${LEVEL_NAMES[m.level]} numbers)`}</option>`; }).join("");
      return `<form class="look row" data-number="${n}"><select name="material" aria-label="Material">${opts}</select>${g ? `<label class="chk"><input type="checkbox" name="hideGenesis"${info?.look?.hideGenesis ? " checked" : ""}> Hide Genesis</label>` : ""}<button class="secondary" style="margin:0;flex:0 0 auto">Save look</button></form><p class="muted lookStatus"></p>`;
    };
    const fresh = typeof req.query.new === "string" && numbers.includes(req.query.new) ? req.query.new : null;
    const ordered = fresh ? [fresh, ...numbers.filter((n) => n !== fresh)] : numbers;
    const numbersHtml = ordered.length
      ? ordered.map((n) => { const lbl = vanityLabel(n); const share = `My AVOQ number: ${format(BigInt(n))}${lbl ? ` \u00b7 ${lbl}` : ""}${genesisOf.get(n) ? " (Genesis)" : ""}`;
          return `<div class="cardwrap" id="n-${n}">${n === fresh ? '<p class="ok" style="margin:0 0 8px">Your new number</p>' : ""}<iframe class="cardframe" src="/card/${n}" title="Card of ${e(format(BigInt(n)))}" loading="lazy"></iframe>
          <div class="row cardbtns"><button class="secondary png" data-number="${n}">Download card (PNG)</button><button class="secondary mp4" data-number="${n}">Download / Share 3D video (MP4)</button><button class="secondary xshare" data-text="${e(share)}" data-url="${e(config.issuer)}/card/${n}">Share on X</button></div></div>
          <div class="num">${e(format(BigInt(n)))}${lbl ? ` <span class="label">· ${e(lbl)}</span>` : ""} <span class="pill">${isPremiumId(BigInt(n)) ? "premium" : "ordinary"}</span>${genesisOf.get(n) ? ' <span class="pill" style="border-color:var(--accent);color:var(--accent)">Genesis</span>' : ""}</div>${(() => { const ow = ownershipLine(n); return ow ? `<p><small>${e(ow.text)}${ow.url ? ` · <a href="${e(ow.url)}" target="_blank" rel="noopener noreferrer">View on Etherscan</a>` : ""}</small></p>` : ""; })()}
          <form class="vanity row" data-number="${n}"><input name="label" maxlength="8" placeholder="Your word, 8 characters (e.g. SATOSHI1)" value="${e(lbl ?? "")}" autocapitalize="characters" spellcheck="false"><button class="secondary" style="margin:0;flex:0 0 auto">Save word</button></form><p class="muted vanityStatus"></p>${lookForm(n)}`; }).join("")
      : `<p>You have no AVOQ number yet.</p>`;

    // display choice for holders: how the messenger shows them (number + word, number, word, @username)
    let displayCard = "";
    if (numbers.length) {
      const cur = displayMode(userId), un = usernameOf(userId), lblP = vanityLabel(numbers[0]);
      const opt = (m: DisplayMode, label: string, off = false) => `<label class="chk" style="margin:6px 0"><input type="radio" name="dmode" value="${m}"${cur === m ? " checked" : ""}${off ? " disabled" : ""}> ${e(label)}</label>`;
      displayCard = `<div class="card"><h2>How the messenger shows you</h2>
        ${opt("full", `${format(BigInt(numbers[0]))}${lblP ? ` \u00b7 ${lblP}` : ""}`)}
        ${opt("number", format(BigInt(numbers[0])))}
        ${opt("word", lblP ? lblP : "Your word (set one below your card first)", !lblP)}
        ${opt("username", un ? `@${un}` : "Your @username (set one first)", !un)}
        <p><small>Always with the ✦ holder mark. Now: <span id="dname" class="mono">${e(displayNameFor(userId))}</span></small></p><p id="dstatus" class="muted"></p></div>`;
    }
    let actions = "";
    const picker = (claim: boolean) => `<p><small>Type 8 digits, or 8 letters and digits as on a phone keypad (ABC=2 … WXYZ=9): INFINITY becomes +696 4634 6489.</small></p>
          <div class="row"><input id="pick" class="mono" placeholder="INFINITY or 4634 6489" maxlength="14" autocapitalize="characters" spellcheck="false"><button id="check" class="secondary" style="margin:0">Check</button></div>
          <p id="pickPreview" class="mono muted"></p>
          <p id="pickStatus" class="muted"></p>${claim ? `<label class="chk" style="margin:6px 0"><input type="checkbox" id="plook"> Premium looks: 4 credits instead of 2 for an ordinary number. Every premium material becomes available for it; the number stays ORDINARY (only its looks change). Premium numbers always have them.</label>
          <button id="choose" disabled>Claim this number (gas only)</button>` : `<button id="buyChosen" class="secondary" disabled>Buy this number</button>`}`;
    if (wallets.length === 0) {
      actions = `<p>Connect the wallet that holds your $VOQ tokens to see what you are entitled to.</p>`;
    } else if (canClaim && best) {
      actions = `<h2>Your credits</h2><p>This wallet has <b>${best.left}</b> credit${best.left === 1 ? "" : "s"} left (${avoq(best.eligibility)} $VOQ held or reserved). You pay only gas.</p>
        <p><small>A random ordinary number costs 1 credit, an ordinary number of your choice 2, a premium number of your choice 4. Any number of your choice with premium looks costs 4. Credits belong to this wallet and cannot be transferred: <a href="/terms#claim-credits">rules</a>.</small></p>
        <button id="assign">Get a random number (1 credit)</button>
        ${best.left >= 2 ? `<h2 style="margin-top:20px">Choose your number</h2>${picker(true)}` : ""}`;
    } else if (best && best.used > 0) {
      actions = `<p>This wallet has used all its credits.</p>`;
    } else {
      actions = `<p>No credits yet: every ${avoq(params.creditSize)} $VOQ held or reserved in the presale is 1 credit.</p>`;
    }
    const showsClaimPicker = !!(canClaim && best && best.left >= 2);
    if (!showsClaimPicker) actions += `<h2 style="margin-top:20px">Is a number or word still free?</h2>${picker(false)}`;
    // Credits open with the presale; ETH purchases 24 h later (head start), at most MAX_PAID in total.
    const bs = buyState(params);
    if (bs.ok) {
      actions += `<h2 style="margin-top:20px">Buy a number</h2><p>Random ordinary number: ${formatEther(params.price)} ETH. An ordinary number of your choice: ${formatEther(params.chosenPrice)} ETH (check it above, then buy). Premium numbers are available only with credits. Bought numbers carry no Genesis mark. ${params.paidRoom.toString()} of ${params.maxPaid.toString()} numbers for ETH left.</p><button id="buy" class="secondary">Buy a random number for ${formatEther(params.price)} ETH</button>`;
    } else if (bs.reason === "headstart") {
      actions += `<h2 style="margin-top:20px">${HEADSTART_LINE}</h2><p>${bs.opensAt ? `Numbers for ETH open at <b>${utc(bs.opensAt)}</b> (<span id="buyCountdown" data-at="${bs.opensAt}"></span>).` : "Numbers for ETH open 24 hours after the opening."} Until then, numbers go only to credit holders.</p>`;
    } else if (bs.reason === "soldout") {
      actions += `<p><small>All ${params.maxPaid.toString()} numbers for ETH are sold. The remaining numbers are available only with credits.</small></p>`;
    } else {
      actions += `<p><small>Credits work the moment the presale opens. ${HEADSTART_LINE}</small></p>`;
    }
    // one grey line under the claim and buy buttons
    if ((canClaim && best) || bs.ok) actions += `<p class="muted"><small>By participating, you confirm you are not an EU/US resident and accept the <a href="/terms#restricted-jurisdictions">Legal Disclaimer</a>.</small></p>`;
    actions += `<p id="txStatus" class="muted"></p>`;

    const body = `
      <div class="card"><h1>Your AVOQ numbers</h1>${numbersHtml}</div>
      <div class="card"><h2>Wallets</h2>${rows ? `<table>${rows}</table>` : "<p>No wallet connected.</p>"}
        <button id="link" class="secondary">Connect a wallet</button><p id="linkStatus" class="muted"></p>
        <p><small>1 credit = ${avoq(params.creditSize)} $VOQ, held plus reserved in the presale. Tokens added to a wallet count after 24 hours. Credits spent stay spent.</small></p></div>
      <div class="card">${actions}</div>
      ${displayCard}
      <div class="card"><p>Username: ${usernameOf(userId) ? `<span class="mono">@${e(usernameOf(userId) as string)}</span>` : "<span class=\"muted\">none (your +696 number is your name)</span>"} · <a href="/portal/username">${usernameOf(userId) ? "change" : "choose one"}</a></p>
        <p><small>Account ${e(userId)} · sign-in: ${[hasTelegram(userId) && "Telegram", hasPhone(userId) && "phone"].filter(Boolean).join(", ") || "wallet only"}</small></p>
        <form method="post" action="/portal/logout"><button class="secondary">Sign out</button></form>
        <p><small><a href="/portal/account/delete">Delete account</a></small></p></div>`;

    const script = `${walletJs}
      const CHAIN=${config.chain.chainId};
      async function post(url, body){const r=await fetch(url,{method:"POST",headers:{"content-type":"application/json",accept:"application/json"},body:JSON.stringify(body||{})});const j=await r.json();if(!r.ok)throw new Error(j.error||"request failed");return j;}
      async function sendTx(tx){const from=await getWallet();await ensureChain(CHAIN);const hash=await window.ethereum.request({method:"eth_sendTransaction",params:[{from,to:tx.to,data:tx.data,value:tx.value}]});show("txStatus","Transaction sent: "+hash+" · waiting for confirmation…");const j=await post("/portal/confirm",{hash});show("txStatus",j.pending?j.message:"Done. Your number: "+j.numbers.join(", "),"ok");setTimeout(()=>{location.href=j.minted&&j.minted.length?"/portal?new="+j.minted[0]+"#n-"+j.minted[0]:"/portal"},j.pending?6000:1200);}
      document.getElementById("link").onclick=async()=>{try{show("linkStatus","Waiting for your wallet…");await ensureChain(CHAIN);await signIn("/portal","portal-link".replace("portal-link","wallet"));location.reload();}catch(err){show("linkStatus",err.message||String(err),"err");}};
      const assignBtn=document.getElementById("assign"); if(assignBtn) assignBtn.onclick=async()=>{try{const from=await getWallet();show("txStatus","Picking a number for you…");const j=await post("/portal/allocate",{wallet:from});show("txStatus","Your number will be "+j.formatted+". Confirm in your wallet.");await sendTx(j.tx);}catch(err){show("txStatus",err.message||String(err),"err");}};
      const buyBtn=document.getElementById("buy"); if(buyBtn) buyBtn.onclick=async()=>{try{const from=await getWallet();show("txStatus","Picking a number for you…");const j=await post("/portal/buy",{wallet:from});show("txStatus","Your number will be "+j.formatted+". Confirm the payment in your wallet.");await sendTx(j.tx);}catch(err){show("txStatus",err.message||String(err),"err");}};
      const T9={A:2,B:2,C:2,D:3,E:3,F:3,G:4,H:4,I:4,J:5,K:5,L:5,M:6,N:6,O:6,P:7,Q:7,R:7,S:7,T:8,U:8,V:8,W:9,X:9,Y:9,Z:9};
      function t9(input){let s=input.trim().toUpperCase().replace(/[\\s().+-]/g,"");if(s.startsWith("00696"))s=s.slice(2);if(s.startsWith("696")&&(s.length===11||/^696[A-Z]/.test(s)))s=s.slice(3);if(!/^[A-Z0-9]{1,8}$/.test(s))return null;let d="";for(const c of s){d+=/[0-9]/.test(c)?c:T9[c];}return {digits:d,complete:d.length===8,word:/[A-Z]/.test(s)?s:null};}
      const checkBtn=document.getElementById("check"); if(checkBtn){const pick=document.getElementById("pick");const chooseBtn=document.getElementById("choose");const prev=document.getElementById("pickPreview");let okNumber=null;
        pick.oninput=()=>{const r=t9(pick.value);okNumber=null;if(chooseBtn)chooseBtn.disabled=true;show("pickStatus","");if(!r){prev.textContent=pick.value?"Only letters A–Z and digits, 8 in total.":"";return;}const pad=(r.digits+"________").slice(0,8);prev.textContent="→ +696 "+pad.slice(0,4)+" "+pad.slice(4)+(r.word?"  ("+r.word+")":"")+(r.complete?"":"  · "+(8-r.digits.length)+" more");};
        const buyChosenBtn=document.getElementById("buyChosen");
        checkBtn.onclick=async()=>{try{const j=await post("/portal/check",{number:pick.value});okNumber=j.available?j.number:null;const nm=j.formatted+(j.word?" ("+j.word+")":"");show("pickStatus",j.available?(nm+" is available ("+j.cls+")"+(j.cls==="premium"?(chooseBtn?" · costs 4 credits":": premium numbers are available only with credits"):(chooseBtn?" · costs 2 credits":""))):(j.reserved?(nm+" is reserved for the project: "+j.reserved):(j.held?(nm+" is being claimed by someone right now, try again in a minute"):(nm+" is taken"))),j.available?"ok":"err");if(chooseBtn)chooseBtn.disabled=!j.available;if(buyChosenBtn)buyChosenBtn.disabled=!j.buyable;}catch(err){show("pickStatus",err.message,"err");if(chooseBtn)chooseBtn.disabled=true;if(buyChosenBtn)buyChosenBtn.disabled=true;}};
        if(buyChosenBtn)buyChosenBtn.onclick=async()=>{try{const from=await getWallet();const j=await post("/portal/buy-chosen",{wallet:from,number:(t9(pick.value)||{}).word?pick.value:okNumber});show("txStatus","Held for you for 2 minutes. Confirm the payment in your wallet.");await sendTx(j.tx);}catch(err){show("txStatus",err.message||String(err),"err");}};
        if(chooseBtn)chooseBtn.onclick=async()=>{try{const from=await getWallet();const j=await post("/portal/choose",{wallet:from,number:(t9(pick.value)||{}).word?pick.value:okNumber,premiumLook:!!(document.getElementById("plook")||{}).checked});show("txStatus","Held for you for 2 minutes. Confirm in your wallet.");await sendTx(j.tx);}catch(err){show("txStatus",err.message||String(err),"err");}};}
      const cd=document.getElementById("buyCountdown"); if(cd){const at=+cd.dataset.at;const tick=()=>{const s=Math.max(0,at-Math.floor(Date.now()/1000));cd.textContent=s?("in "+Math.floor(s/3600)+" h "+Math.floor(s%3600/60)+" min"):"now, reload the page";};tick();setInterval(tick,30000);}
      for(const b of document.querySelectorAll("button.png")){b.onclick=async()=>{const fr=document.querySelector("#n-"+b.dataset.number+" iframe");try{b.disabled=true;const url=await fr.contentWindow.cardPng(1080);const a=document.createElement("a");a.href=url;a.download="avoq-"+b.dataset.number+".png";a.click();}catch(err){alert("Could not make the image: "+(err.message||err));}finally{b.disabled=false;}};}
      for(const b of document.querySelectorAll("button.mp4")){b.onclick=async()=>{const n=b.dataset.number,fr=document.querySelector("#n-"+n+" iframe"),label=b.textContent;
        const save=(blob,name)=>{const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);};
        try{b.disabled=true;b.textContent="Making the video… 0%";
          const blob=await fr.contentWindow.cardMp4(720,p=>{b.textContent="Making the video… "+Math.round(p*100)+"%"});
          if(!blob){const url=await fr.contentWindow.cardPng(1080);const r=await fetch(url);save(await r.blob(),"avoq-"+n+".png");show("txStatus","This browser cannot make videos, so you got the picture (PNG) instead.");return;}
          const file=new File([blob],"avoq-"+n+".mp4",{type:"video/mp4"});
          const mobile=/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)||(navigator.maxTouchPoints>1&&/Mac/.test(navigator.platform));
          if(mobile&&navigator.canShare&&navigator.canShare({files:[file]})){try{await navigator.share({files:[file],title:"My AVOQ number"});return;}catch(err){if(err&&err.name==="AbortError")return;}}
          save(blob,file.name);}
        catch(err){alert("Could not make the video: "+(err.message||err));}finally{b.disabled=false;b.textContent=label;}};}
      for(const f of document.querySelectorAll("form.look")){f.onsubmit=async(ev)=>{ev.preventDefault();const st=f.nextElementSibling;try{
          const j=await post("/portal/look",{number:f.dataset.number,materialId:Number(f.material.value),hideGenesis:!!(f.hideGenesis&&f.hideGenesis.checked)});
          st.textContent="Saving "+j.material.toLowerCase()+" on chain. Confirm in your wallet.";st.className="ok lookStatus";
          const from=await getWallet();await ensureChain(CHAIN);const hash=await window.ethereum.request({method:"eth_sendTransaction",params:[{from,to:j.tx.to,data:j.tx.data}]});
          st.textContent="Waiting for confirmation…";await post("/portal/confirm",{hash});location.href="/portal#n-"+f.dataset.number;location.reload();}
        catch(err){st.textContent=err.message||String(err);st.className="err lookStatus";}};}
      for(const rb of document.querySelectorAll("input[name=dmode]")){rb.onchange=async()=>{try{const j=await post("/portal/display",{mode:rb.value});document.getElementById("dname").textContent=j.name;show("dstatus",j.now?"Updated in the messenger.":"Saved. The messenger shows it at your next sign-in.","ok");}catch(err){show("dstatus",err.message,"err");}};}
      for(const b of document.querySelectorAll("button.xshare")){b.onclick=()=>{window.open("https://x.com/intent/post?text="+encodeURIComponent(b.dataset.text)+"&url="+encodeURIComponent(b.dataset.url),"_blank","noopener,noreferrer");};}
      for(const f of document.querySelectorAll("form.vanity")){f.onsubmit=async(ev)=>{ev.preventDefault();const st=f.nextElementSibling;try{const label=f.label.value.trim().toUpperCase();const j=await post("/portal/vanity",{number:f.dataset.number,label});st.textContent=(label?"Writing "+j.display:"Removing the word")+" on chain. Confirm in your wallet.";st.className="ok vanityStatus";await sendTx(j.tx);}catch(err){st.textContent=err.message;st.className="err vanityStatus";}};}
    `;
    res.type("html").send(page("Portal", body, script));
  });

  // ------------------------------------------------------------ actions
  const NUMBERS_ROUTES = ["/portal/check", "/portal/vanity", "/portal/look", "/portal/choose", "/portal/allocate", "/portal/buy", "/portal/buy-chosen", "/portal/confirm"];
  r.use(NUMBERS_ROUTES, (_req, res, next) => (numbersLive() ? next() : res.status(503).json({ error: "+696 digital numbers arrive at launch." })));
  function ownWallet(req: Request, res: Response): Address | null {
    const w = String(req.body?.wallet ?? "").toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(w)) {
      res.status(400).json({ error: "bad wallet" });
      return null;
    }
    if (!walletsOf(uid(req)).includes(w)) {
      res.status(403).json({ error: "Connect this wallet to your account first." });
      return null;
    }
    return w as Address;
  }

  r.post("/portal/check", requireUser, async (req, res) => {
    const v = parseVanityInput(String(req.body?.number ?? ""));
    if (!v) return res.status(400).json({ error: "Enter 8 digits, or 8 letters/digits as on a phone keypad (optionally after +696)." });
    const reserved = reservedReason(v.id);
    const available = !reserved && (await isAvailableOnChain(v.id));
    const held = available && isHeld(v.id.toString());
    const cls = isPremiumId(v.id) ? "premium" : "ordinary";
    res.json({ number: v.id.toString(), formatted: format(v.id), word: v.word, available: available && !held, held, reserved, cls, buyable: available && !held && cls === "ordinary" });
  });

  /** The word lives on chain: validate it here for a clear message, then hand the owner a setLabel transaction. */
  function wordProblem(label: string, id: bigint, projectNumber = false): string | null {
    if (!isValidLabel(label)) return "A word is exactly 8 characters, letters A–Z and digits 0–9, with at least one letter.";
    if (!labelMatches(label, id)) {
      const digits = lettersToDigits(label) ?? "";
      return `${label} spells +696 ${digits.slice(0, 4)} ${digits.slice(4)}, not ${format(id)}.`;
    }
    if (label.includes("AVOQ") && !projectNumber) return "Words containing AVOQ are kept for the project's own numbers.";
    return null;
  }

  r.post("/portal/vanity", requireUser, async (req, res) => {
    const id = parseNumber(String(req.body?.number ?? ""));
    if (!id) return res.status(400).json({ error: "bad number" });
    const mine = numbersOwnedBy(walletsOf(uid(req)));
    if (!mine.includes(id.toString())) return res.status(403).json({ error: "You do not own this number." });
    const label = String(req.body?.label ?? "").trim().toUpperCase();
    if (label !== "") {
      const problem = wordProblem(label, id, label.includes("AVOQ") ? await isProjectNumber(id) : false);
      if (problem) return res.status(400).json({ error: problem });
    }
    res.json({ number: id.toString(), label: label || null, display: label ? formatWithLabel(id, label) : format(id), tx: txFor("setLabel", { number: id, label }) });
  });

  /** How a holder appears in the messenger: number + word, number, word or @username (all with the holder mark). */
  r.post("/portal/display", requireUser, async (req, res) => {
    const mode = String(req.body?.mode ?? "") as DisplayMode;
    if (!DISPLAY_MODES.includes(mode)) return res.status(400).json({ error: "bad choice" });
    if (mode === "username" && !usernameOf(uid(req))) return res.status(400).json({ error: "Set a username first." });
    setDisplayMode(uid(req), mode);
    const pushed = await pushDisplayName(uid(req));
    res.json({ name: displayNameFor(uid(req)), now: pushed });
  });

  /** The owner picks the material and whether the Genesis mark shows (AvoqNumberLooks.pick, sent by the owner's wallet). */
  r.post("/portal/look", requireUser, async (req, res) => {
    const id = parseNumber(String(req.body?.number ?? ""));
    if (!id) return res.status(400).json({ error: "bad number" });
    if (!numbersOwnedBy(walletsOf(uid(req))).includes(id.toString())) return res.status(403).json({ error: "You do not own this number." });
    const materialId = Number(req.body?.materialId ?? 0);
    const hideGenesis = req.body?.hideGenesis === true;
    const [list, level, genesis] = await Promise.all([materials(), levelOf(id), isGenesis(id)]);
    const m = list[materialId];
    if (!Number.isInteger(materialId) || !m) return res.status(400).json({ error: "Unknown material." });
    if (!allowed(m, level, genesis)) return res.status(400).json({ error: `${m.name} is for ${LEVEL_NAMES[m.level]} numbers.` });
    res.json({ number: id.toString(), material: m.name, tx: await pickTx(id, materialId, genesis && hideGenesis) });
  });

  /** Credit mints: tokens in the wallet count after MIN_HOLD (24 h); unclaimed presale tokens count at once. */
  async function creditGate(wallet: Address, cost: number): Promise<string | null> {
    const params = await contractParams();
    if (!params.open) return "Credits work the moment the presale opens.";
    const [h, st] = await Promise.all([holdCheck(wallet), walletStatus(wallet)]);
    const left = creditsFromAmount(h.effective, params.creditSize) - st.used;
    if (left >= cost) return null;
    const leftLater = creditsFromAmount(h.current, params.creditSize) - st.used;
    if (leftLater >= cost && h.fullAt > 0) {
      return `Tokens must stay in this wallet for 24 hours before they count. This wallet has ${cost} credit${cost === 1 ? "" : "s"} at ${utc(h.fullAt)} if nothing moves.`;
    }
    return `This needs ${cost} credit${cost === 1 ? "" : "s"}; this wallet has ${Math.max(0, left)}.`;
  }

  async function buyGate(): Promise<{ error: string } | { params: Awaited<ReturnType<typeof contractParams>> }> {
    const params = await contractParams();
    const bs = buyState(params);
    if (bs.ok) return { params };
    if (bs.reason === "closed") return { error: "Purchases open 24 hours after the presale opens." };
    if (bs.reason === "headstart") return { error: `${HEADSTART_LINE} Numbers for ETH open ${bs.opensAt ? "at " + utc(bs.opensAt) : "24 hours after the opening"}.` };
    return { error: "All numbers for ETH are sold. The remaining numbers are available only with credits." };
  }

  function holdErrorResponse(res: Response, err: unknown): boolean {
    if (err instanceof HoldError) {
      res.status(409).json({ error: err.message });
      return true;
    }
    return false;
  }

  r.post("/portal/choose", requireUser, async (req, res) => {
    const wallet = ownWallet(req, res);
    if (!wallet) return;
    const v = parseVanityInput(String(req.body?.number ?? ""));
    if (!v) return res.status(400).json({ error: "bad number" });
    const id = v.id;
    if (reservedReason(id)) return res.status(409).json({ error: "This number is reserved for the project." });
    const premiumLook = req.body?.premiumLook === true; // 4 credits: premium looks (level 3) for any number
    const gate = await creditGate(wallet, creditCost("choose", isPremiumId(id), premiumLook));
    if (gate) return res.status(403).json({ error: gate });
    if (!(await isAvailableOnChain(id))) return res.status(409).json({ error: "Number is taken." });
    try {
      const word = v.word && !wordProblem(v.word, id) ? v.word : null;
      // The contract call and the signature kind always go together: chooseWithPremiumLook accepts only its own kind, so the
      // signature given after the 2-credit check (choose, ordinary number) can never be used to spend 4 credits.
      const withLook = premiumLook && !isPremiumId(id);
      const sigKind = withLook ? KIND_CHOSEN_PREMIUM_LOOK : KIND_CHOSEN;
      const deadline = takeHold(wallet, uid(req), id.toString(), sigKind);
      const sigDeadline = await chainDeadline(deadline);
      const signature = await signAssignment(wallet, id, sigKind, sigDeadline);
      res.json({ number: id.toString(), formatted: format(id), word, deadline: Number(sigDeadline), premiumLook: premiumLook || isPremiumId(id), tx: txFor(withLook ? "chooseWithPremiumLook" : "choose", { number: id, deadline: sigDeadline, signature, label: word }) });
    } catch (err) {
      if (!holdErrorResponse(res, err)) throw err;
    }
  });

  r.post("/portal/allocate", requireUser, async (req, res) => {
    const wallet = ownWallet(req, res);
    if (!wallet) return;
    const gate = await creditGate(wallet, creditCost("assign", false));
    if (gate) return res.status(403).json({ error: gate });
    try {
      const { number, deadline } = await pickRandomFreeNumber(uid(req), KIND_ORDINARY, wallet);
      const sigDeadline = await chainDeadline(deadline);
      const signature = await signAssignment(wallet, number, KIND_ORDINARY, sigDeadline);
      res.json({ number: number.toString(), formatted: format(number), credits: 1, deadline: Number(sigDeadline), tx: txFor("assign", { number, deadline: sigDeadline, signature }) });
    } catch (err) {
      if (!holdErrorResponse(res, err)) throw err;
    }
  });

  r.post("/portal/buy", requireUser, async (req, res) => {
    const wallet = ownWallet(req, res);
    if (!wallet) return;
    const g = await buyGate();
    if ("error" in g) return res.status(403).json({ error: g.error });
    const { price } = g.params;
    try {
      const { number, deadline } = await pickRandomFreeNumber(uid(req), KIND_PAID, wallet);
      const sigDeadline = await chainDeadline(deadline);
      const signature = await signAssignment(wallet, number, KIND_PAID, sigDeadline);
      res.json({ number: number.toString(), formatted: format(number), deadline: Number(sigDeadline), tx: txFor("buy", { number, deadline: sigDeadline, signature, value: price }) });
    } catch (err) {
      if (!holdErrorResponse(res, err)) throw err;
    }
  });

  /** Buy an ordinary number of one's choice (premium numbers only with credits). */
  r.post("/portal/buy-chosen", requireUser, async (req, res) => {
    const wallet = ownWallet(req, res);
    if (!wallet) return;
    const v = parseVanityInput(String(req.body?.number ?? ""));
    if (!v) return res.status(400).json({ error: "bad number" });
    const id = v.id;
    if (reservedReason(id)) return res.status(409).json({ error: "This number is reserved for the project." });
    if (isPremiumId(id)) return res.status(403).json({ error: "Premium numbers are available only with credits (4 credits)." });
    const g = await buyGate();
    if ("error" in g) return res.status(403).json({ error: g.error });
    const { chosenPrice } = g.params;
    if (!(await isAvailableOnChain(id))) return res.status(409).json({ error: "Number is taken." });
    try {
      const word = v.word && !wordProblem(v.word, id) ? v.word : null;
      const deadline = takeHold(wallet, uid(req), id.toString(), KIND_PAID_CHOSEN);
      const sigDeadline = await chainDeadline(deadline);
      const signature = await signAssignment(wallet, id, KIND_PAID_CHOSEN, sigDeadline);
      res.json({ number: id.toString(), formatted: format(id), word, deadline: Number(sigDeadline), tx: txFor("buyChosen", { number: id, deadline: sigDeadline, signature, value: chosenPrice, label: word }) });
    } catch (err) {
      if (!holdErrorResponse(res, err)) throw err;
    }
  });

  r.post("/portal/confirm", requireUser, async (req, res) => {
    const hash = String(req.body?.hash ?? "");
    if (!/^0x[0-9a-f]{64}$/i.test(hash)) return res.status(400).json({ error: "bad tx hash" });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: hash as `0x${string}`, timeout: 180_000 });
    if (receipt.status !== "success") return res.status(400).json({ error: "Transaction failed on chain." });
    // a node that has not reached this block yet must not turn a confirmed mint into an error page
    const indexed = await syncAfterReceipt(receipt.blockNumber);
    const minted = mintedIn(receipt.logs);
    const mine = numbersOwnedBy(walletsOf(uid(req)));
    markHoldsUsed([...new Set([...mine, ...minted.map(String)])]);
    if (indexed) void pushDisplayName(uid(req)); // a new number or word shows in the messenger at once
    res.json(confirmResult(mine, minted, indexed));
  });

  // ------------------------------------------------------------ public card of a minted number
  /** Public on-chain ownership line for a number (indexed Transfer events) with its Etherscan link. */
  function ownershipLine(n: string): { text: string; url: string | null } | undefined {
    const o = ownershipOf(n);
    return o ? { text: ownershipText(o), url: etherscanTokenUrl(config.chain.chainId, config.chain.numbersAddress, n) } : undefined;
  }

  /** Everything the card shows for a minted number, read from chain (owner's look included). */
  async function cardData(id: bigint) {
    const [genesis, serial] = await Promise.all([isGenesis(id), serialOf(id)]);
    const look = await lookOf(id, genesis).catch(() => ({ materialId: 0, material: "", hideGenesis: false, genesisShown: genesis }));
    const word = vanityLabel(id.toString());
    const material = look.material ? presetFor(look.material) : null;
    const version = ogVersion([id.toString(), look.material, JSON.stringify(material), look.genesisShown, word, serial.toString()]); // a changed preset is a new picture
    return { d: { id, genesis: look.genesisShown, word, serial, material }, version };
  }
  r.get("/card/:number", async (req, res) => {
    const v = parseVanityInput(req.params.number);
    if (!v || !numberOwner(v.id.toString())) return res.status(404).type("html").send(page("Not found", '<div class="card"><h1>No such AVOQ number</h1><p>This number has not been issued.</p></div>'));
    const { d, version } = await cardData(v.id);
    res.set(cardHeaders).type("html").send(cardHtml(d, undefined, { base: config.issuer, ogVersion: version, presaleUrl: PRESALE_URL, ownership: ownershipLine(v.id.toString()) }));
  });
  /** Link preview picture of the card (X, Telegram): rendered once per look, then served from disk. */
  r.get("/card/:number/og.png", async (req, res) => {
    const id = parseNumber(req.params.number);
    if (!id || !numberOwner(id.toString())) return res.status(404).type("text").send("not found");
    const { version } = await cardData(id);
    try {
      const png = await ogPng(id.toString(), version);
      res.set({ "cache-control": "public, max-age=300", "x-content-type-options": "nosniff" }).type("png").send(png);
    } catch (err) {
      console.warn("[og] render failed", (err as Error).message);
      res.status(503).type("text").send("preview not available");
    }
  });

  // ------------------------------------------------------------ public directory: number -> Matrix user id
  /** Resolve a number (digits or keypad letters, e.g. "+696 INFINITY") to the account that owns it. */
  r.get("/api/resolve/:number", (req, res) => {
    const v = parseVanityInput(req.params.number);
    if (!v) return res.status(400).json({ error: "bad number" });
    const row = findUserByNumber(v.id.toString());
    if (!row) return res.status(404).json({ error: "unknown number" });
    const label = vanityLabel(v.id.toString());
    const own = ownershipOf(v.id.toString());
    res.json({ number: v.id.toString(), formatted: format(v.id), label, display: formatWithLabel(v.id, label), sub: row, genesis: genesisIndex(v.id.toString()),
      ownership: own ? { ...own, text: ownershipText(own), etherscan: etherscanTokenUrl(config.chain.chainId, config.chain.numbersAddress, v.id.toString()) } : null });
  });

  return r;
}

import { db, endOidcSessions, numberOwner, vanityLabel } from "../db.js";
/** Genesis marks indexed from the contract's Genesis events (filled by syncNumbers). */
function genesisIndex(number: string): boolean {
  return !!db.prepare("SELECT 1 FROM sync_state WHERE key = ?").get(`genesis:${number}`);
}
function findUserByNumber(number: string): string | undefined {
  const r = db
    .prepare("SELECT i.user_id FROM numbers n JOIN identities i ON i.kind = 'wallet' AND i.value = n.owner WHERE n.number = ?")
    .get(number) as { user_id: string } | undefined;
  return r?.user_id;
}
