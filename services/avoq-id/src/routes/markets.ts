import { Router } from "express";
import { page } from "../views.js";

/**
 * Live prices screen (CoinMarketCap-style) served as a page and as a Matrix widget.
 * Source: CoinGecko public API, fetched by the server only (clients never call third parties), cached. The page loads
 * nothing from the provider: no coin logos, only a local letter badge. Provider text is treated as untrusted: it is
 * bounded here and written to the page with textContent only.
 * Attribution is shown on the page as the provider's terms require.
 */
interface Coin {
  id: string;
  symbol: string;
  name: string;
  current_price: number;
  market_cap: number;
  market_cap_rank: number;
  total_volume: number;
  price_change_percentage_1h_in_currency: number | null;
  price_change_percentage_24h_in_currency: number | null;
  price_change_percentage_7d_in_currency: number | null;
  sparkline_in_7d?: { price: number[] };
}

const CACHE_TTL_MS = 60_000;
const SOURCE =
  "https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=100&page=1&sparkline=true&price_change_percentage=1h%2C24h%2C7d";

let cache: { at: number; coins: Coin[] } | null = null;
let inflight: Promise<Coin[]> | null = null;

export async function fetchCoins(): Promise<Coin[]> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.coins;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const r = await fetch(SOURCE, { headers: { accept: "application/json", "user-agent": "avoq-markets/0.1" }, signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw new Error(`upstream ${r.status}`);
      const raw = (await r.json()) as unknown;
      if (!Array.isArray(raw)) throw new Error("upstream format");
      const coins = raw as Partial<Coin>[];
      // keep only what the screen needs, as plain bounded values; trim sparklines to 42 points to keep payloads small
      const slim: Coin[] = coins.slice(0, 100).map((c) => ({
        id: text(c.id, 64),
        symbol: text(c.symbol, 16),
        name: text(c.name, 64),
        current_price: num(c.current_price) ?? 0,
        market_cap: num(c.market_cap) ?? 0,
        market_cap_rank: num(c.market_cap_rank) ?? 0,
        total_volume: num(c.total_volume) ?? 0,
        price_change_percentage_1h_in_currency: num(c.price_change_percentage_1h_in_currency),
        price_change_percentage_24h_in_currency: num(c.price_change_percentage_24h_in_currency),
        price_change_percentage_7d_in_currency: num(c.price_change_percentage_7d_in_currency),
        sparkline_in_7d: { price: thin((Array.isArray(c.sparkline_in_7d?.price) ? c.sparkline_in_7d.price : []).filter((v) => typeof v === "number" && Number.isFinite(v)), 42) },
      }));
      cache = { at: Date.now(), coins: slim };
      return slim;
    } catch (err) {
      if (cache) return cache.coins; // serve stale on upstream trouble
      throw err;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** Provider text as a plain, bounded string (control characters removed). */
function text(v: unknown, max: number): string {
  return (typeof v === "string" ? v : "").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max);
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function thin(points: number[], n: number): number[] {
  if (points.length <= n) return points;
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(points[Math.floor((i * (points.length - 1)) / (n - 1))]);
  return out;
}

export function marketsRoutes(): Router {
  const r = Router();

  r.get("/api/markets", async (_req, res) => {
    try {
      const coins = await fetchCoins();
      res.setHeader("cache-control", "public, max-age=30");
      res.json({ asOf: cache?.at ?? Date.now(), vs: "usd", coins });
    } catch (err) {
      res.status(503).json({ error: "market data temporarily unavailable", detail: (err as Error).message });
    }
  });

  r.get("/markets", (req, res) => {
    const embedded = typeof req.query.widgetId === "string";
    // Embedded by the app as a widget: CSP frame-ancestors is the control (tighten to the app origin in production).
    res.setHeader("content-security-policy", "frame-ancestors *; default-src 'self'; img-src 'self' data:; style-src 'unsafe-inline' 'self'; script-src 'unsafe-inline' 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'");
    const body = `
      <div class="card" style="max-width:none">
        <div class="row" style="align-items:center;justify-content:space-between">
          <h1 style="margin:0">Markets</h1>
          <input id="q" placeholder="Search coin" style="max-width:220px">
        </div>
        <p id="asof" class="muted" style="font-size:12px"></p>
        <div style="overflow-x:auto"><table id="t" style="min-width:680px">
          <thead><tr class="muted" style="font-size:12px;text-align:right"><th style="text-align:left">#</th><th style="text-align:left">Coin</th><th>Price</th><th>1h</th><th>24h</th><th>7d</th><th>Market cap</th><th>Volume 24h</th><th>7d</th></tr></thead>
          <tbody></tbody></table></div>
        <p class="muted" style="font-size:11px">Data by CoinGecko. Prices in USD, refreshed every minute. Not financial advice.</p>
      </div>`;
    const script = `
      const fmtP = (v) => v >= 1 ? v.toLocaleString("en-US",{maximumFractionDigits:2}) : v.toLocaleString("en-US",{maximumSignificantDigits:4});
      const fmtB = (v) => v >= 1e12 ? (v/1e12).toFixed(2)+"T" : v >= 1e9 ? (v/1e9).toFixed(2)+"B" : v >= 1e6 ? (v/1e6).toFixed(1)+"M" : v.toLocaleString("en-US");
      // every cell is built with DOM calls and textContent: provider text never becomes markup
      const el = (tag, cls, text, style) => { const n=document.createElement(tag); if(cls) n.className=cls; if(text!=null) n.textContent=String(text); if(style) n.style.cssText=style; return n; };
      const pct = (v) => v == null ? el("td","muted","–") : el("td","",(v>=0?"+":"")+v.toFixed(2)+"%","color:"+(v>=0?"var(--ok)":"var(--err)"));
      const SVG = "http://www.w3.org/2000/svg";
      const spark = (p) => { const td=el("td"); if(!p||p.length<2) return td; const min=Math.min(...p),max=Math.max(...p),w=90,h=28; const pts=p.map((v,i)=>(i/(p.length-1)*w).toFixed(1)+","+(h-((v-min)/((max-min)||1))*h).toFixed(1)).join(" "); const svg=document.createElementNS(SVG,"svg"); svg.setAttribute("width",w); svg.setAttribute("height",h); const line=document.createElementNS(SVG,"polyline"); line.setAttribute("fill","none"); line.setAttribute("stroke",p[p.length-1]>=p[0]?"#89cff0":"#ff6b6b"); line.setAttribute("stroke-width","1.5"); line.setAttribute("points",pts); svg.appendChild(line); td.appendChild(svg); return td; };
      // local badge instead of a logo: the first letter of the symbol on a colour derived from it (nothing is loaded from anywhere)
      const badge = (sym) => { let hsh=0; for(const ch of sym) hsh=(hsh*31+ch.charCodeAt(0))%360; return el("span","",(sym[0]||"?").toUpperCase(),"display:inline-block;width:20px;height:20px;line-height:20px;text-align:center;border-radius:50%;margin-right:8px;font-size:11px;font-weight:700;color:#fff;vertical-align:middle;background:hsl("+hsh+",45%,38%)"); };
      let all=[];
      function render(){ const q=document.getElementById("q").value.trim().toLowerCase(); const body=document.querySelector("#t tbody"); const rows=document.createDocumentFragment();
        for(const c of all){ if(q&&!c.name.toLowerCase().includes(q)&&!c.symbol.toLowerCase().includes(q)) continue;
          const tr=el("tr","",null,"text-align:right"); tr.appendChild(el("td","muted",c.market_cap_rank,"text-align:left"));
          const coin=el("td","",null,"text-align:left"); coin.appendChild(badge(c.symbol)); coin.appendChild(document.createTextNode(c.name+" ")); coin.appendChild(el("span","muted",c.symbol.toUpperCase())); tr.appendChild(coin);
          tr.appendChild(el("td","mono","$"+fmtP(c.current_price))); tr.appendChild(pct(c.price_change_percentage_1h_in_currency)); tr.appendChild(pct(c.price_change_percentage_24h_in_currency)); tr.appendChild(pct(c.price_change_percentage_7d_in_currency));
          tr.appendChild(el("td","mono","$"+fmtB(c.market_cap))); tr.appendChild(el("td","mono","$"+fmtB(c.total_volume))); tr.appendChild(spark(c.sparkline_in_7d&&c.sparkline_in_7d.price)); rows.appendChild(tr); }
        body.replaceChildren(rows); }
      async function load(){ try{ const r=await fetch("/api/markets"); const j=await r.json(); if(!r.ok) throw new Error(j.error); all=j.coins; document.getElementById("asof").textContent="As of "+new Date(j.asOf).toLocaleTimeString(); render(); }catch(err){ document.getElementById("asof").textContent=err.message; } }
      document.getElementById("q").addEventListener("input", render); load(); setInterval(load, 60000);`;
    res.type("html").send(page("Markets", body, script, { brand: !embedded }).replace("<main>", embedded ? '<main style="max-width:none;padding:8px 10px">' : '<main style="max-width:980px">'));
  });

  return r;
}

