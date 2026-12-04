import { Router, type Request, type Response } from "express";
import { pushDisplayName } from "../display.js";
import type Provider from "oidc-provider";
import { config } from "../config.js";
import { SmsError, startSms, verifySms } from "../auth/sms.js";
import { SiweError, newSiweMessage, verifySiwe } from "../auth/siwe.js";
import { createUser, findUserByIdentity, linkIdentity, needsUsername, numbersOwnedBy, setUsername } from "../db.js";
import { usernamePage } from "../views.js";
import { codeError, firstSignInMethod, loginTab, loginMethods, renderLogin, wantsJson } from "./loginMethods.js";
import { TelegramLoginError, devBotCode, startTelegramLogin, telegramLink, telegramLoginPending, verifyTelegramLogin } from "../auth/telegramLogin.js";
import { rateLimit, readSignedValue, signValue } from "../guards.js";
import { networkKey, verifyTurnstile } from "../smsPolicy.js";
import { UsernameError, validateUsername } from "../username.js";
import { inviteEnabled, inviteStartCheck, inviteValid, signUpFrom } from "../beta.js";

const PENDING = "avoq_pending";
/** The Telegram sign-in this browser is in the middle of (start token and invite, signed). It signs nobody in: the code is still needed. */
const TG_PENDING = "avoq_tg";
const tgCookie = { httpOnly: true, sameSite: "lax" as const, secure: !config.devMode, path: "/interaction" };

/** SMS sends are the one endpoint that costs money per call: 10 per IP per hour on top of the per-phone limit. */
const smsLimiter = rateLimit({ windowSeconds: 3600, max: 10 });
const smsNetLimiter = rateLimit({ windowSeconds: 3600, max: 40, key: (req) => networkKey(req.ip) });
/** Telegram start links cost nothing to send but fill a table: 20 per IP per hour, 60 per network. Code guesses: 30 per IP per hour. */
const tgStartLimiter = rateLimit({ windowSeconds: 3600, max: 20 });
const tgStartNetLimiter = rateLimit({ windowSeconds: 3600, max: 60, key: (req) => networkKey(req.ip) });
const tgVerifyLimiter = rateLimit({ windowSeconds: 3600, max: 30 });

/** The human login step of the OIDC flow: Telegram bot code (phone code only where that provider is enabled) or wallet signature, then auto-consent (first-party). */
export function interactionRoutes(provider: Provider): Router {
  const r = Router();

  const base = (uid: string) => `/interaction/${uid}`;

  async function finishLogin(req: Request, res: Response, userId: string): Promise<string> {
    // never remembered: the browser keeps no sign-in that a later authorization request could reuse (see oidc.ts)
    const result = { login: { accountId: userId, remember: false } };
    const redirect = await provider.interactionResult(req, res, result, { mergeWithLastSubmission: false });
    // Brings the Matrix display name up to date after the login reaches the homeserver (a name push missed while the
    // homeserver was down is caught up here). A first login has no Matrix account yet: registration sets the name.
    setTimeout(() => void pushDisplayName(userId), 15_000).unref();
    return redirect;
  }

  /**
   * A verified login: the username step first if the account has none, else the OIDC result. The code boxes ask for
   * JSON and follow `redirect` after their success animation; the plain form gets the page or a redirect.
   */
  async function signedIn(req: Request, res: Response, uid: string, userId: string) {
    if (needsUsername(userId)) {
      // Half-finished login: the account exists, the username step follows before the OIDC result is issued.
      res.cookie(PENDING, signValue(userId, 600), { httpOnly: true, sameSite: "lax", secure: !config.devMode, path: `/interaction/${uid}`, maxAge: 600_000 });
      if (wantsJson(req)) return res.json({ redirect: `${base(uid)}/username` });
      return res.type("html").send(usernamePage({ action: `${base(uid)}/username` }));
    }
    const redirect = await finishLogin(req, res, userId);
    if (wantsJson(req)) return res.json({ redirect });
    res.redirect(redirect);
  }

  r.get("/interaction/:uid/username", async (req, res, next) => {
    try {
      const { uid } = await provider.interactionDetails(req, res);
      if (!readSignedValue(req.cookies?.[PENDING])) return res.redirect(base(uid));
      res.type("html").send(usernamePage({ action: `${base(uid)}/username` }));
    } catch (err) {
      next(err);
    }
  });

  r.get("/interaction/:uid", async (req, res, next) => {
    try {
      const details = await provider.interactionDetails(req, res);
      const uid = details.uid;
      if (details.prompt.name === "consent") {
        // First-party client: grant everything requested without a consent screen.
        const grantId = details.grantId;
        const grant = grantId
          ? await provider.Grant.find(grantId)
          : new provider.Grant({ accountId: details.session?.accountId, clientId: details.params.client_id as string });
        if (!grant) throw new Error("grant not found");
        const missing = details.prompt.details as { missingOIDCScope?: string[]; missingOIDCClaims?: string[]; missingResourceScopes?: Record<string, string[]> };
        if (missing.missingOIDCScope) grant.addOIDCScope(missing.missingOIDCScope.join(" "));
        if (missing.missingOIDCClaims) grant.addOIDCClaims(missing.missingOIDCClaims);
        if (missing.missingResourceScopes) {
          for (const [indicator, scopes] of Object.entries(missing.missingResourceScopes)) grant.addResourceScope(indicator, scopes.join(" "));
        }
        const newGrantId = await grant.save();
        const redirect = await provider.interactionResult(req, res, { consent: { grantId: newGrantId } }, { mergeWithLastSubmission: true });
        return res.redirect(redirect);
      }
      const tab = loginTab(req);
      // Back from Telegram with the sign-in page closed on the way: the new page continues at the code field.
      // "Start again" carries ?tab= and gets the first step.
      const [token, invite] = (readSignedValue(req.cookies?.[TG_PENDING]) ?? "").split("~");
      // "Start again" (and a change of tab) ends the pending step for good: the next page starts at the first step too
      if (req.query.tab) res.clearCookie(TG_PENDING, tgCookie);
      if (tab === "telegram" && !req.query.tab && token && telegramLoginPending(token)) {
        return res.type("html").send(renderLogin({ base: base(uid), tab, tg: { token, link: telegramLink(token) }, invite }));
      }
      res.type("html").send(renderLogin({ base: base(uid), tab, showInvite: inviteEnabled() }));
    } catch (err) {
      next(err);
    }
  });

  r.post("/interaction/:uid/sms/start", smsLimiter, smsNetLimiter, async (req, res, next) => {
    try {
      const { uid } = await provider.interactionDetails(req, res);
      const phoneInput = String(req.body?.phone ?? "");
      const invite = String(req.body?.invite ?? "").trim();
      try {
        if (!loginMethods().phone) throw new SmsError("Phone sign-in is not available. Use Telegram instead.");
        if (!(await verifyTurnstile(req.body?.["cf-turnstile-response"], req.ip))) throw new SmsError("Please complete the human check and try again.");
        const inviteErr = inviteStartCheck(invite, req.ip);
        if (inviteErr) throw new SmsError(inviteErr);
        const { phone, devCode } = await startSms(phoneInput);
        res.type("html").send(renderLogin({ base: base(uid), tab: "phone", phone, codeSent: true, devCode, invite }));
      } catch (e) {
        if (e instanceof SmsError) return res.status(400).type("html").send(renderLogin({ base: base(uid), tab: "phone", phone: phoneInput, error: e.message, invite, showInvite: inviteEnabled() }));
        throw e;
      }
    } catch (err) {
      next(err);
    }
  });

  r.post("/interaction/:uid/sms/verify", async (req, res, next) => {
    try {
      const { uid } = await provider.interactionDetails(req, res);
      const phone = String(req.body?.phone ?? "");
      const code = String(req.body?.code ?? "");
      const invite = String(req.body?.invite ?? "").trim();
      let phoneHash: string;
      try {
        phoneHash = verifySms(phone, code);
      } catch (e) {
        if (e instanceof SmsError) {
          if (wantsJson(req)) return codeError(res, 400, e.message);
          return res.status(400).type("html").send(renderLogin({ base: base(uid), tab: "phone", phone, codeSent: true, error: e.message, invite }));
        }
        throw e;
      }
      let userId = findUserByIdentity("phone", phoneHash);
      if (!userId) {
        // New account: the beta waiting room decides (existing accounts always sign in).
        const a = signUpFrom(req.ip, invite || undefined, () => {
          const id = createUser();
          linkIdentity("phone", phoneHash, id);
          return id;
        });
        if (!a.ok && wantsJson(req)) return res.status(403).json({ error: a.reason, restart: true });
        if (!a.ok) return res.status(403).type("html").send(renderLogin({ base: base(uid), tab: "phone", error: a.reason, showInvite: true, phone, invite }));
        userId = a.userId;
      }
      return await signedIn(req, res, uid, userId);
    } catch (err) {
      next(err);
    }
  });

  r.post("/interaction/:uid/telegram/start", tgStartLimiter, tgStartNetLimiter, async (req, res, next) => {
    try {
      const { uid } = await provider.interactionDetails(req, res);
      const invite = String(req.body?.invite ?? "").trim();
      if (!loginMethods().telegram) return res.redirect(base(uid));
      if (!(await verifyTurnstile(req.body?.["cf-turnstile-response"], req.ip))) {
        return res.status(400).type("html").send(renderLogin({ base: base(uid), tab: "telegram", error: "Please complete the human check and try again.", invite, showInvite: inviteEnabled() }));
      }
      // a typed invite is checked before the bot step, so a wrong code never costs a Telegram round trip
      const inviteErr = inviteStartCheck(invite, req.ip);
      if (inviteErr) return res.status(400).type("html").send(renderLogin({ base: base(uid), tab: "telegram", error: inviteErr, invite, showInvite: true }));
      const { token, link } = startTelegramLogin();
      const ttl = config.telegramLogin.linkTtlSeconds;
      res.cookie(TG_PENDING, signValue(`${token}~${inviteValid(invite) ?? ""}`, ttl), { ...tgCookie, maxAge: ttl * 1000 });
      res.type("html").send(renderLogin({ base: base(uid), tab: "telegram", tg: { token, link }, invite, devCode: await devBotCode(token) }));
    } catch (err) {
      next(err);
    }
  });

  r.post("/interaction/:uid/telegram/verify", tgVerifyLimiter, async (req, res, next) => {
    try {
      const { uid } = await provider.interactionDetails(req, res);
      const token = String(req.body?.token ?? "");
      const invite = String(req.body?.invite ?? "").trim();
      let tgHash: string;
      try {
        tgHash = verifyTelegramLogin(token, String(req.body?.code ?? "").trim());
      } catch (e) {
        if (!(e instanceof TelegramLoginError)) throw e;
        if (wantsJson(req)) return codeError(res, 400, e.message);
        const again = /expired|Start again/.test(e.message);
        return res.status(400).type("html").send(
          renderLogin({ base: base(uid), tab: "telegram", error: e.message, invite, tg: again ? undefined : { token, link: telegramLink(token) }, showInvite: inviteEnabled() }),
        );
      }
      res.clearCookie(TG_PENDING, tgCookie);
      let userId = findUserByIdentity("telegram", tgHash);
      if (!userId) {
        const a = signUpFrom(req.ip, invite || undefined, () => {
          const id = createUser();
          linkIdentity("telegram", tgHash, id);
          return id;
        });
        if (!a.ok && wantsJson(req)) return res.status(403).json({ error: a.reason, restart: true });
        if (!a.ok) return res.status(403).type("html").send(renderLogin({ base: base(uid), tab: "telegram", error: a.reason, showInvite: true, invite }));
        userId = a.userId;
      }
      return await signedIn(req, res, uid, userId);
    } catch (err) {
      next(err);
    }
  });

  r.post("/interaction/:uid/username", async (req, res, next) => {
    try {
      const { uid } = await provider.interactionDetails(req, res);
      const userId = readSignedValue(req.cookies?.[PENDING]);
      if (!userId) return res.redirect(base(uid));
      const value = String(req.body?.username ?? "");
      try {
        const name = validateUsername(value);
        if (!setUsername(userId, name)) throw new UsernameError("That username is taken.");
      } catch (e) {
        if (e instanceof UsernameError) return res.status(400).type("html").send(usernamePage({ action: `${base(uid)}/username`, error: e.message, value }));
        throw e;
      }
      res.clearCookie(PENDING, { path: `/interaction/${uid}` });
      const redirect = await finishLogin(req, res, userId);
      res.redirect(redirect);
    } catch (err) {
      next(err);
    }
  });

  r.get("/interaction/:uid/wallet/nonce", async (req, res, next) => {
    try {
      await provider.interactionDetails(req, res);
      const address = String(req.query.address ?? "");
      if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return res.status(400).json({ error: "bad address" });
      res.json(newSiweMessage(address as `0x${string}`, "login"));
    } catch (err) {
      next(err);
    }
  });

  r.post("/interaction/:uid/wallet/verify", async (req, res, next) => {
    try {
      await provider.interactionDetails(req, res);
      const { message, signature } = req.body ?? {};
      if (typeof message !== "string" || typeof signature !== "string") return res.status(400).json({ error: "bad request" });
      let address: string;
      try {
        address = await verifySiwe(message, signature as `0x${string}`, "login");
      } catch (e) {
        if (e instanceof SiweError) return res.status(400).json({ error: e.message });
        throw e;
      }
      let userId = findUserByIdentity("wallet", address);
      if (!userId) {
        // A wallet nobody has linked yet may sign in only if it holds an Avoq number.
        const owned = numbersOwnedBy([address]);
        if (owned.length === 0) {
          return res.status(403).json({ error: `This wallet holds no AVOQ number. Sign in with ${firstSignInMethod()} first, then get a number in the portal.` });
        }
        userId = createUser();
        linkIdentity("wallet", address, userId);
      }
      const redirect = await finishLogin(req, res, userId);
      res.json({ redirect });
    } catch (err) {
      next(err);
    }
  });

  return r;
}
