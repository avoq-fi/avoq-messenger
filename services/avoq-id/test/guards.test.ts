import "./setup.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sameOriginOnly } from "../src/guards.js";
import { config } from "../src/config.js";

/** Runs the guard on a POST with the given headers; true when it lets the request through. */
function passes(headers: Record<string, string>, method = "POST"): boolean {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  let through = false, status = 0;
  const req = { method, get: (h: string) => lower[h.toLowerCase()] } as never;
  const res = { status: (s: number) => { status = s; return res; }, json: () => res } as never;
  sameOriginOnly(req, res, () => { through = true; });
  if (!through) assert.equal(status, 403);
  return through;
}

test("origin guard: our origin passes, a foreign one is refused", () => {
  const ours = new URL(config.issuer).origin;
  assert.equal(passes({ Origin: ours }), true);
  assert.equal(passes({ Origin: "https://evil.example" }), false);
  assert.equal(passes({ Origin: "https://evil.example", "Sec-Fetch-Site": "same-origin" }), false, "a real foreign Origin always wins");
});

test("origin guard: Origin null (Referrer-Policy no-referrer) passes only with same-origin fetch metadata", () => {
  assert.equal(passes({ Origin: "null", "Sec-Fetch-Site": "same-origin" }), true, "our own form under no-referrer");
  assert.equal(passes({ Origin: "null", "Sec-Fetch-Site": "cross-site" }), false);
  assert.equal(passes({ Origin: "null", "Sec-Fetch-Site": "same-site" }), false, "another avoq.fi subdomain is not us");
  assert.equal(passes({ Origin: "null" }), false, "null and no other proof");
});

test("origin guard: no Origin at all falls back to fetch metadata, then Referer", () => {
  const ours = new URL(config.issuer).origin;
  assert.equal(passes({ "Sec-Fetch-Site": "same-origin" }), true);
  assert.equal(passes({ "Sec-Fetch-Site": "none" }), false);
  assert.equal(passes({ Referer: `${ours}/portal/login` }), true, "older browser without fetch metadata");
  assert.equal(passes({ Referer: "https://evil.example/x" }), false);
  assert.equal(passes({ Referer: "not a url" }), false, "a broken Referer is refused, not a crash");
  assert.equal(passes({}), false, "no proof at all");
  assert.equal(passes({}, "GET"), true, "reads are not guarded");
});
