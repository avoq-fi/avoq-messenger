import { SmsError, type SmsProvider } from "./sms.js";

/**
 * Production transports. Neither has been exercised against a live account yet (no accounts exist);
 * both follow the providers' public HTTP APIs and fail loudly on non-2xx responses.
 */

/** Telegram Gateway: delivers the code as a Telegram message to the phone number (about 0.01 USD each). */
export class TelegramGatewaySms implements SmsProvider {
  constructor(private readonly token: string) {}
  async send(e164: string, text: string): Promise<void> {
    // The gateway renders its own template; we pass the numeric code it must contain.
    const code = /\d{6}/.exec(text)?.[0];
    if (!code) throw new Error("telegram gateway: no code in message");
    const r = await fetch("https://gatewayapi.telegram.org/sendVerificationMessage", {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify({ phone_number: e164.replace("+", ""), code, code_length: 6, ttl: 300 }),
      signal: AbortSignal.timeout(10_000),
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!r.ok || j.ok === false) {
      const err = j.error ?? "";
      // Documented gateway errors that are the user's situation rather than ours
      if (/PHONE_NUMBER_INVALID/.test(err)) throw new SmsError("That phone number is not valid.");
      if (/PHONE_NUMBER_NOT_FOUND|USER_NOT_FOUND|PHONE_NUMBER_BANNED/.test(err)) throw new SmsError("This number has no Telegram account. The beta delivers codes through Telegram; classic SMS comes later.");
      if (/FLOOD|TOO_MANY/.test(err)) throw new SmsError("Too many codes requested. Try again later.");
      throw new Error(`telegram gateway: ${r.status} ${err}`);
    }
  }
}

/** Twilio Programmable Messaging: plain SMS from a purchased number or messaging service. */
export class TwilioSms implements SmsProvider {
  constructor(
    private readonly accountSid: string,
    private readonly authToken: string,
    private readonly from: string,
  ) {}
  async send(e164: string, text: string): Promise<void> {
    const body = new URLSearchParams({ To: e164, Body: text });
    if (this.from.startsWith("MG")) body.set("MessagingServiceSid", this.from);
    else body.set("From", this.from);
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${this.accountSid}/Messages.json`, {
      method: "POST",
      headers: {
        authorization: "Basic " + Buffer.from(`${this.accountSid}:${this.authToken}`).toString("base64"),
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`twilio: ${r.status} ${(await r.text()).slice(0, 200)}`);
  }
}
