import "./setup.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSummary, VOQ_LINE } from "../src/marketsBot.js";

const coins = [
  { name: "Bitcoin", symbol: "btc", current_price: 97123.45, price_change_percentage_24h_in_currency: 1.234, market_cap_rank: 1 },
  { name: "Ethereum", symbol: "eth", current_price: 3456.7, price_change_percentage_24h_in_currency: -0.5, market_cap_rank: 2 },
];
const asOf = new Date("2030-01-01T14:00:00Z");

test("every markets post starts with the $VOQ line, above BTC and ETH", () => {
  const { body, formatted_body } = buildSummary(coins, asOf, "https://id.example/markets");
  const lines = body.split("\n");
  assert.equal(lines[0], "◆ $VOQ (AVOQ) - Presale opens soon · https://presale.avoq.fi/early");
  assert.equal(lines[0], VOQ_LINE);
  assert.equal(lines[1], "Markets 14:00 UTC");
  assert.equal(lines[2], "1. Bitcoin (BTC) $97,123.45 +1.23%");
  assert.equal(lines[3], "2. Ethereum (ETH) $3,456.7 -0.50%");
  assert.ok(formatted_body.startsWith('◆ <b>$VOQ</b> (AVOQ) - Presale opens soon · <a href="https://presale.avoq.fi/early">https://presale.avoq.fi/early</a><br><b>Markets</b>'));
  assert.ok(formatted_body.indexOf("$VOQ") < formatted_body.indexOf("Bitcoin"));
});

test("the $VOQ line uses a plain hyphen, never an em or en dash", () => {
  assert.ok(!/[\u2013\u2014]/.test(VOQ_LINE));
  const { formatted_body } = buildSummary(coins, asOf, "https://id.example/markets");
  const first = formatted_body.split("<br>")[0];
  assert.ok(!/[\u2013\u2014]/.test(first));
  assert.match(first, / - Presale opens soon /);
});
