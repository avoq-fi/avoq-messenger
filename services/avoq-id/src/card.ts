import { readFileSync } from "node:fs";
import { format, MIN_ID } from "./numbers.js";

/** Public card for one minted number: the portal shows it, the owner downloads it as a PNG or shares its link. */
export interface CardData {
  id: bigint;
  genesis: boolean; // shown on the card: the Genesis record AND the owner did not hide it
  word: string | null;
  serial: bigint;
  material?: Record<string, number | number[] | string> | null; // look preset of the picked material (looks.presetFor)
}

/** Extras for the public page (not for the portal iframe, which uses the same document). */
export interface CardPage {
  base: string; // issuer, e.g. https://696.avoq.fi
  ogVersion: string; // changes when the picture changes, so X fetches the new one
  presaleUrl: string;
  ownership?: { text: string; url: string | null }; // public on-chain record: "Same owner since …" + Etherscan
}

let template: string | undefined;
function cardTemplate(): string {
  // generated file: the card renderer
  template ??= readFileSync(new URL("../public/avoq/card/template.html", import.meta.url), "utf8");
  return template;
}

/** The card page. Only digits, A-Z, spaces and fixed labels go into T; the JSON is also escaped against "</script>". */
export function cardHtml(d: CardData, tpl = cardTemplate(), pg?: CardPage): string {
  const pattern = patternName(d.id);
  const values = {
    n: format(d.id).slice(5), // "1234 5678"
    c: pattern ? "PREMIUM" : "ORDINARY",
    p: pattern,
    g: d.genesis ? 1 : 0,
    w: (d.word ?? "").replace(/[^A-Z0-9]/g, "").slice(0, 8),
    s: d.serial.toString().padStart(5, "0"),
    m: d.material ?? undefined,
  };
  const json = JSON.stringify(values).replace(/</g, "\\u003c");
  const head = pg ? ogHead(d, values.w, pg) : "";
  const body = pg ? tpl.replace("<title>Avoq number card</title>", "").replace("</body>", `${ctaHtml(pg)}</body>`) : tpl;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${head}<script>var T=${json}</script>${body}`;
}

const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** Link preview (X, Telegram, messengers): a 1200 x 630 still of this very card. */
function ogHead(d: CardData, word: string, pg: CardPage): string {
  const n = d.id.toString();
  const title = `${format(d.id)}${word ? ` \u00b7 ${word}` : ""}${d.genesis ? " \u00b7 Genesis" : ""}`;
  const desc = "An AVOQ +696 number: a private messenger identity you own as an NFT.";
  const url = `${pg.base}/card/${n}`;
  const img = `${pg.base}/card/${n}/og.png?v=${pg.ogVersion}`;
  return [
    `<title>${attr(title)} \u00b7 AVOQ</title>`,
    `<meta property="og:type" content="website"><meta property="og:site_name" content="AVOQ">`,
    `<meta property="og:title" content="${attr(title)}"><meta property="og:description" content="${attr(desc)}">`,
    `<meta property="og:url" content="${attr(url)}"><meta property="og:image" content="${attr(img)}">`,
    `<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${attr(title)}">`,
    `<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${attr(title)}">`,
    `<meta name="twitter:description" content="${attr(desc)}"><meta name="twitter:image" content="${attr(img)}">`,
  ].join("");
}

/** Two calls to action under the card, only when the card is opened as its own page (not in the portal, not ?still). */
function ctaHtml(pg: CardPage): string {
  return `<style>
body.page{overflow:auto}body.page #k{--cs:min(100vw,calc(100vh - 150px),760px);width:var(--cs);height:var(--cs);font-size:calc(var(--cs)/100);top:calc(var(--cs)/2 + 12px)}
.cta{display:none}body.page .cta{display:flex;position:absolute;left:50%;transform:translateX(-50%);top:calc(min(100vw,calc(100vh - 150px),760px) + 28px);width:min(100vw - 32px,760px);gap:10px;flex-wrap:wrap;font-family:P,"Helvetica Neue",Arial,sans-serif}
.cta a{flex:1 1 220px;text-align:center;padding:14px 16px;border-radius:12px;font-weight:600;font-size:15px;letter-spacing:.02em;text-decoration:none}
.cta .p{background:#89cff0;color:#070e1d}.cta .s{border:1px solid #1d2b4d;color:#ffffff;background:#0a1224}
.own{flex:1 1 100%;text-align:center;font-size:13px;color:#b9c7e6;margin:0 0 2px}.own a{color:#89cff0}
</style><nav class="cta">${pg.ownership ? `<p class="own">${attr(pg.ownership.text)}${pg.ownership.url ? ` \u00b7 <a href="${attr(pg.ownership.url)}" rel="noopener noreferrer" target="_blank">View on Etherscan</a>` : ""}</p>` : ""}<a class="p" href="${attr(pg.presaleUrl)}" rel="noopener">Get yours free in Presale</a><a class="s" href="${attr(pg.base)}/portal">Check / Buy a +696 number</a></nav>
<script>if(window.top===window.self&&!/[?&](still|og)\\b/.test(location.search))document.body.classList.add("page")</script>`;
}

/** Same rules and order as the contract's NumberClass.pattern; "" means an ordinary number. */
export function patternName(id: bigint): string {
  const national = Number(id - MIN_ID);
  const d = String(national).padStart(8, "0").split("").map(Number);
  const distinct = new Set(d).size;
  if (distinct === 1) return "SAME DIGITS";
  let asc = true;
  let desc = true;
  for (let i = 1; i < 8; i++) {
    if (d[i] !== d[i - 1] + 1) asc = false;
    if (d[i] + 1 !== d[i - 1]) desc = false;
  }
  if (asc || desc) return "SEQUENCE";
  if (d[0] === d[7] && d[1] === d[6] && d[2] === d[5] && d[3] === d[4]) return "PALINDROME";
  if (national < 10_000) return "LOW NUMBER";
  if (d[4] === d[5] && d[5] === d[6] && d[6] === d[7]) return "QUAD ENDING";
  if (distinct === 2) return "TWO DIGITS";
  if (d[0] === d[1] && d[2] === d[3] && d[4] === d[5] && d[6] === d[7]) return "FOUR PAIRS";
  if (d[2] === d[3] && d[4] === d[5] && d[6] === d[7]) return "TRIPLE PAIRS";
  if (d[0] === d[4] && d[1] === d[5] && d[2] === d[6] && d[3] === d[7]) return "REPEATED HALF";
  return "";
}

/** Security headers for the card page: only our own pages may frame it, nothing loads from elsewhere. */
export const cardHeaders: Record<string, string> = {
  "x-frame-options": "SAMEORIGIN",
  "content-security-policy":
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; media-src blob:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
  "cache-control": "public, max-age=60",
};
