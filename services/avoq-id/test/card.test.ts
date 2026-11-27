import "./setup.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardHtml, cardHeaders, patternName } from "../src/card.js";
import { mintedIn } from "../src/chain.js";
import { config } from "../src/config.js";

const TPL = "<title>t</title><body>card</body></html>";

test("card: values written in front of the template, Genesis and word included", () => {
  const h = cardHtml({ id: 69672867441n, genesis: true, word: "SATOSHI1", serial: 2n }, TPL);
  assert.ok(h.startsWith('<!doctype html><html lang="en"><head><meta charset="utf-8"><script>var T={"n":"7286 7441","c":"ORDINARY","p":"","g":1,"w":"SATOSHI1","s":"00002"}</script>'));
  assert.ok(h.endsWith(TPL));
});

test("card: premium numbers carry the contract's pattern name", () => {
  const h = cardHtml({ id: 69612344321n, genesis: false, word: null, serial: 99999n }, TPL);
  assert.ok(h.includes('"c":"PREMIUM","p":"PALINDROME","g":0,"w":"","s":"99999"'));
});

test("card: nothing outside A-Z and 0-9 reaches the script, even from a bad label", () => {
  const h = cardHtml({ id: 69612345670n, genesis: false, word: '</SCRIPT><IMG SRC=X>"', serial: 1n }, TPL);
  assert.ok(!h.slice(0, h.indexOf("</script>")).includes("<IMG"));
  assert.ok(h.includes('"w":"SCRIPTIM"'), "letters only, 8 at most");
});

test("pattern names match the contract's order and rules", () => {
  const cases: Array<[bigint, string]> = [
    [69677777777n, "SAME DIGITS"], [69612345678n, "SEQUENCE"], [69687654321n, "SEQUENCE"], [69612344321n, "PALINDROME"],
    [69600000042n, "LOW NUMBER"], [69657307777n, "QUAD ENDING"], [69612121212n, "TWO DIGITS"], [69612122121n, "PALINDROME"],
    [69612663377n, "TRIPLE PAIRS"], [69611223344n, "FOUR PAIRS"], [69628672867n, "REPEATED HALF"], [69620262026n, "REPEATED HALF"], [69612345670n, ""], [69657301928n, ""],
  ];
  for (const [id, name] of cases) assert.equal(patternName(id), name, id.toString());
});

test("card headers: only our own pages may frame it, nothing loads from elsewhere", () => {
  assert.equal(cardHeaders["x-frame-options"], "SAMEORIGIN");
  assert.match(cardHeaders["content-security-policy"], /default-src 'none'/);
  assert.match(cardHeaders["content-security-policy"], /frame-ancestors 'self'/);
});

test("mintedIn: only mints (from zero) by the numbers contract", () => {
  const T = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const z = "0x" + "0".repeat(64), who = "0x" + "0".repeat(24) + "11".repeat(20), id = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");
  const ours = config.chain.numbersAddress;
  const logs = [
    { address: ours, topics: [T, z, who, id(69672867441n)] },
    { address: ours, topics: [T, who, who, id(69600000001n)] }, // a transfer, not a mint
    { address: "0x" + "22".repeat(20), topics: [T, z, who, id(69600000002n)] }, // someone else's contract
  ];
  assert.deepEqual(mintedIn(logs), [69672867441n]);
});

test("card page: picked material preset, link preview tags and the two calls to action", async () => {
  const { presetFor } = await import("../src/looks.js");
  const material = presetFor("DAMASCUS STEEL");
  assert.ok(material && material.mat === 8 && material.au === "150,165,190");
  assert.equal(presetFor("NO SUCH MATERIAL"), null);
  const tpl = "<style></style><title>Avoq number card</title></head><body><div id=k></div></body></html>";
  const h = cardHtml({ id: 69672867441n, genesis: true, word: "SATOSHI1", serial: 2n, material }, tpl, { base: "https://id.example", ogVersion: "0123456789abcdef", presaleUrl: "https://presale.example" });
  assert.ok(h.includes('"m":{"mat":8,'), "preset written into T");
  assert.ok(h.includes('<meta property="og:image" content="https://id.example/card/69672867441/og.png?v=0123456789abcdef">'));
  assert.ok(h.includes('<meta name="twitter:card" content="summary_large_image">'));
  assert.ok(h.includes("<title>+696 7286 7441 · SATOSHI1 · Genesis · AVOQ</title>") && !h.includes("Avoq number card"));
  assert.ok(h.includes('href="https://presale.example" rel="noopener">Get yours free in Presale</a>'));
  assert.ok(h.includes('href="https://id.example/portal">Check / Buy a +696 number</a>'));
  // the portal iframe gets the bare card
  const bare = cardHtml({ id: 69672867441n, genesis: false, word: null, serial: 2n }, tpl);
  assert.ok(!bare.includes("og:image") && !bare.includes("class=\"cta\""));
});

test("look rules mirror AvoqNumberLooks: level per number, Genesis materials only for Genesis numbers", async () => {
  const { allowed } = await import("../src/looks.js");
  const m = (level: number) => ({ id: 1, name: "X", level });
  assert.equal(allowed({ id: 0, name: "DEFAULT", level: 1 }, 1, false), true);
  assert.equal(allowed(m(2), 1, false), false);
  assert.equal(allowed(m(2), 2, false), true);
  assert.equal(allowed(m(3), 2, true), false, "premium material, chosen number");
  assert.equal(allowed(m(4), 3, false), false, "Genesis material needs a Genesis number");
  assert.equal(allowed(m(4), 1, true), true);
});
