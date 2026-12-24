// Hidden Orders section — per-user hide list ONLY.
// Order/campaign ko History + Dashboard list se chhupata hai. Ye module
// kabhi koi order place/execute/delete nahi karta, sirf hide/unhide
// record rakhta hai. Hidden list sirf apni hoti hai (admin bhi sirf apni
// dekhta hai), taake kisi aur ke hidden orders leak na hon.
import { PgClient, parseDbUrl, escLit, escInt, verifyPanelToken } from "./login-saver-server.mjs";

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
  res.end(body);
}
function readJson(req, limit = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => { size += c.length; if (size > limit) { reject(new Error("Body too large")); req.destroy(); return; } chunks.push(c); });
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); } catch { reject(new Error("Bad JSON")); } });
    req.on("error", reject);
  });
}
function scrub(v, depth = 0) {
  if (depth > 4 || v === null || typeof v !== "object") return typeof v === "string" ? v.slice(0, 1000) : v;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => scrub(x, depth + 1));
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    if (/pass|token|cookie|secret|api[_-]?key|otp/i.test(k)) continue;
    out[k] = scrub(val, depth + 1);
  }
  return out;
}

export function createHiddenOrders({ databaseUrl, sessionSecret, pg: pgOverride }) {
  const pg = pgOverride || new PgClient(parseDbUrl(databaseUrl));
  let tableReady = null;
  function ensureTable() {
    if (!tableReady) {
      tableReady = pg.query(
        `CREATE TABLE IF NOT EXISTS hidden_orders (
           id SERIAL PRIMARY KEY,
           user_id INTEGER NOT NULL,
           campaign_id INTEGER NOT NULL,
           snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
           created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
           UNIQUE (user_id, campaign_id))`)
        .then(() => pg.query(`CREATE INDEX IF NOT EXISTS hidden_orders_user_idx ON hidden_orders (user_id, created_at)`))
        .catch((e) => { tableReady = null; throw e; });
    }
    return tableReady;
  }
  async function authUser(req) {
    const h = req.headers.authorization || "";
    const token = h.startsWith("Bearer ") ? h.slice(7) : "";
    const userId = verifyPanelToken(token, sessionSecret);
    if (!userId) return null;
    try {
      const rows = await pg.query(`SELECT id, role FROM users WHERE id = ${escInt(userId)} LIMIT 1`);
      if (!rows.length) return null;
    } catch { /* token sig is the credential the API trusts */ }
    return { userId };
  }
  function rowOut(r) {
    let snapshot = r.snapshot;
    if (typeof snapshot === "string") { try { snapshot = JSON.parse(snapshot); } catch { snapshot = {}; } }
    return {
      campaignId: Number(r.campaign_id), snapshot: snapshot || {},
      hiddenAt: r.created_at ? new Date(r.created_at).toISOString() : null,
    };
  }

  async function handle(req, res, url) {
    const auth = await authUser(req);
    if (!auth) return sendJson(res, 401, { error: "Login required" });
    await ensureTable();
    const parts = url.pathname.split("/").filter(Boolean); // api, hidden-orders, [campaignId]
    const tail = parts[2] || "";

    if (req.method === "GET" && !tail) {
      const rows = await pg.query(
        `SELECT * FROM hidden_orders WHERE user_id = ${escInt(auth.userId)}
         ORDER BY created_at DESC LIMIT 500`);
      return sendJson(res, 200, { items: rows.map(rowOut), ids: rows.map((r) => Number(r.campaign_id)) });
    }
    if (req.method === "POST" && !tail) {
      const body = await readJson(req);
      const campaignId = Number(body.campaignId);
      if (!Number.isSafeInteger(campaignId) || campaignId <= 0)
        return sendJson(res, 400, { error: "campaignId required" });
      const snapshot = scrub(body.snapshot && typeof body.snapshot === "object" ? body.snapshot : {});
      const rows = await pg.query(
        `INSERT INTO hidden_orders (user_id, campaign_id, snapshot)
         VALUES (${escInt(auth.userId)}, ${escInt(campaignId)}, ${escLit(JSON.stringify(snapshot))}::jsonb)
         ON CONFLICT (user_id, campaign_id) DO UPDATE SET snapshot = EXCLUDED.snapshot
         RETURNING *`);
      return sendJson(res, 201, { item: rowOut(rows[0]) });
    }
    const campaignId = Number(tail);
    if (!Number.isSafeInteger(campaignId) || campaignId <= 0) return sendJson(res, 404, { error: "Not found" });
    if (req.method === "DELETE") {
      await pg.query(
        `DELETE FROM hidden_orders WHERE user_id = ${escInt(auth.userId)} AND campaign_id = ${escInt(campaignId)}`);
      return sendJson(res, 200, { ok: true, campaignId });
    }
    return sendJson(res, 405, { error: "Method not allowed" });
  }
  return { handle };
}
