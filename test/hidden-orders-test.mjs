// Hidden Orders handler test — fake in-memory pg, no real DB, no orders.
// Run: node test/hidden-orders-test.mjs
import crypto from "node:crypto";
import { createHiddenOrders } from "../hidden-server.mjs";
const SECRET = "test-secret";
function token(userId) {
  const payload = Buffer.from(JSON.stringify({ userId, ts: Date.now() })).toString("base64url");
  const sig = crypto.createHmac("sha256", SECRET).update(payload).digest("base64url");
  return payload + "." + sig;
}
const rows = [];
const users = { 1: "admin", 2: "user" };
function unesc(s) { return s.replace(/''/g, "'"); }
const fakePg = {
  async query(sql) {
    if (/CREATE TABLE|CREATE INDEX/.test(sql)) return [];
    let m;
    if ((m = sql.match(/SELECT id, role FROM users WHERE id = (\d+)/)))
      return users[m[1]] ? [{ id: m[1], role: users[m[1]] }] : [];
    if ((m = sql.match(/INSERT INTO hidden_orders[\s\S]*VALUES \((\d+), (\d+), E'((?:[^']|'')*)'::jsonb\)/))) {
      const uid = Number(m[1]), cid = Number(m[2]);
      let r = rows.find(x => x.user_id === uid && x.campaign_id === cid);
      if (!r) { r = { user_id: uid, campaign_id: cid, created_at: new Date().toISOString() }; rows.push(r); }
      r.snapshot = JSON.parse(unesc(m[3]));
      return [r];
    }
    if ((m = sql.match(/DELETE FROM hidden_orders WHERE user_id = (\d+) AND campaign_id = (\d+)/))) {
      const i = rows.findIndex(x => x.user_id === Number(m[1]) && x.campaign_id === Number(m[2]));
      if (i >= 0) rows.splice(i, 1);
      return [];
    }
    if ((m = sql.match(/SELECT \* FROM hidden_orders WHERE user_id = (\d+)/)))
      return rows.filter(r => r.user_id === Number(m[1]));
    throw new Error("fake pg: unhandled SQL: " + sql.slice(0, 120));
  },
};
const svc = createHiddenOrders({ databaseUrl: "postgres://x", sessionSecret: SECRET, pg: fakePg });
async function call(method, path, userId, body) {
  const req = { method, headers: userId ? { authorization: "Bearer " + token(userId) } : {},
    on(ev, cb) { if (ev === "data" && body) cb(Buffer.from(JSON.stringify(body))); if (ev === "end") cb(); } };
  let status, out = "";
  const res = { writeHead(s) { status = s; }, end(b) { out = b || ""; } };
  await svc.handle(req, res, new URL("http://x" + path));
  return { status, data: JSON.parse(out || "{}") };
}
let pass = 0, fail = 0;
function check(name, cond) { cond ? pass++ : fail++; console.log((cond ? "PASS " : "FAIL ") + name); }

check("no login 401", (await call("GET", "/api/hidden-orders", null)).status === 401);
let r = await call("POST", "/api/hidden-orders", 1, { campaignId: 42, snapshot: { title: "Test order", token: "x" } });
check("hide 201 + secret scrubbed", r.status === 201 && r.data.item.campaignId === 42 && !("token" in r.data.item.snapshot));
r = await call("POST", "/api/hidden-orders", 1, { campaignId: 42, snapshot: { title: "Test order v2" } });
check("re-hide same order no duplicate", r.status === 201 && rows.length === 1);
r = await call("GET", "/api/hidden-orders", 1);
check("list own ids", r.status === 200 && JSON.stringify(r.data.ids) === "[42]");
r = await call("GET", "/api/hidden-orders", 2);
check("other user sees nothing", r.status === 200 && r.data.ids.length === 0);
check("bad campaignId 400", (await call("POST", "/api/hidden-orders", 1, {})).status === 400);
r = await call("DELETE", "/api/hidden-orders/42", 2);
check("other user unhide does not remove mine", r.status === 200 && rows.length === 1);
r = await call("DELETE", "/api/hidden-orders/42", 1);
check("unhide removes", r.status === 200 && rows.length === 0);
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
