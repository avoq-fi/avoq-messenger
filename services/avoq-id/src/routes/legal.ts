import { Router } from "express";
import { page } from "../views.js";

/** Legal pages of the service, also referenced by the apps' OAuth client metadata. */
export function legalRoutes(): Router {
  const r = Router();
  r.get("/terms", (_req, res) => res.type("html").send(page("Terms of Use", TERMS_HTML)));
  r.get("/privacy", (_req, res) => res.type("html").send(page("Privacy Policy", PRIVACY_HTML)));
  /** AGPL section 13 offer: where the complete corresponding source of the distributed clients lives. */
  r.get("/source", (_req, res) => {
    const repo = process.env.SOURCE_URL ?? "";
    const link = repo ? `<p><a href="${repo}">${repo}</a></p>` : `<p class="muted">Repository link: published with the public beta.</p>`;
    res.type("html").send(
      page(
        "Source code",
        `<div class="card"><h1>Source code and licences</h1>
        <p>The Avoq apps are modified builds of open-source software. The complete corresponding source of every distributed build (upstream version, our patches, build scripts) is available here, as required by the GNU AGPL v3:</p>${link}
        <table>
          <tr><td>Avoq web app</td><td>Element Web v1.12.35, AGPL-3.0, with Avoq patch</td></tr>
          <tr><td>Avoq Android app</td><td>Element X Android v26.11.1, AGPL-3.0, with Avoq patch</td></tr>
          <tr><td>Homeserver</td><td>Tuwunel v1.9.4, Apache-2.0, with Avoq patch</td></tr>
          <tr><td>Avoq ID and portal</td><td>Avoq, AGPL-3.0</td></tr>
          <tr><td>Avoq name, logo, icons and artwork</td><td>Avoq, all rights reserved (not covered by the code licences)</td></tr>
        </table>
        <p><small>Element and Matrix are trademarks of their owners; Avoq is not affiliated with them.</small></p></div>`,
      ),
    );
  });
  r.get("/beta", (_req, res) =>
    res.type("html").send(
      page(
        "Public beta",
        `<div class="card"><h1>Avoq public beta</h1>
        <p>This is a beta. Expect rough edges, and read what it does differently from a finished messenger:</p>
        <ul>
          <li><b>72-hour server memory.</b> The server deletes encrypted messages and media 72 hours after they were sent. Your devices keep what they already received. A device that stays offline for more than three days misses what was sent meanwhile, and a device added later sees at most the last three days.</li>
          <li><b>No push notifications.</b> The beta app has no push service (no Google or Apple push, no third parties). Open the app to see new messages.</li>
          <li><b>No voice or video calls, no large files.</b> Text and small images only. Uploads are limited to a few megabytes.</li>
          <li><b>+696 numbers and keypad words</b> are claimed with credits by presale participants and $VOQ holders (<a href="/terms#claim-credits">rules</a>). Everyone else signs in with a one-time code from our Telegram bot @AvoqIdBot, with no phone number, and picks an <span class="mono">@username</span>. You can check whether a number or word is still free in the portal.</li>
          <li><b>Adding a second device.</b> Create your recovery key on your first device (Settings, Encryption). When you sign in on another device, confirm it from the device you already use or enter the recovery key. Do not choose "reset" unless you have lost every device: a reset breaks secure sending with people who verified you.</li>
          <li><b>Sign-in codes</b> are sent by our own Telegram bot @AvoqIdBot in a private chat. You never enter a phone number, and classic SMS is not used in the beta.</li>
          <li><b>Your account stays</b> after the beta: identities, numbers and usernames carry over to the production service.</li>
        </ul>
        <p>Abuse reports: use "Report" in the app, or write to <a href="mailto:contact@avoq.fi">contact@avoq.fi</a>.</p>
        <p><small>The beta is provided "as is" under the <a href="/terms">Terms of Use</a>, including the <a href="/terms#restricted-jurisdictions">Restricted Jurisdictions</a> and <a href="/terms#claim-credits">+696 Claim Credits &amp; Number Classification</a> rules. Data handling: <a href="/privacy">Privacy Notice</a>.</small></p></div>`,
      ),
    ),
  );
  return r;
}

/** Privacy policy. Every period below is the one the code and the server configuration enforce; change both together. */
const PRIVACY_HTML = `<div class="card"><h1>Privacy Policy</h1>
<p><small>Last updated 27 November 2026. Applies to AVOQ Messenger (Android and Web/PWA), AVOQ ID and the +696 number portal.</small></p>
<p>AVOQ is built around minimal data collection. We do not ask for your name or documents, do not use advertising trackers, do not sell user data, and delete data as soon as it is no longer needed. This page lists everything we do keep, why, and for how long.</p></div>

<div class="card"><h2>What we keep and for how long</h2><table class="kv">
<tr><td><b>Phone number</b> (if you sign in by phone)</td><td>Stored only as a keyed hash (HMAC-SHA256), never as the number itself. Kept until you delete your account.</td></tr>
<tr><td><b>Telegram account</b> (if you sign in with Telegram)</td><td>Stored only as a keyed hash (HMAC-SHA256) of your Telegram user ID. We never store your phone number, name, username or chat. Kept until you delete your account.</td></tr>
<tr><td><b>Telegram sign-in link</b></td><td>A one-time token, stored only as a hash and tied to the first Telegram account that opens it. Valid for 10 minutes; deleted when used or after it expires.</td></tr>
<tr><td><b>Sign-in code</b></td><td>Stored only as a hash. Deleted when used or after 5 minutes.</td></tr>
<tr><td><b>Code request records</b></td><td>The phone or Telegram hash and a time, used to limit how many codes can be requested. Deleted after about 2 hours.</td></tr>
<tr><td><b>Wallet addresses</b> you connect</td><td>Kept until you remove them by deleting your account.</td></tr>
<tr><td><b>Username</b></td><td>Kept until you change it or delete your account.</td></tr>
<tr><td><b>Display preferences</b></td><td>How you are shown in the messenger (number, keypad word or username). Kept until you change them or delete your account.</td></tr>
<tr><td><b>Messages and files</b></td><td>Private chats and media are end-to-end encrypted: our server stores them but cannot read them. Public rooms such as <span class="mono">#avoq-news</span> are not encrypted. Every message and file is deleted from the server after 72 hours. Copies on your devices and on the devices of the people you write to stay there until you or they remove them.</td></tr>
<tr><td><b>Room information</b></td><td>Who is in a room, its name and settings, and your devices' public encryption keys are needed to deliver messages. Kept while the room or your account exists.</td></tr>
<tr><td><b>IP address</b></td><td>Used in memory to stop abuse (rate limits) and forgotten within about an hour. Our servers keep no access logs.</td></tr>
<tr><td><b>Backups</b></td><td>Encrypted before they leave the service. Messenger backups rotate every night: a message can remain in an encrypted backup for up to 26 hours after the server deleted it, so at most 72 hours on the server plus up to 26 hours in an encrypted backup. AVOQ ID backups (accounts, hashes, wallet links) are replaced after 14 days.</td></tr>
</table></div>

<div class="card"><h2>Who else sees what</h2>
<p><b>Telegram (AVOQ sign-in bot).</b> When you sign in with Telegram, you open our bot @AvoqIdBot and it sends you a one-time code in a private chat. Telegram delivers that chat and handles it under its own privacy policy, as with any Telegram conversation. Our server receives your message from Telegram, keeps only the keyed hash of your Telegram user ID, and never stores your phone number, name, username or the chat itself.</p>
<p><b>Telegram (Telegram Gateway).</b> When phone sign-in is offered and you sign in by phone, we send your phone number and the 6-digit code to Telegram, which delivers the code to your Telegram app. Telegram receives the number only to deliver the code and handles it under its own privacy policy. If you sign in with an AVOQ +696 number and your wallet, no phone number is involved at all.</p>
<p><b>Cloudflare Turnstile.</b> The code request form may show a Cloudflare check against automated abuse. Cloudflare sees your IP address and browser signals for that check.</p>
<p><b>Ethereum.</b> +696 numbers are NFTs on the public Ethereum blockchain. Who owns which number, the keypad word set on it and every transfer are public there and cannot be deleted by anyone. Our server reads the chain through a node provider; your device does not.</p>
<p><b>Market prices.</b> Our server fetches prices from a data provider. Your device never contacts it.</p>
<p>We do not sell data, show ads, use analytics or advertising identifiers, or send crash reports anywhere. Upstream analytics and crash telemetry have been removed from the apps, and they contain no Google services.</p></div>

<div class="card"><h2>Website, early alerts and the Telegram referral draw</h2>
<p><b>avoq.fi and presale.avoq.fi/early.</b> No tracking cookies and no third-party ad scripts. Only your submitted email address and a daily-salted IP hash for anti-spam rate limiting are stored. You can opt out anytime by replying to any email or writing to <a href="mailto:contact@avoq.fi">contact@avoq.fi</a>. Early-alert email records are purged within 30 days after the presale and launch campaign conclude.</p>
<p><b>Telegram community referral draw.</b> The official bot temporarily stores your Telegram user ID, public username, submitted public Ethereum address, optional email, and invite records solely to run the draw and alerts. Campaign database records are purged within 30 days after final prize distribution. To keep draw results publicly verifiable, the archived verification list (containing only pseudonymous entry IDs and public Telegram handles, never wallets or emails) remains available.</p>
<p><b>Public blockchain data.</b> Interactions with AVOQ smart contracts ($VOQ, presale, and +696 ERC-721 numbers) occur on the public Ethereum blockchain and are permanently public and immutable.</p></div>

<div class="card"><h2>Your rights</h2>
<p>You can see your account in the <a href="/portal">portal</a>, change your username, and <a href="/portal/account/delete">delete your account</a> at any time. Deleting removes your phone or Telegram hash, wallet links, username, sessions and messenger account at once; backups that still hold them are overwritten within 14 days. Your +696 NFT stays in your wallet because it is yours, not ours.</p>
<p>You may request access, correction, or erasure of your data at any time via <a href="mailto:contact@avoq.fi">contact@avoq.fi</a>. Under data protection law (such as the GDPR) you may also complain to your data protection authority.</p></div>

<div class="card"><h2>Other</h2>
<p>AVOQ is not meant for children under 16.</p>
<p>If this policy changes, the new version is published here with a new date before it applies. See also the <a href="/terms">Terms of Use</a>.</p></div>`;

/** Terms of Use. The two named rule sets are sections of this page; the list links to them. */
const TERMS_HTML = `<div class="card"><h1>AVOQ Terms of Use &amp; Beta Disclaimer</h1>
<p><small>Last updated 25 November 2026. Applies to Avoq Messenger, 696.avoq.fi and related web interfaces.</small></p>
<ol>
<li><b>Beta Software ("As Is"):</b> AVOQ Messenger, 696.avoq.fi, and related web interfaces are provided in Beta on an "as is" and "as available" basis, without warranties of any kind.</li>
<li><b>Self-Custody:</b> You are solely responsible for safeguarding your Ethereum wallet, private keys, seed phrases, and Messenger recovery key.</li>
<li><b>Restricted Jurisdictions &amp; +696 Utility:</b> The <a href="#restricted-jurisdictions">Restricted Jurisdictions</a> rules and the <a href="#claim-credits">+696 Claim Credits &amp; Number Classification</a> rules apply in full.</li>
<li><b>Acceptable Use:</b> Users agree not to use AVOQ Messenger for illegal activity, automated spam, abuse, or impersonation.</li>
</ol></div>

<div class="card" id="restricted-jurisdictions"><h2>Restricted Jurisdictions &amp; Participant Responsibility</h2>
<p>The $VOQ token and the AVOQ presale are not intended for, offered to, or directed at citizens, residents, or entities located in the European Union (EU), the United States of America (US), or any other jurisdiction where the acquisition, holding, or transfer of digital assets is restricted or prohibited by applicable law.</p>
<p>Because AVOQ operates via autonomous smart contracts on a permissionless public blockchain (Ethereum) without centralized identity verification, the project has no technical means to verify the identity, citizenship, or residency of buyers or holders. Accordingly, it is the sole responsibility of each participant to ensure compliance with all laws and regulations applicable in their jurisdiction.</p>
<p>By participating in the presale, interacting with the AVOQ smart contracts, or acquiring $VOQ at any time thereafter, you expressly confirm and represent that you are not a resident or citizen of the European Union, the United States, or any other restricted jurisdiction, that you are fully aware of and accept all risks associated with digital assets, and that you act strictly on your own initiative and at your own sole responsibility.</p></div>

<div class="card" id="claim-credits"><h2>+696 Claim Credits &amp; Number Classification</h2>
<p>+696 claim credits are a per-wallet, non-transferable utility entitlement calculated live from a wallet's eligible $VOQ holdings (held or presale-owed), minus credits already used by that wallet. Credits themselves cannot be sent, traded, or sold between wallets, and confer no right to financial return, equity, or dividends.</p>
<p>Minted +696 numbers are standard ERC-721 tokens on Ethereum. Upon transfer, the number's visual look level and Genesis status remain permanently attached to the token, while any personal keypad word and active material selection reset to defaults for the new owner. A number's on-chain Class (Ordinary or Premium) is determined strictly by its digit pattern; choosing a Level 3 visual finish for an Ordinary number (with or without a keypad word) with 4 credits sets its permanent look level to Level 3 without changing its Class.</p></div>

<div class="card"><p><a href="/privacy">Privacy Notice</a> · <a href="/beta">Public beta</a> · <a href="mailto:contact@avoq.fi">contact@avoq.fi</a></p></div>`;
