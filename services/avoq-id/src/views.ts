import { escapeHtml as e } from "./oidc.js";
import { config } from "./config.js";
import { turnstileWidgetHtml } from "./smsPolicy.js";

const css = `
:root{color-scheme:dark;--bg:#070e1d;--card:#0a1224;--field:#101a2c;--line:#1d2b4d;--fg:#ffffff;--muted:#b9c7e6;--faint:#8fa0c4;--accent:#89cff0;--accent-strong:#2d5bb8;--on-accent:#070e1d;--ok:#89cff0;--err:#ff6b6b}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse 80% 50% at 50% -10%,#12254d 0%,var(--bg) 70%) fixed var(--bg);color:var(--fg);font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:520px;margin:0 auto;padding:40px 16px}
body.grid{isolation:isolate}
body.grid::before{content:"";position:fixed;inset:0;z-index:-2;pointer-events:none;background-image:linear-gradient(rgba(137,207,240,.035) 1px,transparent 1px),linear-gradient(90deg,rgba(137,207,240,.035) 1px,transparent 1px);background-size:48px 48px;background-position:center top;-webkit-mask-image:radial-gradient(ellipse 85% 75% at 50% 35%,#000 35%,transparent 100%);mask-image:radial-gradient(ellipse 85% 75% at 50% 35%,#000 35%,transparent 100%)}
body.grid::after{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;background:radial-gradient(ellipse 44% 34% at 50% 34%,rgba(137,207,240,.11),rgba(45,91,184,.06) 45%,transparent 75%)}
@media (prefers-reduced-transparency:reduce){body.grid::before,body.grid::after{display:none}}
main.auth{padding-top:clamp(40px,14vh,150px)}
@media (max-width:600px){main.auth{padding-top:28px}}
.foot{margin:14px 0 0;text-align:center;font-size:12.5px;letter-spacing:.2px;color:var(--faint);opacity:.85}
.foot a{color:var(--faint);text-decoration:none;border-bottom:1px solid rgba(143,160,196,.35)}.foot a:hover{color:var(--accent);border-bottom-color:var(--accent)}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:24px;margin-bottom:16px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:0 0 12px}p{margin:8px 0;color:var(--muted)}
label{display:block;font-size:13px;color:var(--faint);margin:12px 0 4px}
input{width:100%;padding:12px 14px;border-radius:10px;border:1px solid var(--line);background:var(--field);color:var(--fg);font-size:16px}input:focus{outline:none;border-color:var(--accent)}
button{appearance:none;border:0;border-radius:10px;padding:12px 16px;font-size:15px;font-weight:600;cursor:pointer;background:var(--accent);color:var(--on-accent);margin-top:12px;width:100%}button:hover{filter:brightness(1.06)}
button.secondary{background:transparent;border:1px solid var(--line);color:var(--fg)}
button.danger{background:var(--err);color:#ffffff}.kv td{vertical-align:top;padding:10px 0}.kv td:first-child{width:36%;padding-right:14px}ul{margin:4px 0 12px;padding-left:20px;color:var(--muted)}li{margin:4px 0}
.row{display:flex;gap:8px}.row>*{flex:1}.row>.prefix{flex:0 0 auto;align-self:center;font-size:16px;color:var(--fg)}.cardbtns{flex-wrap:wrap}.cardbtns button{flex:1 1 200px}form.look{margin-top:8px;align-items:center}form.look select{flex:1 1 auto;min-width:0}form.look button{width:auto;flex:0 0 auto}select{width:100%;padding:12px 14px;border-radius:10px;border:1px solid var(--line);background:var(--field);color:var(--fg);font-size:16px}.chk{display:flex;align-items:center;gap:6px;margin:0;flex:0 0 auto;color:var(--muted);font-size:14px}.chk input{width:auto}
.tabs{display:flex;gap:8px;margin-bottom:16px}.tabs a{flex:1;text-align:center;padding:10px;border-radius:10px;border:1px solid var(--line);color:var(--fg);text-decoration:none}.tabs a.on{background:var(--accent);border-color:var(--accent);color:var(--on-accent);font-weight:600}
.err{color:var(--err)}.ok{color:var(--ok)}.invite-gate{border:1px solid var(--accent);border-radius:12px;padding:12px 14px;margin:0 0 16px}.invite-gate p{margin:0 0 8px}.muted{color:var(--muted)}.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.num{font-family:ui-monospace,Menlo,monospace;font-size:26px;letter-spacing:1px}.num .label{color:var(--accent);font-size:20px}form.vanity{margin-top:4px}form.vanity button{width:auto;flex:0 0 auto}form.vanity input{flex:1;font-family:ui-monospace,Menlo,monospace;text-transform:uppercase}
.pill{display:inline-block;padding:2px 10px;border-radius:999px;border:1px solid var(--line);font-size:12px;color:var(--faint)}a{color:var(--accent)}
.brand{display:flex;align-items:center;gap:10px;margin-bottom:24px}.brand b{font-size:18px;letter-spacing:.5px}
.logo{width:32px;height:32px;border-radius:9px;display:block}
.beta{margin-left:auto;font-size:11px;font-weight:700;letter-spacing:1px;padding:3px 9px;border-radius:999px;border:1px solid var(--accent);color:var(--accent);text-decoration:none}
.otp{position:relative;display:flex;justify-content:center;align-items:center;gap:10px;margin:10px auto 4px;max-width:400px;height:64px;transition:height .45s cubic-bezier(.65,0,.35,1)}
.otp input.code{width:100%;height:64px;text-align:center;font:600 24px/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.4em}
.otp.js input.code{position:absolute;inset:0;height:100%;opacity:0;z-index:2;padding:0;border:0;color:transparent;caret-color:transparent;letter-spacing:2em;cursor:text}
.slot{--i:0;position:relative;flex:1 1 0;min-width:0;max-width:56px;height:64px;border-radius:14px;background:var(--field);border:1px solid var(--line);display:grid;place-items:center;font:600 26px/1 ui-monospace,SFMono-Regular,Menlo,monospace;transition:transform .55s cubic-bezier(.65,0,.35,1) calc(var(--i) * 35ms),height .4s cubic-bezier(.65,0,.35,1),border-radius .4s,opacity .3s,border-color .18s,background-color .18s,box-shadow .18s}
.slot .caret{position:absolute;left:50%;top:50%;width:2px;height:26px;margin:-13px 0 0 -1px;background:var(--accent);border-radius:2px;opacity:0}
.otp.focused .slot.active{border-color:var(--accent);box-shadow:0 0 0 3px rgba(137,207,240,.16)}
.otp.focused .slot.active .caret{opacity:1;animation:otp-blink 1.05s steps(1) infinite}
.slot.filled{border-color:#3a6aa6;background:#122441}
.slot.pop .ch{animation:otp-drop .3s cubic-bezier(.25,1,.5,1)}
.otp-sep{align-self:center;width:10px;height:2px;border-radius:2px;background:var(--line);flex:0 0 auto;transition:opacity .25s,width .3s}
.otp.checking,.otp.done{height:210px}
.otp.checking .otp-sep,.otp.done .otp-sep{opacity:0;width:0}
.otp.checking .slot,.otp.done .slot{transform:translate(var(--ox),var(--oy)) scale(.5);height:var(--w,64px);border-radius:50%;border-color:var(--accent);background:#132a4a;box-shadow:0 0 14px rgba(137,207,240,.35)}
.otp.done .slot{opacity:0;transform:translate(var(--ox),var(--oy)) scale(.12);transition:transform .35s ease-in calc(var(--i) * 30ms),opacity .25s ease calc(var(--i) * 30ms),height .4s,border-radius .4s}
.otp .knot{position:absolute;left:50%;top:50%;width:200px;height:200px;margin:-100px 0 0 -100px;opacity:0;pointer-events:none;overflow:visible;transition:opacity .3s}
.knot path{fill:none;stroke-linecap:round;stroke-linejoin:round}
.knot .track{stroke:rgba(137,207,240,.13);stroke-width:1.5}
.knot .trail{stroke:var(--accent);stroke-width:2.6;stroke-dasharray:calc(var(--L,600) * .16px) calc(var(--L,600) * 1px);stroke-dashoffset:calc(var(--L,600) * 1px);filter:drop-shadow(0 0 6px rgba(137,207,240,.95))}
.otp.checking .knot{opacity:1;transition-delay:.35s}
.otp.checking .knot .trail{animation:otp-trace 1.1s linear infinite}
.otp.done .knot{opacity:1}
.otp.done .knot .trail{stroke-dasharray:calc(var(--L,600) * 1px) 0;stroke-dashoffset:0;transition:stroke-dasharray .5s cubic-bezier(.65,0,.35,1)}
.otp.done .knot .track{stroke:rgba(137,207,240,.35)}
.otp-check{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:var(--accent);opacity:0;transform:scale(.85);pointer-events:none;z-index:3}
.otp-check svg{width:30px;height:30px;filter:drop-shadow(0 0 10px rgba(137,207,240,.5))}
.otp-check path{stroke-dasharray:30;stroke-dashoffset:30}
.otp-check span{position:absolute;top:calc(50% + 80px);font-size:13px;font-weight:600;letter-spacing:.14em;text-transform:uppercase}
.otp.done .otp-check{opacity:1;transform:none;transition:opacity .2s ease .45s,transform .35s cubic-bezier(.25,1,.5,1) .45s}
.otp.done .otp-check path{stroke-dashoffset:0;transition:stroke-dashoffset .28s cubic-bezier(.65,0,.35,1) .58s}
.otp-pulse{position:absolute;left:50%;top:50%;width:170px;height:170px;margin:-85px 0 0 -85px;border-radius:50%;border:2px solid var(--accent);opacity:0;pointer-events:none}
.otp.done .otp-pulse{animation:otp-pulse .8s ease-out .45s forwards}
.otp.err .slot{border-color:var(--err);background:#2a1420}
.otp.err .knot{opacity:1;animation:otp-flash .6s ease forwards}
.otp.err .knot .trail,.otp.err .knot .track{stroke:var(--err);stroke-dasharray:none;filter:drop-shadow(0 0 8px rgba(255,107,107,.85))}
.otp.shake{animation:otp-shake .45s ease}
.slot.clearing{animation:otp-out .22s ease forwards}
.otp-msg{min-height:22px;margin:6px 0 0;font-size:14px;text-align:center;color:var(--err);transition:opacity .2s}.otp-msg:empty{opacity:0}
@keyframes otp-blink{0%,100%{opacity:1}50%{opacity:0}}
@keyframes otp-drop{0%{transform:translateY(-12px);filter:blur(3px);opacity:0}100%{transform:none;filter:blur(0);opacity:1}}
@keyframes otp-trace{from{stroke-dashoffset:calc(var(--L,600) * 1px)}to{stroke-dashoffset:0}}
@keyframes otp-pulse{0%{opacity:.85;transform:scale(1)}100%{opacity:0;transform:scale(1.9)}}
@keyframes otp-flash{0%{opacity:1}100%{opacity:0}}
@keyframes otp-shake{0%,100%{transform:translateX(0)}15%{transform:translateX(-8px)}30%{transform:translateX(8px)}45%{transform:translateX(-5px)}60%{transform:translateX(5px)}80%{transform:translateX(-2px)}}
@keyframes otp-out{to{transform:translateY(8px) scale(.9);opacity:.2}}
@media (prefers-reduced-motion:reduce){.otp,.slot,.otp-check,.otp-check path,.knot,.knot .trail,.otp-sep{transition:none!important}.slot .ch,.slot.clearing,.otp.shake,.knot .trail,.otp.err .knot,.otp.done .otp-pulse,.otp.focused .slot.active .caret{animation:none!important}}
.steps{counter-reset:s;margin:4px 0 0;padding:0;list-style:none}.steps li{counter-increment:s;position:relative;padding-left:34px;margin:14px 0;color:var(--fg)}.steps li:before{content:counter(s);position:absolute;left:0;top:1px;width:22px;height:22px;border-radius:50%;border:1px solid var(--accent);color:var(--accent);font-size:12px;font-weight:700;display:grid;place-items:center}
a.btn{display:block;text-align:center;text-decoration:none;border-radius:10px;padding:12px 16px;font-size:15px;font-weight:600;background:var(--accent);color:var(--on-accent);margin-top:10px}a.btn:hover{filter:brightness(1.06)}
small{color:var(--muted)}.cardframe{width:100%;aspect-ratio:1;border:0;border-radius:14px;display:block;background:#040812}.cardwrap{margin:4px 0 14px}.cardbtns button{margin-top:8px}table{width:100%;border-collapse:collapse}td{padding:6px 0;border-bottom:1px solid var(--line)}
`;

/** The quiet line under the sign-in card. */
const AUTH_FOOT = `<p class="foot">End-to-end encrypted · 72h server expiry · <a href="/privacy">Privacy</a> · <a href="https://www.avoq.fi" rel="noopener">avoq.fi</a></p>`;

export function page(title: string, body: string, script = "", opts: { brand?: boolean; auth?: boolean } = {}): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(title)} · AVOQ</title><style>${css}</style>${config.devMode ? '<script src="/dev/wallet.js"></script>' : ""}</head>
<body${opts.brand === false ? "" : ' class="grid"'}><main${opts.auth ? ' class="auth"' : ""}>${opts.brand === false ? "" : '<div class="brand"><img class="logo" src="/avoq/logo.png" alt="" width="32" height="32"><b>AVOQ</b><a class="beta" href="/beta">BETA</a></div>'}${body}${opts.auth ? AUTH_FOOT : ""}</main>${script ? `<script type="module">${script}</script>` : ""}</body></html>`;
}

export const walletJs = `
export async function getWallet(){
  if(!window.ethereum) throw new Error("No wallet found. Install MetaMask or Rabby, or open this page inside your wallet's browser.");
  const [addr] = await window.ethereum.request({method:"eth_requestAccounts"});
  return addr;
}
export async function ensureChain(chainIdDec){
  const want = "0x"+Number(chainIdDec).toString(16);
  const have = await window.ethereum.request({method:"eth_chainId"});
  if(have.toLowerCase()!==want){
    try{ await window.ethereum.request({method:"wallet_switchEthereumChain",params:[{chainId:want}]}); }
    catch(e){ throw new Error("Please switch your wallet to the right network (chain id "+chainIdDec+")."); }
  }
}
export async function signIn(base, purpose){
  const addr = await getWallet();
  const r = await fetch(base+"/wallet/nonce?address="+addr,{headers:{accept:"application/json"}});
  const {message} = await r.json();
  const signature = await window.ethereum.request({method:"personal_sign",params:[message, addr]});
  const v = await fetch(base+"/wallet/verify",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({message,signature})});
  const j = await v.json();
  if(!v.ok) throw new Error(j.error||"Sign-in failed");
  return j;
}
export function show(id,msg,cls){const el=document.getElementById(id);el.textContent=msg;el.className=cls||"muted";}
`;

/**
 * The code field: ONE real input (autocomplete="one-time-code", so phone code suggestions, password managers, paste and
 * screen readers all work) under six drawn slots. Without JavaScript it is a plain field and the form posts normally.
 * With it the slots appear, the code is checked in place at the sixth digit and the "Trefoil Vault" animation runs:
 * the slots move onto the AVOQ trefoil knot, a light runs along the knot while checking, success closes the knot with
 * a check mark, a wrong code flashes the knot red, shakes, and the slots return to the row and clear.
 */
export function otpField(opts: { error?: boolean; later?: boolean } = {}): string {
  return `<label for="otp-code">Code</label><div class="otp${opts.error ? " err" : ""}" data-otp${opts.later ? " data-later" : ""}>
    <input class="code" id="otp-code" name="code" inputmode="numeric" pattern="\\d{6}" maxlength="6" autocomplete="one-time-code" spellcheck="false" required${opts.later ? "" : " autofocus"} aria-label="6-digit code"></div>
    <p class="otp-msg" role="status" aria-live="polite" hidden></p>`;
}

export const otpJs = `
const KNOT_SCALE = 24;
// The trefoil knot's plane projection, x = sin t + 2 sin 2t, y = cos t - 2 cos 2t, turned so one loop points up (the logo).
function knotPoint(t) {
  const x = Math.sin(t) + 2 * Math.sin(2 * t), y = Math.cos(t) - 2 * Math.cos(2 * t);
  const tip = Math.PI / 3, rot = -Math.PI / 2 - Math.atan2(Math.cos(tip) - 2 * Math.cos(2 * tip), Math.sin(tip) + 2 * Math.sin(2 * tip));
  return [KNOT_SCALE * (x * Math.cos(rot) - y * Math.sin(rot)), KNOT_SCALE * (x * Math.sin(rot) + y * Math.cos(rot))];
}
for (const g of document.querySelectorAll("[data-otp]")) {
  const form = g.closest("form"), input = g.querySelector("input.code"), msg = form.querySelector(".otp-msg"), btn = form.querySelector("button");
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const wait = (ms) => new Promise((r) => setTimeout(r, still ? 0 : ms));
  const LEN = 6;
  let slotsHtml = "";
  for (let i = 0; i < LEN; i++) slotsHtml += '<div class="slot" aria-hidden="true" style="--i:' + i + '"><span class="ch"></span><span class="caret"></span></div>' + (i === 2 ? '<span class="otp-sep" aria-hidden="true"></span>' : "");
  g.insertAdjacentHTML("afterbegin", slotsHtml);
  g.insertAdjacentHTML("beforeend", '<svg class="knot" viewBox="-100 -100 200 200" aria-hidden="true"><path class="track"/><path class="trail"/></svg>'
    + '<div class="otp-check" aria-hidden="true"><svg viewBox="0 0 44 44" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13 22.5l6 6 12-13"/></svg><span>Verified</span></div>'
    + '<span class="otp-pulse" aria-hidden="true"></span>');
  const slots = [...g.querySelectorAll(".slot")];
  let d = "";
  for (let k = 0; k <= 360; k++) { const [x, y] = knotPoint(Math.PI / 3 + (k / 360) * 2 * Math.PI); d += (k ? "L" : "M") + x.toFixed(2) + " " + y.toFixed(2); }
  g.querySelectorAll(".knot path").forEach((p) => p.setAttribute("d", d + "Z"));
  g.style.setProperty("--L", g.querySelector(".knot .trail").getTotalLength().toFixed(1));
  g.classList.add("js"); msg.hidden = false; if (btn) btn.hidden = true;
  input.removeAttribute("pattern"); // the slots show progress; a half-typed code must not trigger the browser's own bubble

  let busy = false, last = "";
  const note = (t) => { msg.textContent = t; };
  const clearErr = () => { g.classList.remove("err"); note(""); document.querySelector('p.err[role="alert"]')?.remove(); };
  const render = () => {
    const v = input.value;
    slots.forEach((s, i) => {
      const ch = v[i] ?? "", el = s.querySelector(".ch");
      if (el.textContent !== ch) { el.textContent = ch; s.classList.remove("pop"); if (ch && i >= last.length) { void s.offsetWidth; s.classList.add("pop"); } }
      s.classList.toggle("filled", !!ch);
      s.classList.toggle("active", i === Math.min(v.length, LEN - 1));
    });
    last = v;
  };
  // Where each slot goes: digit 1 on the top loop tip, then inner point, tip, inner point... every 60 degrees,
  // in the order the light runs. Offsets are relative, so they hold while the field grows to make room.
  const geom = () => {
    const o = g.getBoundingClientRect();
    slots.forEach((s, i) => {
      const r = s.getBoundingClientRect(), [px, py] = knotPoint(Math.PI / 3 + (i * Math.PI) / 3);
      s.style.setProperty("--w", r.width + "px");
      s.style.setProperty("--ox", o.width / 2 + px - (r.left - o.left + r.width / 2) + "px");
      s.style.setProperty("--oy", o.height / 2 + py - (r.top - o.top + r.height / 2) + "px");
    });
  };
  async function verify() {
    busy = true; input.readOnly = true; geom(); g.classList.add("checking"); note("");
    const started = Date.now();
    let j;
    try {
      const r = await fetch(form.action, { method: "POST", headers: { accept: "application/json" }, body: new URLSearchParams(new FormData(form)), credentials: "same-origin" });
      j = await r.json();
    } catch { form.submit(); return; } // no JSON answer: the plain form post still works
    await wait(Math.max(0, 900 - (Date.now() - started))); // let the slots reach the knot and the light run once
    g.classList.remove("checking");
    if (j.redirect) { g.classList.add("done"); input.blur(); await wait(1150); location.assign(j.redirect); return; }
    g.classList.add("err", "shake"); note(j.error || "Something went wrong. Try again.");
    await wait(700);
    g.classList.remove("shake");
    if (j.restart) { input.disabled = true; return; }
    for (let k = LEN - 1; k >= 0; k--) { slots[k].classList.add("clearing"); await wait(40); }
    await wait(140);
    input.value = ""; last = ""; slots.forEach((s) => { s.querySelector(".ch").textContent = ""; s.classList.remove("filled", "pop", "clearing"); });
    g.classList.remove("err"); input.readOnly = false; busy = false; input.focus(); render();
  }
  input.addEventListener("input", () => {
    if (busy) return;
    input.value = input.value.replace(/\\D/g, "").slice(0, LEN);
    clearErr(); render();
    if (input.value.length === LEN) verify();
  });
  // the caret always sits after the last digit: editing in the middle of a code is rare and confusing
  const toEnd = () => { const n = input.value.length; input.setSelectionRange(n, n); };
  input.addEventListener("focus", () => { g.classList.add("focused"); requestAnimationFrame(toEnd); });
  input.addEventListener("click", toEnd);
  input.addEventListener("keydown", (ev) => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(ev.key)) ev.preventDefault(); });
  input.addEventListener("blur", () => g.classList.remove("focused"));
  render();
  // a code that is still to be fetched: on a phone the keyboard would cover the button that fetches it
  if (!("later" in g.dataset) || !matchMedia("(pointer: coarse)").matches) input.focus();
}
`;

/** Printed in front of the invite field; a pasted full code keeps only what follows it. */
const INVITE_PREFIX = /^\s*AVOQ\s*-\s*/i;
const inviteJs = `
const inv = document.querySelector(".prefix + input");
inv?.addEventListener("input", () => { if (${INVITE_PREFIX}.test(inv.value)) inv.value = inv.value.replace(${INVITE_PREFIX}, ""); });
`;

/** The same start link for the Telegram app itself (tg://), or "" when the link is not a t.me one. */
function telegramAppLink(link: string): string {
  const m = /^https:\/\/t\.me\/(\w+)\?start=([\w-]+)$/.exec(link);
  return m ? `tg://resolve?domain=${m[1]}&start=${m[2]}` : "";
}

/**
 * On a phone the button opens the Telegram app directly. A t.me page would load over this one in browsers that keep
 * sign-in in a single tab, and the code field would be gone when the person comes back.
 */
const telegramJs = `
const tgLink = document.querySelector("a[data-app]");
if (tgLink?.dataset.app && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
  tgLink.href = tgLink.dataset.app;
  tgLink.removeAttribute("target");
  document.querySelector("[data-tg-web]").hidden = false;
}
`;

export type LoginTab = "telegram" | "phone" | "wallet";

export function loginPage(opts: {
  base: string; tab: LoginTab; error?: string; phone?: string; codeSent?: boolean; devCode?: string; chainId: number; invite?: string; showInvite?: boolean;
  /** no open seat: the invite field leads the start form (new accounts need a code, existing ones leave it empty) */
  inviteRequired?: boolean;
  /** which methods this server offers: phone needs a working code provider, telegram needs the login bot */
  methods?: { phone: boolean; telegram: boolean; wallet?: boolean };
  /** telegram step 2: the start link the bot answers */
  tg?: { token: string; link: string };
}): string {
  const { base } = opts;
  const methods = opts.methods ?? { phone: true, telegram: false };
  const tab: LoginTab = opts.tab === "telegram" && !methods.telegram ? (methods.phone ? "phone" : "wallet") : opts.tab === "phone" && !methods.phone ? (methods.telegram ? "telegram" : "wallet") : opts.tab;
  const tabLinks: [LoginTab, string][] = [];
  if (methods.telegram) tabLinks.push(["telegram", "Telegram"]);
  if (methods.phone) tabLinks.push(["phone", "Phone number"]);
  if (methods.wallet !== false) tabLinks.push(["wallet", "AVOQ number + wallet"]);
  // one way to sign in: no tab bar (a lone "Telegram" tab above "Continue with Telegram" reads like two buttons)
  const tabs = tabLinks.length < 2 ? "" : `<div class="tabs">${tabLinks.map(([t, label]) => `<a class="${tab === t ? "on" : ""}" href="${base}?tab=${t}">${label}</a>`).join("")}</div>`;
  const err = opts.error ? `<p class="err" role="alert">${e(opts.error)}</p>` : "";
  const inviteInput = `<div class="row"><span class="mono prefix">AVOQ-</span><input name="invite" value="${e((opts.invite ?? "").replace(INVITE_PREFIX, ""))}" autocapitalize="characters" autocomplete="off" spellcheck="false" aria-label="Invite code, the part after AVOQ-"></div>`;
  // wave closed: the field comes first, before the Telegram (or phone) step; otherwise it stays an optional extra below
  const inviteTop = opts.showInvite && opts.inviteRequired
    ? `<div class="invite-gate"><p><b>Wave 1 is invite-only.</b> Enter your invite code (leave empty if you already have an account).</p><label>Invite code</label>${inviteInput}</div>`
    : "";
  const invite = opts.showInvite && !opts.inviteRequired
    ? `<label>Invite code <span class="muted">(optional, skips the waiting list)</span></label>${inviteInput}`
    : "";
  let body: string;
  let script = "";
  if (tab === "telegram") {
    if (opts.tg) {
      body = `<ol class="steps"><li>Open the AVOQ sign-in bot in Telegram and tap <b>Start</b>.<a class="btn" href="${e(opts.tg.link)}" data-app="${e(telegramAppLink(opts.tg.link))}" target="_blank" rel="noopener noreferrer">Open Telegram</a><small data-tg-web hidden>Telegram did not open? <a href="${e(opts.tg.link)}" target="_blank" rel="noopener noreferrer">Use the web link</a></small></li>
          <li>Type the 6-digit code the bot sends you.${opts.devCode ? `<p class="ok">Dev mode (no bot): the code is <b class="mono">${e(opts.devCode)}</b></p>` : ""}
          <form method="post" action="${base}/telegram/verify"><input type="hidden" name="token" value="${e(opts.tg.token)}"><input type="hidden" name="invite" value="${e(opts.invite ?? "")}">
          ${otpField({ error: !!opts.error, later: !opts.error })}<button>Continue</button></form></li></ol>
        <a class="muted" href="${base}?tab=telegram" style="display:block;margin-top:4px;text-align:center">Start again</a>`;
      script = telegramJs + otpJs;
    } else {
      body = `<form method="post" action="${base}/telegram/start">${inviteTop}<p>Sign in with Telegram: our bot sends you a one-time code. No phone number is shared with AVOQ.</p>
         ${turnstileWidgetHtml()}${invite}
         <button>Continue with Telegram</button><p><small>AVOQ keeps only a salted hash of your Telegram account id: no number, name or username.</small></p></form>`;
    }
  } else if (tab === "phone") {
    body = opts.codeSent
      ? `<form method="post" action="${base}/sms/verify"><input type="hidden" name="phone" value="${e(opts.phone ?? "")}"><input type="hidden" name="invite" value="${e(opts.invite ?? "")}">
         <p>We sent a 6-digit code to <b class="mono">${e(opts.phone ?? "")}</b>.</p>${opts.devCode ? `<p class="ok">Dev mode: the code is <b class="mono">${e(opts.devCode)}</b></p>` : ""}
         ${otpField({ error: !!opts.error })}
         <button>Continue</button><a class="muted" href="${base}?tab=phone" style="display:block;margin-top:12px;text-align:center">Use another number</a></form>`
      : `<form method="post" action="${base}/sms/start">${inviteTop}<label>Your phone number</label><input name="phone" type="tel" placeholder="+44 7700 900123" value="${e(opts.phone ?? "")}" required autofocus>
         ${turnstileWidgetHtml()}
         ${invite}
         <button>Send code</button><p><small>Used only to send the code. We store a salted hash, never the number itself.${config.sms.provider === "telegram-gateway" ? " The code arrives as a Telegram message to this number." : ""}</small></p></form>`;
    if (opts.codeSent) script = otpJs;
  } else {
    body = `<p>Sign in with the wallet that holds your AVOQ <span class="mono">+696</span> number. No gas, just a signature.</p>
      <button id="connect">Connect wallet and sign</button><p id="status" class="muted"></p>
      <p><small>No number yet? Sign in with ${methods.telegram ? "Telegram" : "your phone"}, then get your number in the portal.</small></p>`;
    script = `${walletJs}
      document.getElementById("connect").onclick = async () => {
        try { show("status","Waiting for your wallet…"); await ensureChain(${opts.chainId}); const j = await signIn(${JSON.stringify(base)}, "login"); show("status","Signed in, redirecting…","ok"); location.href = j.redirect; }
        catch (err) { show("status", err.message || String(err), "err"); }
      };`;
  }
  if (opts.showInvite) script += inviteJs;
  return page("Sign in", `<div class="card"><h1>Sign in to AVOQ</h1>${tabs}${err}${body}</div>`, script, { auth: true });
}

/** Shown once to accounts without a +696 number: pick the @username other people will see. */
export function usernamePage(opts: { action: string; error?: string; value?: string; current?: string }): string {
  const body = `<div class="card"><h1>${opts.current ? "Change your username" : "Choose your username"}</h1>
    <p>Accounts without a <span class="mono">+696</span> number are shown as <span class="mono">@username</span>. 3 to 20 characters: letters, digits, underscore. Names of the project or its staff are not allowed.</p>
    ${opts.error ? `<p class="err">${e(opts.error)}</p>` : ""}
    <form method="post" action="${opts.action}"><label>Username</label><div class="row"><span class="mono" style="flex:0 0 auto;align-self:center;font-size:20px">@</span><input name="username" value="${e(opts.value ?? opts.current ?? "")}" minlength="3" maxlength="20" pattern="[a-zA-Z0-9_]{3,20}" autocapitalize="none" autocomplete="username" spellcheck="false" required autofocus></div>
    <button>Continue</button></form></div>`;
  return page("Username", body, "", { auth: true });
}
