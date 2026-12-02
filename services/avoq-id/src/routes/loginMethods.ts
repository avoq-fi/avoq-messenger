import type { Request, Response } from "express";
import { config, numbersLive } from "../config.js";
import { loginPage } from "../views.js";
import { smsAvailable } from "../auth/sms.js";
import { telegramLoginEnabled } from "../auth/telegramLogin.js";
import { waveClosed } from "../beta.js";
import type { LoginTab } from "../views.js";

/** The sign-in methods this server can actually deliver; the page shows only those. */
export function loginMethods(): { phone: boolean; telegram: boolean; wallet: boolean } {
  // the wallet path signs in with a +696 number: it exists only once the contract is configured
  return { phone: smsAvailable(), telegram: telegramLoginEnabled(), wallet: numbersLive() };
}

/** The tab from ?tab=, falling back to the first method this server offers (Telegram first: it is free). */
export function loginTab(req: Request): LoginTab {
  const m = loginMethods();
  const q = req.query.tab;
  if (q === "wallet" && m.wallet) return "wallet";
  if (q === "phone" && m.phone) return "phone";
  if (q === "telegram" && m.telegram) return "telegram";
  return m.telegram ? "telegram" : m.phone ? "phone" : "wallet";
}

/** loginPage with this server's methods and chain filled in. */
export function renderLogin(opts: Omit<Parameters<typeof loginPage>[0], "chainId" | "methods">): string {
  // while no seat is open the invite field moves to the top of the start form, before the Telegram step
  const inviteRequired = opts.inviteRequired ?? (opts.showInvite ? waveClosed() : false);
  return loginPage({ ...opts, inviteRequired, chainId: config.chain.chainId, methods: loginMethods() });
}

/** The code boxes post with Accept: application/json and animate the answer; the plain form gets HTML. */
export function wantsJson(req: Request): boolean {
  return (req.get("accept") ?? "").startsWith("application/json");
}

/** A failed code check as JSON: `restart` tells the page the attempt is over (expired, too many tries). */
export function codeError(res: Response, status: number, message: string): void {
  res.status(status).json({ error: message, restart: /expired|Start again/.test(message) });
}

/** How a new user gets an account here, for messages that send them there ("Sign in with Telegram first"). */
export function firstSignInMethod(): string {
  const m = loginMethods();
  return m.telegram ? "Telegram" : m.phone ? "your phone" : "an invite";
}
