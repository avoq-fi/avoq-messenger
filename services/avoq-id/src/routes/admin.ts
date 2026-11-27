import { Router, type Request, type Response, type NextFunction } from "express";
import { pendingMatrixDeactivations } from "../accountDelete.js";
import { timingSafeEqual } from "node:crypto";
import { db } from "../db.js";
import { page } from "../views.js";
import { escapeHtml as e } from "../oidc.js";
import { format, isPremiumId } from "../numbers.js";
import { contractParams, publicClient } from "../chain.js";
import { config } from "../config.js";
import { activeHoldCount } from "../holds.js";
import { InviteError, beta, createCustomInvite, createInvites, disableInvite, listInvites, signupsToday, totalAccounts } from "../beta.js";
import { attemptsToday, smsPolicy, spentTodayCents } from "../smsPolicy.js";

/**
 * Operator overview. Protected by ADMIN_TOKEN (env); unset = the page does not exist.
 * The token is accepted ONLY in the Authorization header ("Bearer <token>"): never in the address, so it cannot end
 * up in proxy logs, browser history or a Referer. /admin itself is an empty shell that asks for the token, keeps it
 * in memory for that tab only and loads the overview from /admin/view with the header.
 * Shows aggregate counts only: no phone numbers (they are hashed anyway), no message data (the service never has it).
 */
function adminAuth(req: Request, res: Response, next: NextFunction) {
  const want = process.env.ADMIN_TOKEN;
  if (!want) return res.status(404).end();
  const got = /^Bearer\s+(\S+)$/i.exec(req.get("authorization") ?? "")?.[1] ?? "";
  const a = Buffer.from(got), b = Buffer.from(want);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return res.status(401).type("text").send("unauthorized");
  next();
}

function count(sql: string, ...args: unknown[]): number {
  return (db.prepare(sql).get(...args) as { c: number }).c;
}

export function adminRoutes(): Router {
  const r = Router();

  r.get("/admin/stats.json", adminAuth, async (_req, res) => {
    res.json(await stats());
  });

  /** Beta waves: POST {count, uses, note} creates invite codes; GET lists them. Codes are shown once here, never logged. */
  //   {code: "CHANNELNAME", uses, note} instead creates exactly that one code (AVOQ- is added), 409 if it exists.
  r.post("/admin/invites", adminAuth, (req, res) => {
    const count = Math.min(Math.max(Number(req.body?.count ?? 1), 1), 500);
    const uses = Math.min(Math.max(Number(req.body?.uses ?? 1), 1), 10_000);
    const note = String(req.body?.note ?? "").slice(0, 80);
    const custom = String(req.body?.code ?? "").trim();
    try {
      res.json({ codes: custom ? [createCustomInvite(custom, uses, note)] : createInvites(count, uses, note) });
    } catch (err) {
      if (err instanceof InviteError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  });
  r.post("/admin/invites/disable", adminAuth, (req, res) => {
    const ok = disableInvite(String(req.body?.code ?? ""));
    res.status(ok ? 200 : 404).json(ok ? { ok: true } : { error: "No such active code." });
  });
  r.get("/admin/invites", adminAuth, (_req, res) => res.json({ invites: listInvites() }));

  /** The overview itself, as an HTML fragment for the shell below (every value is escaped here). */
  r.get("/admin/view", adminAuth, async (_req, res) => {
    res.setHeader("cache-control", "no-store");
    const s = await stats();
    const row = (k: string, v: string | number) => `<tr><td class="muted">${e(k)}</td><td class="mono" style="text-align:right">${e(String(v))}</td></tr>`;
    const body = `
      <div class="card"><h1>AVOQ ID overview</h1><p class="muted">Aggregates only. Issuer ${e(config.issuer)}, chain ${s.chain.chainId}, block ${s.chain.block}.</p></div>
      <div class="card"><h2>Accounts</h2><table>
        ${row("users", s.users)}${row("with phone", s.withPhone)}${row("with wallet", s.withWallet)}${row("wallets linked", s.wallets)}
        ${row("new users 24h", s.users24h)}${row("sms codes sent 1h", s.sms1h)}${row("deleted accounts: messenger deactivations waiting", s.deactivationsPending)}
        ${row("codes today / spent / budget (cents)", `${s.sms.attemptsToday} / ${s.sms.spentCents} / ${s.sms.budgetCents || "∞"}`)}${row("code provider / countries", `${s.sms.provider} / ${s.sms.countries || "all"}`)}
        ${row("beta: signups today / cap", `${s.beta.signupsToday} / ${s.beta.capPerDay || "∞"}`)}${row("beta: accounts / wave max", `${s.beta.accounts} / ${s.beta.maxAccounts || "∞"}`)}${row("beta: invite codes with uses left", s.beta.invitesLeft)}
      </table></div>
      <div class="card"><h2>Invite codes</h2>
        <form id="inv" class="row" style="flex-wrap:wrap;align-items:end;gap:8px">
          <label style="flex:2 1 180px">Custom code <span class="muted">(optional, e.g. CHANNELNAME)</span><input name="code" maxlength="29" autocapitalize="characters" spellcheck="false" placeholder="empty = random codes"></label>
          <label style="flex:1 1 70px">Count<input name="count" type="number" min="1" max="500" value="1"></label>
          <label style="flex:1 1 70px">Uses<input name="uses" type="number" min="1" max="10000" value="1"></label>
          <label style="flex:2 1 160px">Note<input name="note" maxlength="80"></label>
          <button style="flex:1 1 100%">Create</button>
        </form>
        <p id="invStatus" class="muted"></p>
        <table><tr><td class="muted">Code</td><td class="muted">Used</td><td class="muted">Left</td><td class="muted">Note</td><td></td></tr>
        ${listInvites().map((i) => `<tr><td class="mono">${e(i.code)}</td><td class="mono">${i.used}</td><td class="mono">${i.disabled_at ? "off" : i.uses_left}</td><td class="muted">${e(i.note)}</td><td>${i.disabled_at || i.uses_left === 0 ? "" : `<button class="secondary dis" data-code="${e(i.code)}" style="margin:0;padding:4px 10px">Disable</button>`}</td></tr>`).join("")}
        </table></div>
      <div class="card"><h2>Numbers</h2><table>
        ${row("minted (indexed)", s.numbers.total)}${row("premium", s.numbers.premium)}${row("ordinary", s.numbers.ordinary)}
        ${row("owned by linked wallets", s.numbers.linked)}${row("active 2-minute holds", s.reservations)}
        ${row("contract", s.chain.numbersAddress)}${row("allocator", s.chain.allocator)}
        ${row("price (wei)", s.chain.price)}${row("credit size (raw AVOQ)", s.chain.creditSize)}${row("ETH paths open at", s.chain.buyOpensAt)}${row("numbers left for ETH", s.chain.paidRoom)}
      </table></div>
      <div class="card"><h2>Latest numbers</h2><table>${s.latest.map((n) => `<tr><td class="num" style="font-size:16px">${e(format(BigInt(n.number)))}</td><td class="muted">${isPremiumId(BigInt(n.number)) ? "premium" : "ordinary"}</td><td class="mono muted">${e(n.owner.slice(0, 10))}…</td><td class="muted">block ${n.updated_block}</td></tr>`).join("")}</table></div>`;
    res.type("html").send(body);
  });

  /** The shell: no data and no token in it. Exists only while ADMIN_TOKEN is set. */
  r.get("/admin", (_req, res) => {
    if (!process.env.ADMIN_TOKEN) return res.status(404).end();
    res.setHeader("cache-control", "no-store");
    const body = `
      <div class="card" id="gate"><h1>AVOQ ID overview</h1>
        <form id="tok"><label>Operator token<input name="token" type="password" autocomplete="off" spellcheck="false" required></label><button>Open</button></form>
        <p id="gateStatus" class="muted"></p></div>
      <div id="view"></div>`;
    // the token lives in this variable only: not in the address, not in storage, gone when the tab closes
    const script = `
      let TOKEN = "";
      const auth = () => ({ authorization: "Bearer " + TOKEN });
      const call = async (url, body) => { const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...auth() }, body: JSON.stringify(body) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "request failed (" + r.status + ")"); return j; };
      async function show() {
        const r = await fetch("/admin/view", { headers: auth(), cache: "no-store" });
        if (!r.ok) throw new Error(r.status === 401 ? "Wrong token." : "request failed (" + r.status + ")");
        // the fragment comes from our own authenticated endpoint, which escapes every value
        document.getElementById("view").innerHTML = await r.text();
        document.getElementById("gate").hidden = true;
        document.getElementById("inv").onsubmit = async (ev) => { ev.preventDefault(); const f = ev.target; const st = document.getElementById("invStatus");
          try { const j = await call("/admin/invites", { code: f.code.value.trim(), count: Number(f.count.value), uses: Number(f.uses.value), note: f.note.value });
            st.className = "ok"; st.textContent = "Created: " + j.codes.join(", "); setTimeout(() => show().catch(() => {}), 2500); }
          catch (err) { st.className = "err"; st.textContent = err.message; } };
        for (const b of document.querySelectorAll("button.dis")) b.onclick = async () => { if (!confirm("Disable " + b.dataset.code + "? Nobody can use it after this.")) return;
          try { await call("/admin/invites/disable", { code: b.dataset.code }); await show(); } catch (err) { alert(err.message); } };
      }
      document.getElementById("tok").onsubmit = async (ev) => { ev.preventDefault(); const st = document.getElementById("gateStatus");
        TOKEN = ev.target.token.value.trim(); ev.target.token.value = "";
        try { st.className = "muted"; st.textContent = "Loading..."; await show(); st.textContent = ""; } catch (err) { TOKEN = ""; st.className = "err"; st.textContent = err.message; } };`;
    res.type("html").send(page("Admin", body, script).replace("<main>", '<main style="max-width:760px">'));
  });

  return r;
}

async function stats() {
  const now = Math.floor(Date.now() / 1000);
  let chain: Record<string, string | number> = { chainId: config.chain.chainId, numbersAddress: config.chain.numbersAddress };
  try {
    const [p, block] = await Promise.all([contractParams(), publicClient.getBlockNumber()]);
    chain = { ...chain, block: Number(block), allocator: p.allocator, price: p.price.toString(), creditSize: p.creditSize.toString(), buyOpensAt: p.buyOpensAt === 0n ? "not recorded yet" : new Date(Number(p.buyOpensAt) * 1000).toISOString(), paidRoom: p.paidRoom.toString() };
  } catch (err) {
    chain = { ...chain, error: (err as Error).message };
  }
  const numbersAll = db.prepare("SELECT number FROM numbers").all() as { number: string }[];
  const premium = numbersAll.filter((n) => isPremiumId(BigInt(n.number))).length;
  return {
    users: count("SELECT COUNT(*) c FROM users"),
    users24h: count("SELECT COUNT(*) c FROM users WHERE created_at > ?", now - 86400),
    withPhone: count("SELECT COUNT(DISTINCT user_id) c FROM identities WHERE kind = 'phone'"),
    withWallet: count("SELECT COUNT(DISTINCT user_id) c FROM identities WHERE kind = 'wallet'"),
    wallets: count("SELECT COUNT(*) c FROM identities WHERE kind = 'wallet'"),
    sms1h: count("SELECT COUNT(*) c FROM sms_sends WHERE sent_at > ?", now - 3600),
    deactivationsPending: pendingMatrixDeactivations(),
    numbers: {
      total: numbersAll.length,
      premium,
      ordinary: numbersAll.length - premium,
      linked: count("SELECT COUNT(*) c FROM numbers n JOIN identities i ON i.kind = 'wallet' AND i.value = n.owner"),
    },
    reservations: activeHoldCount(),
    sms: { attemptsToday: attemptsToday(), spentCents: spentTodayCents(), budgetCents: smsPolicy.dailyBudgetCents, provider: config.sms.provider, countries: smsPolicy.allowedCountries.join(",") },
    beta: { signupsToday: signupsToday(), capPerDay: beta.capPerDay, accounts: totalAccounts(), maxAccounts: beta.maxAccounts, invitesLeft: count("SELECT COUNT(*) c FROM beta_invites WHERE uses_left > 0") },
    latest: db.prepare("SELECT number, owner, updated_block FROM numbers ORDER BY updated_block DESC LIMIT 20").all() as { number: string; owner: string; updated_block: number }[],
    chain,
  };
}
