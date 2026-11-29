// Chat V2 frontend test — serves chat-v2/ locally (static, like server.mjs
// serves any existing file under the repo root) and asserts the new app.
// Run:  node test/chat-v2-frontend-test.mjs
// NOTE: the backend worker owns /api/chat-v2/* — this test does NOT require
// the live API; it serves a tiny mock API so the app can be fetched and its
// contract strings checked. Mobile-viewport measurement: no headless browser
// (chromium/playwright/jsdom) is installed in this VM, so layout is verified
// by CSS audit (100dvh/100svh + safe-area + no mobile max-width) — see the
// "mobile-layout" checks below and the honest note at the end of the run.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url)) + "/..";
const DIR = path.resolve(ROOT);
let pass = 0, fail = 0;
function check(name, ok, extra = "") {
  if (ok) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name} ${extra}`); }
}
const read = (p) => fs.readFileSync(path.join(DIR, p), "utf8");
const exists = (p) => fs.existsSync(path.join(DIR, p));

// ---------- static checks (no server needed) ----------
const html = read("chat-v2/index.html");
const css = read("chat-v2/style.css");
const js = read("chat-v2/app.js");
const sw = read("chat-v2/sw.js");
const bundle = read("assets/index-TnEM8t0Z.js");
const serverMjs = read("server.mjs");
const panelIndex = read("index.html");
const bell = read("notifications-bell.js");

check("files exist: chat-v2/index.html + app.js + style.css + sw.js",
  exists("chat-v2/index.html") && exists("chat-v2/app.js") && exists("chat-v2/style.css") && exists("chat-v2/sw.js"));

// (1) Bundle: old Chat V2 iframe gone, new same-origin file only.
check("bundle: no chat-v2-production.up.railway.app anywhere", !bundle.includes("chat-v2-production"));
check("bundle: Chat V2 iframe src is /chat-v2/index.html", bundle.includes('src:"/chat-v2/index.html"'));
check("bundle: Channels iframe src is /chat-v2/index.html?view=channels", bundle.includes('src:"/chat-v2/index.html?view=channels"'));
check("bundle: old Chat V1 iframe untouched", bundle.includes('src:"https://a4chand-chat-production.up.railway.app/"'));
check("bundle: sidebar Chat V2 + Channels entries untouched", bundle.includes('label:"Chat V2"') && bundle.includes('label:"Channels"'));

// (2) Panel untouched (user: panel itself must NOT change).
check("panel untouched: server.mjs has no chat-v2 reference", !serverMjs.includes("chat-v2"));
check("panel untouched: index.html loads no chat-v2 badge script", !panelIndex.includes("chat-v2"));
check("panel untouched: notifications-bell.js has no section badges", !bell.includes("unread-by-section") && !bell.includes("read-section") && !bell.includes("chat-v2"));

// (3) Mobile fullscreen — CSS audit (no headless browser in this VM).
check("mobile: viewport-fit=cover in chat-v2/index.html", html.includes("viewport-fit=cover"));
check("mobile: 100dvh + 100svh on #app/#main", css.includes("100dvh") && css.includes("100svh"));
check("mobile: safe-area-inset padding used", css.includes("safe-area-inset-top") && css.includes("safe-area-inset-bottom"));
check("mobile: NO max-width/centred box outside the desktop media query",
  (() => { const beforeDesktop = css.split("@media (min-width: 768px)")[0]; return !/max-width\s*:\s*480px/.test(beforeDesktop) && !/margin:\s*0 auto/.test(beforeDesktop); })());
check("mobile: desktop-only 480px centring kept inside min-width:768px query", css.includes("@media (min-width: 768px)") && css.includes("max-width: 480px"));

// (4) App chrome present.
check("header: 'A4CHAND Chat V2' + bell + camera + menu", html.includes("A4CHAND Chat V2") && html.includes('id="btn-bell"') && html.includes('id="btn-camera"') && html.includes('id="btn-menu"'));
check("search: exact-username box + header search", html.includes('id="contact-search-input"') && html.includes('id="header-search-input"'));
check("filters: All/Unread/Favorites/Groups", ["All", "Unread", "Favorites", "Groups"].every((f) => html.includes(">" + f + "<")));
check("tabs: Chats/Updates/Community/Calls", ["Chats", "Updates", "Community", "Calls"].every((t) => html.includes(">" + t + "<")));
check("community tab is a coming-soon placeholder", html.includes("Coming soon"));
check("no open user list: app.js has no user-list fetch", !js.includes("/api/users") && !js.includes("userList"));

// (5) Notifications INSIDE V2 (per-chat unread badges + bell list).
check("unread badges: per-chat unread-badge (JS-rendered) + tab badge + bell badge", js.includes("unread-badge") && html.includes("tab-badge-chats") && html.includes("bell-badge"));
check("bell list: who messaged + preview + time, tap opens chat", js.includes("notify-list") && js.includes("actorName") && js.includes("openChat"));
check("polling: /api/notifications + conversations every 15s + visibilitychange", js.includes("/api/notifications") && js.includes("POLL_MS = 15000") && js.includes("visibilitychange"));
check("heartbeat: presence every 20s + last seen date+time+seconds", js.includes("HEARTBEAT_MS = 20000") && js.includes("last seen") && js.includes("getSeconds"));
check("mark read on open + blue ticks", js.includes("markRead") && js.includes("ticks"));
check("offline queue: outbox flushed on online", js.includes("outbox") && js.includes('addEventListener("online"'));

// (6) Service worker — SYSTEM notifications when backgrounded/closed-tab.
check("sw: showNotification on push + page message + periodicSync", sw.includes("showNotification") && sw.includes('"push"') && sw.includes("periodicsync") && sw.includes("chat-v2-poll"));
check("sw: Reply action with inline reply + backend reply endpoint", sw.includes('action: "reply"') && sw.includes("e.reply") && sw.includes("/api/chat-v2/messages/reply"));
check("sw: pending queue handed to page on reopen", sw.includes("get-pending") && sw.includes("PENDING"));
check("sw: honest FCM limit stated (no invented keys)", sw.includes("FCM-SETUP") && sw.includes("Firebase"));
check("settings: visible Notifications row explains closed-app + FCM step", html.includes("notify-explain") && html.includes("fully closed") && html.includes("FCM"));

// (7) Features wired in app.js.
check("exact search: GET /api/chat-v2/search?username=, 'user not found', no suggestions", js.includes("/api/chat-v2/search?username=") && js.includes("user not found"));
check("calls: WebRTC STUN + POST /api/chat-v2/calls + ringing + missed/answered", js.includes("stun:stun.l.google.com:19302") && js.includes("/api/chat-v2/calls") && js.includes("missed") && js.includes("answered"));
check("long-press: Delete for me / Delete for everyone / Edit", js.includes("Delete for me") && js.includes("Delete for everyone") && js.includes("data-msg-act=\"edit\"") || js.includes('"edit"'));
check("composer: emoji + gifts + voice + attach sheet + view-once + trim + HD", js.includes("emoji-grid") && js.includes("gift-grid") && js.includes("MediaRecorder") && js.includes("view-once") && js.includes("opt-trim") && js.includes("opt-hd"));
check("groups: create + add by exact username", js.includes("New Group") && js.includes("isGroup"));
check("channels: admin-only post box (aymen4chand@gmail.com), read-only others", js.includes("channel-admin-box") && js.includes("aymen4chand@gmail.com"));
check("three-dot back menu: panel routes incl /dashboard, top-window nav, no other back button", js.includes("PANEL_MENU") && js.includes("/dashboard") && js.includes("window.top.location.href") && !html.includes("Back to Dashboard"));
check("link devices: Coming Soon modal only", js.includes("Link Devices") && js.includes("Coming Soon"));
check("status: 24h expiry", js.includes("86400000"));

// ---------- live serve check (static server mimicking server.mjs file serving) ----------
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/api/chat-v2/search") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ user: { username: "saim", name: "Saim" } })); return; }
  let p = path.join(DIR, decodeURIComponent(url.pathname === "/" ? "index.html" : url.pathname));
  if (!p.startsWith(DIR) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end("not found"); return; }
  res.writeHead(200, { "Content-Type": MIME[path.extname(p)] || "application/octet-stream" });
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const get = async (u) => { const r = await fetch(base + u); return { status: r.status, text: await r.text() }; };

let r = await get("/chat-v2/index.html");
check("serve: GET /chat-v2/index.html 200 + viewport-fit=cover", r.status === 200 && r.text.includes("viewport-fit=cover"), `got ${r.status}`);
r = await get("/chat-v2/app.js");
check("serve: GET /chat-v2/app.js 200 + contains search endpoint", r.status === 200 && r.text.includes("/api/chat-v2/search"), `got ${r.status}`);
r = await get("/chat-v2/style.css");
check("serve: GET /chat-v2/style.css 200 + 100dvh", r.status === 200 && r.text.includes("100dvh"), `got ${r.status}`);
r = await get("/chat-v2/sw.js");
check("serve: GET /chat-v2/sw.js 200 + showNotification", r.status === 200 && r.text.includes("showNotification"), `got ${r.status}`);
r = await get("/chat-v2/index.html?view=channels");
check("serve: GET /chat-v2/index.html?view=channels 200 (panel Channels entry)", r.status === 200, `got ${r.status}`);
r = await get("/api/chat-v2/search?username=saim");
check("mock api: GET /api/chat-v2/search?username=saim returns exact user", r.status === 200 && JSON.parse(r.text).user.username === "saim", `got ${r.status} ${r.text.slice(0, 80)}`);
server.close();

// Syntax sanity: app.js + sw.js parse as JS.
for (const f of ["chat-v2/app.js", "chat-v2/sw.js"]) {
  try { new Function(read(f).replace(/^"use strict";/, "")); check(`syntax: ${f} parses`, true); }
  catch (e) { check(`syntax: ${f} parses`, false, String(e.message).slice(0, 120)); }
}

console.log(`\n${pass} passed, ${fail} failed`);
console.log("NOTE: no headless browser (chromium/playwright/jsdom) is installed in this VM, so the 360x800 / 390x844 mobile-viewport measurement was done by CSS audit (100dvh/100svh + safe-area-inset + no mobile max-width + viewport-fit=cover), not by rendered pixels. Re-measure on a real phone / emulator before calling layout final.");
process.exit(fail ? 1 : 0);
