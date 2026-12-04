import "./setup.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { legalRoutes } from "../src/routes/legal.js";

async function pages(): Promise<{ beta: string; privacy: string }> {
  const app = express();
  app.use(legalRoutes());
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    return { beta: await (await fetch(`${base}/beta`)).text(), privacy: await (await fetch(`${base}/privacy`)).text() };
  } finally {
    server.close();
  }
}

test("beta and privacy pages state what the apps now do, and what they do not", async () => {
  const { beta, privacy } = await pages();
  // push through our own server only, with what it sees and for how long
  assert.match(beta, /push\.avoq\.fi/);
  assert.match(beta, /never the text, the sender or the chat name/);
  assert.match(beta, /at most 12 hours/);
  assert.match(beta, /web app and the iPhone home-screen app get no notifications while they are closed/);
  assert.ok(!/No push notifications/.test(beta), "the old no-push line is gone");
  // media: what is cleaned, what is refused, what is not cleaned
  assert.match(beta, /MP4 and MOV videos are cleaned/);
  assert.match(beta, /refused instead of being sent as it is/);
  assert.match(beta, /Audio files and documents are sent unchanged inside/);
  // on the phone
  assert.match(beta, /Block screenshots/);
  assert.match(beta, /Hide notification content/);
  assert.match(beta, /6-digit PIN/);
  assert.match(beta, /Duress PIN/);
  assert.match(beta, /renamed "AVOQ" and disabled/);
  assert.match(beta, /if the phone is offline, the server is not told/);
  // privacy notice
  assert.match(privacy, /Last updated 4 December 2026/);
  assert.match(privacy, /Push notifications \(Android, optional\)/);
  assert.match(privacy, /at most 12 hours/);
  assert.match(privacy, /Photos and videos you send/);
  assert.match(privacy, /at most once a day, without any account or device identifier/);
  assert.match(privacy, /deleted 7 days after the channel was last used/);
  assert.ok(!/24 hours/.test(privacy), "the push server keeps the subscriber address up to 7 days, not 24 hours");
  for (const page of [beta, privacy]) assert.ok(!page.includes("—"), "no em dashes");
});
