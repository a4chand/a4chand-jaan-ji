// Panel flows on the uploader's own Drive (main panel): slot edit (New +
// Approved), delete-from-Drive sync (Editors / Slots / move), signed
// by-output streaming, upload-session guards. Real main-panel api-server +
// mock Google (same mock as the speed test). No bundle code needed here —
// the API contract is what the bundle calls.
import { spawn, execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";

const REPO = "/home/hatch/workspace/panel-src";
const DB = "drive_flows_test";
const ROLE = "driveflowstest";
const PWD = "testpass123456";
const API_PORT = 15103, MOCK_PORT = 19103;
const API = `http://127.0.0.1:${API_PORT}`;
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const t0 = Date.now();
const rel = (t) => ((t - t0) / 1000).toFixed(2) + "s";
function psql(db, sql) { execSync(`sudo -n -u postgres psql ${db ? `-d ${db}` : ""} -v ON_ERROR_STOP=1`, { input: sql, stdio: ["pipe", "pipe", "pipe"] }); }
function sh(c) { execSync(c, { stdio: "pipe" }); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(url, timeoutMs = 60000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { const r = await fetch(url); if (r.ok) return true; } catch {}
    await sleep(300);
  }
  throw new Error("timeout waiting for " + url);
}
let pass = 0, fail = 0;
function check(name, ok, extra = "") {
  if (ok) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${extra}`); }
}

try { psql(null, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${DB}' AND pid <> pg_backend_pid()`); } catch {}
sh(`sudo -n -u postgres dropdb --if-exists ${DB}`);
sh(`sudo -n -u postgres dropuser --if-exists ${ROLE}`);
sh(`sudo -n -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE ROLE ${ROLE} LOGIN PASSWORD '${PWD}'"`);
sh(`sudo -n -u postgres createdb -O ${ROLE} ${DB}`);
psql(DB, `GRANT CREATE ON SCHEMA public TO ${ROLE}`);
psql(DB, fs.readFileSync("/home/hatch/workspace/panel-src/test/panel-schema.sql", "utf8"));
psql(DB, `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "phone" text;`);
psql(DB, `DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname='public' LOOP
    EXECUTE 'ALTER TABLE public."' || r.tablename || '" OWNER TO ${ROLE}';
  END LOOP;
  FOR r IN SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema='public' LOOP
    EXECUTE 'ALTER SEQUENCE public."' || r.sequence_name || '" OWNER TO ${ROLE}';
  END LOOP;
END $$;`);
console.log(`[${rel(Date.now())}] test DB ready`);

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const mock = spawn("node", [path.join(TEST_DIR, "drive-upload-mock-google.mjs")], { env: { ...process.env, MOCK_PORT: String(MOCK_PORT) }, stdio: ["ignore", "pipe", "pipe"] });
mock.stdout.on("data", d => process.stdout.write("[mock] " + d));
mock.stderr.on("data", d => process.stdout.write("[mock-err] " + d));
const api = spawn("node", ["api-server/index.mjs"], {
  cwd: REPO,
  env: {
    ...process.env,
    DATABASE_URL: `postgresql://${ROLE}:${PWD}@127.0.0.1:5432/${DB}`,
    PORT: String(API_PORT), SESSION_SECRET: "test-session-secret-1234567890",
    GOOGLE_DRIVE_CLIENT_ID: "test-client-id", GOOGLE_DRIVE_CLIENT_SECRET: "test-client-secret",
    GOOGLE_TOKEN_URL: `${MOCK}/token`,
    GOOGLE_DRIVE_API_BASE: `${MOCK}/drive/v3`,
    GOOGLE_DRIVE_UPLOAD_BASE: `${MOCK}/upload/drive/v3`,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
const apiLog = fs.createWriteStream("/tmp/drive-flows-test/api.log", { flags: "w" });
api.stdout.pipe(apiLog); api.stderr.pipe(apiLog);
const cleanup = () => { try { mock.kill("SIGTERM"); } catch {} try { api.kill("SIGTERM"); } catch {} };
process.on("exit", cleanup); process.on("SIGINT", () => process.exit(130));
process.on("uncaughtException", (e) => { console.error("UNCAUGHT", e); cleanup(); process.exit(1); });

await waitFor(`${API}/api/healthz`);
console.log(`[${rel(Date.now())}] api-server up`);

async function req(method, p, token, body, extraHeaders = {}) {
  const h = { ...extraHeaders };
  if (token) h.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) { h["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  const r = await fetch(API + p, { method, headers: h, body: payload });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}
async function smallUpload(token, folder, name, bytes, mime) {
  const fd = new FormData();
  fd.append("folder", folder);
  fd.append("file", new File([new Uint8Array(bytes)], name, { type: mime }));
  const res = await fetch(`${API}/api/drive/upload-small`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd });
  const j = await res.json().catch(() => ({}));
  if (res.status !== 200 || !j.driveFileId) throw new Error(`small upload failed ${res.status} ${JSON.stringify(j).slice(0, 200)}`);
  return j;
}

// --- admin + drive account ---
// The server seeds the main admin (aymen4chand@gmail.com, admin, approved)
// at boot, so never register that email here — it 400s as "already
// registered" and its seed password is unknown. Instead, wait for the seed
// row, then reset its password hash to a known test value (same salt:sha256
// format the server uses) and log in with it.
import crypto from "node:crypto";
for (let i = 0; i < 50; i++) {
  const n = execSync(`sudo -n -u postgres psql -d ${DB} -t -A -c "select count(*) from \"users\" where \"email\"='aymen4chand@gmail.com'"`, { stdio: "pipe" }).toString().trim();
  if (n === "1") break;
  await sleep(200);
}
const salt = crypto.randomBytes(16).toString("hex");
const hash = crypto.createHash("sha256").update(salt + "testpass123").digest("hex");
psql(DB, `UPDATE "users" SET "password"='${salt}:${hash}' WHERE "email"='aymen4chand@gmail.com'`);
let r = await req("POST", "/api/auth/login", null, { email: "aymen4chand@gmail.com", password: "testpass123" });
check("seeded main admin login 200", r.status === 200, `got ${r.status} ${r.text.slice(0, 120)}`);
if (r.status !== 200) throw new Error("login failed: " + r.text);
check("seeded user is main admin", r.json?.user?.isMainAdmin === true, JSON.stringify(r.json?.user || {}).slice(0, 120));
const TOKEN = r.json.token; const USER_ID = r.json.user.id;
const farFuture = new Date(Date.now() + 3600e3 * 24).toISOString();
psql(DB, `INSERT INTO "drive_accounts" ("user_id","drive_email","refresh_token","access_token","access_token_expires_at","label","is_default","created_at","updated_at") VALUES (${USER_ID},'test@example.com','mock-refresh','mock-access','${farFuture}','test@example.com',true,now(),now())`);
const ACCT = (await (async () => {
  const q = await req("GET", "/api/drive/status", TOKEN);
  return q.json && q.json.accounts && q.json.accounts[0];
})());
check("drive account visible in status", !!ACCT, JSON.stringify(ACCT || {}).slice(0, 120));
const ACCT_ID = ACCT ? ACCT.id : 1;

// --- slots: create via Drive ref ---
const img1 = await smallUpload(TOKEN, "slots", "slot1.png", 102400, "image/png");
check("F1 upload-small slots image 200", !!img1.driveFileId);
r = await req("POST", "/api/slots-items", TOKEN, { title: "Slot One", script: "hello script", driveFile: { driveFileId: img1.driveFileId, driveAccountId: img1.driveAccountId } });
check("F2 slot create via Drive ref 201", r.status === 201, `got ${r.status} ${r.text.slice(0, 160)}`);
const slotId = r.json && r.json.id;
check("F2 slot imageUrl is signed by-output", typeof r.json?.imageUrl === "string" && r.json.imageUrl.startsWith(`/api/drive/by-output?slots=${slotId}&field=image&sig=`), String(r.json?.imageUrl || "").slice(0, 120));
if (typeof r.json?.imageUrl === "string") { r = await req("GET", r.json.imageUrl, TOKEN); check("F3 signed slot image streams 200", r.status === 200, `got ${r.status}`); } else check("F3 signed slot image streams 200", false, "no imageUrl");

// --- slot edit: title only (image untouched) ---
r = await req("PUT", `/api/slots-items/${slotId}`, TOKEN, { title: "Slot One Edited" });
check("F4 slot edit title 200", r.status === 200 && r.json?.title === "Slot One Edited", `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("GET", "/api/slots-items", TOKEN);
const slotRow = (r.json || []).find(x => x.id === slotId);
check("F4 edit kept old Drive image ref", !!slotRow && slotRow.imageUrl && slotRow.imageUrl.includes(`slots=${slotId}&field=image`), JSON.stringify(slotRow || {}).slice(0, 160));

// --- slot edit: replace image (old Drive file deleted) ---
const img2 = await smallUpload(TOKEN, "slots", "slot2.png", 51200, "image/png");
r = await req("PUT", `/api/slots-items/${slotId}`, TOKEN, { title: "Slot One Edited", driveFile: { driveFileId: img2.driveFileId, driveAccountId: img2.driveAccountId } });
check("F5 slot edit replace image 200", r.status === 200, `got ${r.status} ${r.text.slice(0, 160)}`);
check("F5 new Drive image ref stored", typeof r.json?.imageUrl === "string" && r.json.imageUrl.startsWith(`/api/drive/by-output?slots=${slotId}&field=image&sig=`), String(r.json?.imageUrl || "").slice(0, 120));
r = await req("POST", "/api/slots-items", TOKEN, { title: "probe", script: "", driveFile: { driveFileId: img1.driveFileId, driveAccountId: img1.driveAccountId } });
check("F5 old Drive image really deleted (verify 400)", r.status === 400, `got ${r.status} ${r.text.slice(0, 120)}`);

// --- move to approved: image URL must sign ?approved=<new-id> ---
r = await req("POST", `/api/slots-items/${slotId}/move`, TOKEN, {});
check("F6 move to approved 201", r.status === 201, `got ${r.status} ${r.text.slice(0, 160)}`);
const approvedId = r.json && r.json.id;
check("F6 moved image signs ?approved=<new-id>", typeof r.json?.imageUrl === "string" && r.json.imageUrl.includes(`approved=${approvedId}&field=image`) && !r.json.imageUrl.includes(`slots=${slotId}`), String(r.json?.imageUrl || "").slice(0, 140));
if (typeof r.json?.imageUrl === "string") { r = await req("GET", r.json.imageUrl, TOKEN); check("F6 moved image streams 200", r.status === 200, `got ${r.status}`); } else check("F6 moved image streams 200", false, "no imageUrl");

// --- editors: create via Drive refs, stream, delete ---
const apk = await smallUpload(TOKEN, "editors", "app.apk", 204800, "application/vnd.android.package-archive");
const icon = await smallUpload(TOKEN, "editors", "icon.png", 10240, "image/png");
const vid = await smallUpload(TOKEN, "editors", "tut.mp4", 307200, "video/mp4");
const ref = (u) => ({ driveFileId: u.driveFileId, driveAccountId: u.driveAccountId });
r = await req("POST", "/api/editors", TOKEN, { platform: "instagram", title: "Editor One", driveFiles: { apk: ref(apk), icon: ref(icon), video: ref(vid) } });
check("F7 editor create via Drive refs 201", r.status === 201, `got ${r.status} ${r.text.slice(0, 200)}`);
const edId = r.json && r.json.id;
check("F7 editor apkUrl is signed by-output", typeof r.json?.apkUrl === "string" && r.json.apkUrl.startsWith(`/api/drive/by-output?editor=${edId}&field=apk&sig=`), String(r.json?.apkUrl || "").slice(0, 120));
check("F7 editor videoUrl is signed by-output", typeof r.json?.videoUrl === "string" && r.json.videoUrl.startsWith(`/api/drive/by-output?editor=${edId}&field=video&sig=`), String(r.json?.videoUrl || "").slice(0, 120));
if (typeof r.json?.apkUrl === "string") { r = await req("GET", r.json.apkUrl, TOKEN); check("F7 signed editor APK streams 200", r.status === 200, `got ${r.status}`); } else check("F7 signed editor APK streams 200", false, "no apkUrl");
r = await req("DELETE", `/api/editors/${edId}`, TOKEN);
check("F8 editor delete 200 + driveDeleteFailed 0", r.status === 200 && r.json?.driveDeleteFailed === 0, `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("POST", "/api/editors", TOKEN, { platform: "instagram", title: "probe", driveFiles: { apk: ref(apk) } });
check("F8 editor Drive files really deleted (verify 400)", r.status === 400, `got ${r.status} ${r.text.slice(0, 120)}`);

// --- approved slot delete also cleans Drive ---
r = await req("DELETE", `/api/approved-slots/${approvedId}`, TOKEN);
check("F9 approved slot delete 200 + driveDeleteFailed 0", r.status === 200 && r.json?.driveDeleteFailed === 0, `got ${r.status} ${r.text.slice(0, 160)}`);
r = await req("POST", "/api/slots-items", TOKEN, { title: "probe2", script: "", driveFile: { driveFileId: img2.driveFileId, driveAccountId: img2.driveAccountId } });
check("F9 moved image really deleted (verify 400)", r.status === 400, `got ${r.status} ${r.text.slice(0, 120)}`);

// --- guards: no Drive, bad sig ---
r = await req("POST", "/api/auth/register", null, { email: "plain@test.local", password: "testpass123", name: "Plain" });
psql(DB, `UPDATE "users" SET "approved"=true WHERE "email"='plain@test.local'`);
r = await req("POST", "/api/auth/login", null, { email: "plain@test.local", password: "testpass123" });
const TOKEN2 = r.json.token;
r = await req("POST", "/api/drive/upload-session", TOKEN2, { folder: "editors", name: "x.png", mimeType: "image/png", size: 1024 });
check("F10 upload-session without Drive -> 400 drive_not_connected", r.status === 400 && r.json?.code === "drive_not_connected", `got ${r.status} ${r.text.slice(0, 120)}`);
r = await req("GET", `/api/drive/by-output?slots=999&field=image&sig=deadbeef`, TOKEN);
check("F11 tampered by-output sig -> 401", r.status === 401, `got ${r.status}`);

console.log(`\n${pass} passed, ${fail} failed`);
cleanup();
process.exit(fail ? 1 : 0);
