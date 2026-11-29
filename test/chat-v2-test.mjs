// Chat V2 + Channels — local test (fetch-based, no browser).
// Run against a locally running panel:
//   cd ~/workspace/zip-to-app/panel-repo && DATABASE_URL=<test db> \
//     SESSION_SECRET=<secret> node server.mjs   (PORT=5000)
//   node test/chat-v2-test.mjs
// Prereq: test DB seeded with admin aymen4chand@gmail.com (id 1, main admin),
// user1@test.local (id 2), all password 'testpass123'.
// Checks: homepage + healthz, bundle carries the Chat V2 / Channels sidebar
// entries (Chat V2 directly after Chat, Channels directly below Chat V2),
// the routes, the V2 iframe URL (exact, no other URL), and the main-admin-only
// Channels guard; /api/auth/me returns the right email/role for admin vs user.
// NOTE: the V2 service itself (a4chand-chat-v2-production.up.railway.app)
// may not be live yet — this test does NOT require it to respond; the iframe
// shows the app as soon as it goes live. Live framing headers can only be
// checked once the service answers.
const BASE = process.env.PANEL_BASE || "http://localhost:5000";
const V2 = "https://a4chand-chat-v2-production.up.railway.app/";
let pass = 0, fail = 0;
function check(name, ok, extra = "") {
  if (ok) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${extra}`); }
}
async function req(method, path, token) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text };
}
async function login(email) {
  const res = await fetch(BASE + "/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "testpass123" }),
  });
  const j = await res.json().catch(() => null);
  if (res.status !== 200 || !j?.token) throw new Error(`login ${email} failed: ${res.status}`);
  return { token: j.token, user: j.user };
}

// ---------- (a) server up ----------
let r = await req("GET", "/");
check("(a) homepage 200", r.status === 200, `got ${r.status}`);
r = await req("GET", "/api/healthz");
check("(a) /api/healthz {status:ok}", r.status === 200 && r.json?.status === "ok", `got ${r.status} ${r.text.slice(0, 120)}`);

// ---------- (b) bundle carries Chat V2 + Channels ----------
r = await req("GET", "/assets/index-TnEM8t0Z.js");
check("(b) bundle 200", r.status === 200, `got ${r.status}`);
const b = r.text;
check("(b) sidebar: Chat V2 directly after Chat",
  b.includes('{href:"/chat",label:"Chat",icon:kS},{href:"/chat-v2",label:"Chat V2",icon:kS}'));
check("(b) sidebar: Channels directly below Chat V2, mainAdminOnly",
  b.includes('{href:"/chat-v2",label:"Chat V2",icon:kS},{href:"/channels",label:"Channels",icon:LI,mainAdminOnly:!0}'));
check("(b) sidebar guard hides mainAdminOnly from non-main-admin",
  b.includes('if(g.mainAdminOnly&&!(i&&i.email&&i.email.toLowerCase()==="aymen4chand@gmail.com"))return null;'));
check("(b) routes /chat-v2 + /channels present",
  b.includes('{path:"/chat-v2",component:C2e}') && b.includes('{path:"/channels",component:H2e}'));
check("(b) Chat V2 iframe URL is exactly the V2 production URL",
  b.includes(`src:"${V2}"`) && !b.includes("a4chand-chat-v2-production.up.railway.app/updates") && !b.includes("a4chand-chat-v2-production.up.railway.app/channels"));
check("(b) old Chat (V1) route + URL untouched",
  b.includes('{path:"/chat",component:Uxe}') && b.includes('src:"https://a4chand-chat-production.up.railway.app/"'));
check("(b) Channels component gates on main-admin email",
  b.includes('function H2e(){const{data:e}=Nd(),t=e&&e.email&&e.email.toLowerCase()==="aymen4chand@gmail.com"'));

// ---------- (c) auth: admin vs regular user ----------
const admin = await login("aymen4chand@gmail.com");
const u1 = await login("user1@test.local");
r = await req("GET", "/api/auth/me", admin.token);
check("(c) /api/auth/me as admin returns aymen4chand@gmail.com + role admin",
  r.status === 200 && r.json?.email === "aymen4chand@gmail.com" && r.json?.role === "admin",
  `got ${r.status} ${r.text.slice(0, 200)}`);
r = await req("GET", "/api/auth/me", u1.token);
check("(c) /api/auth/me as user1 returns user1@test.local + role user",
  r.status === 200 && r.json?.email === "user1@test.local" && r.json?.role === "user",
  `got ${r.status} ${r.text.slice(0, 200)}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
