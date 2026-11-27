import { Router } from "express";
import { createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { config } from "../config.js";

/**
 * DEV ONLY (AVOQ_ID_DEV=1): a fake `window.ethereum` backed by anvil's well-known test keys, so the
 * wallet flows can be exercised in a browser without an extension. Never mounted outside dev mode.
 * Pick the account with the `devwallet` cookie (1..9); anvil accounts 1,2,3 hold 1, 2 and 4 credits after DeployLocal.
 */
const ANVIL_KEYS: Hex[] = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
  "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
  "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e",
  "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356",
  "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97",
  "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6",
];

export function devWalletRoutes(): Router {
  const r = Router();
  if (!config.devMode) return r;

  /** Dev only: pick the anvil account for this browser (shared cookie jar of the system auth sheet / Custom Tab). */
  r.get("/dev/wallet/use/:n", (req, res) => {
    const n = Math.min(9, Math.max(1, Number(req.params.n) || 1));
    res.cookie("devwallet", String(n), { path: "/", sameSite: "lax", maxAge: 24 * 3600 * 1000 });
    res.type("html").send(`<!doctype html><meta charset="utf-8"><body style="font-family:system-ui;background:#070e1d;color:#fff;padding:2rem">dev wallet ${n} selected for this browser</body>`);
  });
  r.get("/dev/wallet.js", (_req, res) => {
    res.type("application/javascript").send(`
(() => {
  if (window.ethereum) return;
  const rpc = async (method, params) => {
    const r = await fetch("/dev/wallet/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method, params }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || "dev wallet error");
    return j.result;
  };
  window.ethereum = { isDevWallet: true, request: ({ method, params }) => rpc(method, params || []), on() {}, removeListener() {} };
  const badge = document.createElement("div");
  badge.style.cssText = "position:fixed;right:10px;bottom:10px;background:#2a2440;color:#cfc5ff;font:12px system-ui;padding:6px 10px;border-radius:8px;opacity:.9;z-index:9999";
  rpc("eth_requestAccounts", []).then((a) => { badge.textContent = "dev wallet " + a[0].slice(0, 8) + "… (cookie devwallet=1..9)"; document.body.appendChild(badge); });
})();`);
  });

  r.post("/dev/wallet/rpc", async (req, res) => {
    try {
      const idx = Math.min(9, Math.max(0, Number(req.cookies?.devwallet ?? "1") || 1));
      const account = privateKeyToAccount(ANVIL_KEYS[idx]);
      const wallet = createWalletClient({ account, transport: http(config.chain.rpcUrl) });
      const { method, params } = req.body ?? {};
      switch (method) {
        case "eth_requestAccounts":
        case "eth_accounts":
          return res.json({ result: [account.address] });
        case "eth_chainId":
          return res.json({ result: "0x" + config.chain.chainId.toString(16) });
        case "wallet_switchEthereumChain":
          return res.json({ result: null });
        case "personal_sign": {
          const [message, from] = params as [string, string];
          if (from.toLowerCase() !== account.address.toLowerCase()) throw new Error("wrong from");
          const text = message.startsWith("0x") ? Buffer.from(message.slice(2), "hex").toString("utf8") : message;
          return res.json({ result: await account.signMessage({ message: text }) });
        }
        case "eth_sendTransaction": {
          const [tx] = params as [{ to: Hex; data?: Hex; value?: Hex }];
          const hash = await wallet.sendTransaction({
            chain: null,
            to: tx.to,
            data: tx.data,
            value: tx.value ? BigInt(tx.value) : 0n,
          });
          return res.json({ result: hash });
        }
        default:
          throw new Error(`unsupported method ${method}`);
      }
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  return r;
}
