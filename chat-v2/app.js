/* A4CHAND Chat V2 — standalone frontend.
 * Uses the panel session (Bearer a4s_token from localStorage, same as
 * notifications-bell.js). NO separate login. NO open user list: contact
 * only by exact username search.
 * API contract (backend: /api/chat-v2/* + /api/notifications/*):
 *   GET  /api/chat-v2/search?username=          exact match only
 *   GET  /api/chat-v2/conversations             list
 *   GET  /api/chat-v2/conversations/:id/messages
 *   POST /api/chat-v2/conversations/:id/messages {text|kind|...}
 *   POST /api/chat-v2/conversations/:id/read
 *   POST /api/chat-v2/messages/reply {conversationId, text}  (notification Reply)
 *   POST /api/chat-v2/calls {peer, kind}        call invite (+ offer)
 *   GET  /api/chat-v2/calls/:id                 poll for answer
 *   POST /api/chat-v2/heartbeat                 presence (online/last seen)
 *   GET  /api/chat-v2/channels  POST /api/chat-v2/channels/:id/posts
 *   GET  /api/chat-v2/status    POST /api/chat-v2/status
 *   GET  /api/notifications  GET /api/notifications/pending
 *   POST /api/notifications/:id/read  POST /api/notifications/read-all
 * If an endpoint 404s/501s (backend not live yet) the app falls back to a
 * local on-device store and shows "offline mode" — nothing crashes.
 */
(function () {
  "use strict";
  var ADMIN_EMAIL = "aymen4chand@gmail.com";
  var TOKEN_KEYS = ["a4s_token", "token"];
  var POLL_MS = 15000, HEARTBEAT_MS = 20000;
  var STUN = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }] };
  var PANEL_MENU = [
    ["Dashboard", "/dashboard"], ["Chat", "/chat"], ["Channels", "/channels"],
    ["Editors & Updates", "/editors"], ["Slot Generator", "/slots"],
    ["New Slots", "/slots-items"], ["Approved Slots", "/approved-slots"],
    ["Draft Orders", "/draft-orders"], ["Scheduled Orders", "/orders/scheduled"],
    ["Multi-Panel Orders", "/orders/multi-panel"], ["Auto Orders", "/orders/auto"],
    ["Ratio Orders", "/orders/ratio"], ["Custom Orders", "/orders/custom"],
    ["Panels", "/panels"], ["Bot Safety", "/bot-safety"], ["History", "/history"],
    ["Help Center", "/help"], ["Panel Home", "/"]
  ];
  // NOTE: the panel bundle has NO /settings route, so no Settings panel item exists.

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function fmtTime(v) { if (!v) return ""; var d = new Date(v); if (isNaN(d)) return String(v); return pad(d.getHours()) + ":" + pad(d.getMinutes()); }
  function fmtDateTime(v) { if (!v) return ""; var d = new Date(v); if (isNaN(d)) return String(v); return d.getDate() + "/" + (d.getMonth() + 1) + "/" + d.getFullYear() + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()); }
  function fmtLastSeen(v) {
    if (!v) return "last seen unknown";
    var d = new Date(v); if (isNaN(d)) return "last seen " + String(v);
    var diff = Date.now() - d.getTime();
    if (diff < 45000) return "online";
    var s = Math.floor(diff / 1000);
    return "last seen " + d.getDate() + "/" + (d.getMonth() + 1) + "/" + d.getFullYear() + " " +
      pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()) +
      (s < 3600 ? " (" + s + "s ago)" : "");
  }
  function uid() { return "l" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function initials(name) { return (name || "?").trim().charAt(0).toUpperCase(); }

  // ---------- local fallback store ----------
  var LS_KEY = "a4cv2_local_v1";
  var local = { conversations: [], messages: {}, calls: [], status: [], channels: [], outbox: [], notifs: [], groups: [], settings: {}, customEmoji: [], favorites: [] };
  try { var saved = JSON.parse(localStorage.getItem(LS_KEY) || "null"); if (saved) local = Object.assign(local, saved); } catch (e) {}
  function saveLocal() { try { localStorage.setItem(LS_KEY, JSON.stringify(local)); } catch (e) {} }
  if (!local.channels.length) {
    local.channels = [
      { id: "ch1", name: "A4CHAND Announcements", desc: "Official updates from A4CHAND.", followers: 128, posts: [{ id: uid(), text: "Welcome to the A4CHAND channel. New editors and drops land here first.", at: Date.now() - 86400000 }] },
      { id: "ch2", name: "Clip Drops", desc: "New clipping campaigns and songs.", followers: 86, posts: [{ id: uid(), text: "New campaign briefing drops every Friday.", at: Date.now() - 172800000 }] },
      { id: "ch3", name: "Trading Signals", desc: "Paper-trading signal notes.", followers: 54, posts: [] }
    ];
    saveLocal();
  }

  // ---------- auth / api ----------
  function getToken() { try { for (var i = 0; i < TOKEN_KEYS.length; i++) { var t = localStorage.getItem(TOKEN_KEYS[i]); if (t) return t; } } catch (e) {} return null; }
  var apiDown = false; // true once any chat-v2 endpoint 404/501/offline -> local mode
  function api(path, opts) {
    var token = getToken();
    if (!token) return Promise.resolve(null);
    return fetch(path, Object.assign({ credentials: "same-origin" }, opts || {}, {
      headers: Object.assign({ Authorization: "Bearer " + token }, (opts && opts.headers) || {})
    })).then(function (r) {
      if (r.status === 404 || r.status === 501) { apiDown = true; return null; }
      if (!r.ok) return null;
      return r.json().catch(function () { return null; });
    }).catch(function () { apiDown = true; return null; });
  }
  function apiPost(path, body) { return api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) }); }
  function setOfflineNote() { var n = $("backend-note"); if (n) n.classList.toggle("hidden", !apiDown); var d = $("net-dot"); if (d) d.classList.toggle("offline", !navigator.onLine || apiDown); }

  var me = null; // {email, username, name, role}
  var state = { filter: "all", tab: "chats", openConv: null, conversations: [], notifs: [], presence: {}, calls: [], query: "" };
  var seenNotifIds = {}; // id -> true, to detect NEW notifications for system alerts
  var lastConvSig = "";

  // ---------- sheets / modal helpers ----------
  var openSheetEl = null;
  function showSheet(el) { hideSheets(); el.classList.remove("hidden"); openSheetEl = el; }
  function hideSheets() { document.querySelectorAll(".sheet").forEach(function (s) { s.classList.add("hidden"); }); openSheetEl = null; $("modal").classList.add("hidden"); }
  function showModal(title, bodyHtml, okLabel, onOk) {
    $("modal-title").textContent = title; $("modal-body").innerHTML = bodyHtml;
    $("modal-ok").textContent = okLabel || "OK";
    $("modal").classList.remove("hidden");
    $("modal-ok").onclick = function () { $("modal").classList.add("hidden"); if (onOk) onOk(); };
    $("modal-cancel").onclick = function () { $("modal").classList.add("hidden"); };
  }

  // ---------- navigation back to the panel (ONLY way out of Chat V2) ----------
  function goPanel(route) {
    try {
      if (window.top && window.top !== window) { window.top.location.href = route; return; }
    } catch (e) {}
    window.location.href = route === "/" ? "/" : route;
  }
  function buildPanelMenu() {
    var list = $("panel-menu-list"); list.innerHTML = "";
    PANEL_MENU.forEach(function (item) {
      var b = document.createElement("button");
      b.className = "menu-item"; b.type = "button";
      b.innerHTML = esc(item[0]) + '<span class="sub">Open ' + esc(item[1]) + ' in the panel</span>';
      b.addEventListener("click", function () { hideSheets(); goPanel(item[1]); });
      list.appendChild(b);
    });
  }

  // ---------- tabs / views ----------
  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll(".tab").forEach(function (t) { t.classList.toggle("active", t.dataset.tab === tab); });
    ["chats", "updates", "community", "calls"].forEach(function (v) { $("view-" + v).classList.toggle("active", v === tab); });
    $("view-thread").classList.remove("active");
    state.openConv = null;
    if (tab === "calls") renderCalls();
    if (tab === "updates") renderUpdates();
  }
  function switchView(id) {
    ["chats", "updates", "community", "calls"].forEach(function (v) { $("view-" + v).classList.remove("active"); });
    $(id).classList.add("active");
  }

  // ---------- conversations ----------
  function convList() { return state.conversations.length ? state.conversations : local.conversations; }
  function renderChats() {
    var list = $("chat-list"); list.innerHTML = "";
    var q = state.query.trim().toLowerCase();
    var rows = convList().filter(function (c) {
      if (state.filter === "unread" && !(c.unread > 0)) return false;
      if (state.filter === "favorites" && local.favorites.indexOf(c.id) < 0) return false;
      if (state.filter === "groups" && !c.isGroup) return false;
      if (q && (c.name || "").toLowerCase().indexOf(q) < 0 && (c.username || "").toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    $("chat-list-empty").classList.toggle("hidden", rows.length > 0);
    var totalUnread = 0;
    convList().forEach(function (c) { totalUnread += c.unread || 0; });
    var tb = $("tab-badge-chats"); tb.textContent = totalUnread > 99 ? "99+" : String(totalUnread); tb.classList.toggle("hidden", totalUnread === 0);
    rows.forEach(function (c) {
      var row = document.createElement("div"); row.className = "chat-row";
      var online = state.presence[c.username] && state.presence[c.username].online;
      row.innerHTML =
        '<div class="avatar">' + esc(initials(c.name)) + (online ? '<span class="online-dot"></span>' : "") + "</div>" +
        '<div class="chat-meta"><div class="chat-top"><span class="chat-name">' + esc(c.name) +
        (local.favorites.indexOf(c.id) >= 0 ? ' <span class="fav">★</span>' : "") +
        '</span><span class="chat-time">' + esc(fmtTime(c.lastAt)) + "</span></div>" +
        '<div class="chat-prev"><span>' + esc(c.lastPreview || "") + "</span>" +
        ((c.unread > 0) ? '<span class="unread-badge">' + (c.unread > 99 ? "99+" : c.unread) + "</span>" : "") +
        "</div></div>";
      row.addEventListener("click", function () { openChat(c); });
      list.appendChild(row);
    });
  }

  function openChat(c) {
    state.openConv = c;
    switchView("view-thread");
    $("thread-name").textContent = c.name + (c.username ? " @" + c.username : "");
    $("thread-avatar").textContent = initials(c.name);
    updatePresenceLine(c);
    renderThread(c);
    markRead(c);
  }
  function updatePresenceLine(c) {
    var p = state.presence[c.username];
    $("thread-presence").textContent = p ? (p.online ? "online" : fmtLastSeen(p.lastSeen)) : "last seen unknown";
  }
  function msgsOf(convId) { return (local.messages[convId] || []).slice().sort(function (a, b) { return (a.at || 0) - (b.at || 0); }); }
  function renderThread(c) {
    var body = $("thread-body"); body.innerHTML = "";
    msgsOf(c.id).forEach(function (m) { body.appendChild(msgNode(c, m)); });
    body.scrollTop = body.scrollHeight;
  }
  function msgNode(c, m) {
    var d = document.createElement("div");
    d.className = "msg " + (m.mine ? "out" : "in"); d.dataset.mid = m.id;
    var inner = "";
    if (m.kind === "gift") inner = '<span class="gift">' + esc(m.gift || "🎁") + '</span> ' + esc(m.text || "sent a gift");
    else if (m.kind === "voice") inner = "🎙️ Voice message" + (m.seconds ? " (" + m.seconds + "s)" : "");
    else if (m.kind === "image") inner = "🖼️ Photo" + (m.viewOnce ? ' <span class="view-once">(view once)</span>' : "");
    else if (m.kind === "video") inner = "🎥 Video" + (m.viewOnce ? ' <span class="view-once">(view once)</span>' : "") + (m.trim ? " · trimmed " + m.trim + "s" : "") + (m.quality ? " · " + m.quality : "");
    else if (m.kind === "audio") inner = "🎵 Audio" + (m.trim ? " · trimmed " + m.trim + "s" : "");
    else if (m.kind === "location") inner = "📍 " + esc(m.text || "Location");
    else if (m.kind === "contact") inner = "👤 " + esc(m.text || "Contact");
    else if (m.kind === "document") inner = "📄 " + esc(m.text || "Document");
    else inner = esc(m.text || "");
    if (m.deletedForAll) inner = '<span class="view-once">This message was deleted</span>';
    d.innerHTML = inner + (m.edited ? ' <span class="edited">(edited)</span>' : "") +
      '<span class="msg-time">' + esc(fmtTime(m.at)) + (m.mine ? (m.read ? ' <span class="ticks">✓✓</span>' : ' <span class="ticks sent">✓✓</span>') : "") + "</span>";
    attachLongPress(d, c, m);
    return d;
  }
  function attachLongPress(node, c, m) {
    var timer = null;
    node.addEventListener("contextmenu", function (ev) { ev.preventDefault(); openMsgMenu(c, m); });
    node.addEventListener("touchstart", function () { timer = setTimeout(function () { openMsgMenu(c, m); }, 550); }, { passive: true });
    ["touchend", "touchmove", "touchcancel"].forEach(function (ev) { node.addEventListener(ev, function () { clearTimeout(timer); }, { passive: true }); });
  }
  var msgMenuTarget = null;
  function openMsgMenu(c, m) {
    msgMenuTarget = { conv: c, msg: m };
    showSheet($("msg-menu"));
  }
  function handleMsgAction(act) {
    hideSheets();
    if (!msgMenuTarget) return;
    var c = msgMenuTarget.conv, m = msgMenuTarget.msg, list = local.messages[c.id] || [];
    if (act === "close") return;
    if (act === "delete-me") { local.messages[c.id] = list.filter(function (x) { return x.id !== m.id; }); saveLocal(); renderThread(c); }
    else if (act === "delete-all") {
      m.deletedForAll = true; m.text = ""; saveLocal(); renderThread(c);
      apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/messages/" + encodeURIComponent(m.id) + "/delete", { forEveryone: true });
    } else if (act === "edit") {
      showModal("Edit message", '<input id="edit-text" type="text" value="' + esc(m.text || "") + '" />', "Save", function () {
        var v = $("edit-text").value.trim(); if (!v) return;
        m.text = v; m.edited = true; saveLocal(); renderThread(c);
        apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/messages/" + encodeURIComponent(m.id) + "/edit", { text: v });
      });
      setTimeout(function () { var i = $("edit-text"); if (i) i.focus(); }, 50);
    }
  }

  function markRead(c) {
    if (!c.unread) { renderChats(); return; }
    c.unread = 0; saveLocal(); renderChats();
    apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/read", {});
  }

  // ---------- exact-username search (NO suggestions, NO open list) ----------
  function searchUser() {
    var input = $("contact-search-input");
    var name = input.value.trim();
    var box = $("contact-search-result");
    if (!name) { box.classList.add("hidden"); return; }
    box.classList.remove("hidden");
    box.innerHTML = '<span class="hint">Searching…</span>';
    api("/api/chat-v2/search?username=" + encodeURIComponent(name)).then(function (j) {
      var user = j && (j.user || j);
      if (j && user && (user.username || user.name) && String(user.username || user.name).toLowerCase() === name.toLowerCase()) {
        box.innerHTML = "";
        var row = document.createElement("div"); row.className = "found";
        row.innerHTML = '<div class="avatar">' + esc(initials(user.name || user.username)) + '</div><div><strong>' + esc(user.name || user.username) + '</strong><br /><span class="hint">@' + esc(user.username || "") + '</span></div>';
        row.addEventListener("click", function () { startChatWith(user); box.classList.add("hidden"); input.value = ""; });
        box.appendChild(row);
      } else {
        // Local fallback: only an exact username already in local store counts.
        var hit = local.conversations.find(function (c) { return (c.username || "").toLowerCase() === name.toLowerCase(); });
        if (hit) { box.classList.add("hidden"); openChat(hit); input.value = ""; return; }
        box.innerHTML = '<span class="notfound">user not found</span>';
      }
    });
  }
  function startChatWith(user) {
    var username = user.username || user.name;
    var found = local.conversations.find(function (c) { return (c.username || "").toLowerCase() === String(username).toLowerCase(); });
    if (found) { openChat(found); return; }
    var c = { id: user.id || ("u_" + username), username: username, name: user.name || username, unread: 0, lastPreview: "", lastAt: Date.now(), isGroup: false };
    local.conversations.unshift(c); local.messages[c.id] = local.messages[c.id] || [];
    state.conversations = local.conversations; saveLocal(); renderChats(); openChat(c);
  }

  // ---------- send message / outbox (net-off queue) ----------
  function queueOrSend(c, msg) {
    (local.messages[c.id] = local.messages[c.id] || []).push(msg);
    c.lastPreview = msg.kind === "text" ? msg.text : ("[" + msg.kind + "]");
    c.lastAt = msg.at; saveLocal(); renderThread(c); renderChats();
    if (!navigator.onLine || apiDown) { local.outbox.push({ convId: c.id, msg: msg }); saveLocal(); return; }
    apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/messages", {
      text: msg.text, kind: msg.kind, gift: msg.gift, viewOnce: msg.viewOnce,
      trimSeconds: msg.trim, quality: msg.quality, seconds: msg.seconds
    }).then(function (j) { if (!j) { local.outbox.push({ convId: c.id, msg: msg }); saveLocal(); } });
  }
  function flushOutbox() {
    if (!local.outbox.length || !navigator.onLine || apiDown) return;
    var items = local.outbox.splice(0); saveLocal();
    items.forEach(function (it) {
      apiPost("/api/chat-v2/conversations/" + encodeURIComponent(it.convId) + "/messages", { text: it.msg.text, kind: it.msg.kind, gift: it.msg.gift, viewOnce: it.msg.viewOnce, trimSeconds: it.msg.trim, quality: it.msg.quality, seconds: it.msg.seconds });
    });
  }
  function sendText() {
    var c = state.openConv; if (!c) return;
    var inp = $("composer-input"); var text = inp.value.trim(); if (!text) return;
    inp.value = "";
    queueOrSend(c, { id: uid(), mine: true, kind: "text", text: text, at: Date.now(), read: false, viewOnce: $("opt-view-once").checked });
    $("opt-view-once").checked = false;
  }

  // ---------- polling: notifications + conversations (15s) ----------
  function pollAll() {
    if (!me) return;
    api("/api/notifications").then(function (j) {
      if (j) { state.notifs = j.notifications || []; renderBell(); checkNewNotifs(state.notifs); }
    });
    api("/api/notifications/pending").then(function (j) {
      if (j && Array.isArray(j.pending)) { checkNewNotifs(j.pending.map(function (p) { return { id: "p" + (p.id || p.refId || uid()), title: p.title || "New message", body: p.body || "", actorName: p.actorName || "", createdAt: p.createdAt || Date.now(), section: p.section || "chat-v2", refId: p.refId || null }; })); }
    });
    api("/api/chat-v2/conversations").then(function (j) {
      if (j && Array.isArray(j.conversations)) {
        state.conversations = j.conversations;
        var sig = JSON.stringify(j.conversations.map(function (c) { return [c.id, c.unread, c.lastPreview]; }));
        if (sig !== lastConvSig) { lastConvSig = sig; renderChats(); if (state.openConv) { var cur = j.conversations.find(function (x) { return x.id === state.openConv.id; }); if (cur) renderThread(cur); } }
      }
    });
    api("/api/chat-v2/heartbeat", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).then(function (j) {
      if (j && j.presence) { state.presence = j.presence; if (state.openConv) updatePresenceLine(state.openConv); renderChats(); }
    });
    setOfflineNote();
  }
  // New items -> SYSTEM notification via the service worker when backgrounded/closed-tab.
  function checkNewNotifs(items) {
    var fresh = [];
    items.forEach(function (n) {
      var key = String(n.id);
      if (!seenNotifIds[key]) { seenNotifIds[key] = true; if (!n.isRead) fresh.push(n); }
    });
    if (!fresh.length) return;
    renderBell();
    if (document.hidden) fresh.forEach(function (n) { notifySystem(n); });
  }
  function notifySystem(n) {
    var payload = { type: "notify", title: n.actorName ? n.actorName : (n.title || "A4CHAND Chat V2"), body: n.body || n.title || "New message", tag: "a4cv2-" + String(n.id), conversationId: n.refId || n.conversationId || null, url: "./index.html" };
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage(payload);
    } catch (e) {}
    // Fallback: page-level Notification (works while the tab is alive).
    try {
      if ("Notification" in window && Notification.permission === "granted" && !navigator.serviceWorker.controller) {
        new Notification(payload.title, { body: payload.body, tag: payload.tag });
      }
    } catch (e) {}
  }

  // ---------- bell / notifications list ----------
  function renderBell() {
    var unread = state.notifs.filter(function (n) { return !n.isRead; }).length;
    var b = $("bell-badge"); b.textContent = unread > 99 ? "99+" : String(unread); b.classList.toggle("hidden", unread === 0);
    var list = $("notify-list"); list.innerHTML = "";
    $("notify-empty").classList.toggle("hidden", state.notifs.length > 0);
    state.notifs.slice(0, 30).forEach(function (n) {
      var row = document.createElement("div"); row.className = "notify-row" + (n.isRead ? "" : " unread");
      row.innerHTML = '<div class="avatar">' + esc(initials(n.actorName || n.title)) + '</div>' +
        '<div class="n-body"><div class="n-title">' + esc((n.actorName ? n.actorName + " — " : "") + (n.title || n.kind || "Notification")) + '</div>' +
        (n.body ? '<div class="n-prev">' + esc(n.body) + '</div>' : "") + "</div>" +
        '<div class="n-time">' + esc(fmtTime(n.createdAt)) + "</div>";
      row.addEventListener("click", function () {
        hideSheets();
        if (!n.isRead) apiPost("/api/notifications/" + encodeURIComponent(n.id) + "/read", {});
        if (n.refId) { var c = convList().find(function (x) { return String(x.id) === String(n.refId); }); if (c) { switchTab("chats"); openChat(c); } }
      });
      list.appendChild(row);
    });
  }

  // ---------- calls (WebRTC, public STUN) ----------
  var pc = null, localStream = null, activeCall = null, callTimer = null;
  function renderCalls() {
    var list = $("call-list"); list.innerHTML = "";
    var calls = state.calls.length ? state.calls : local.calls;
    $("call-list-empty").classList.toggle("hidden", calls.length > 0);
    var missed = calls.filter(function (x) { return x.status === "missed"; }).length;
    var tb = $("tab-badge-calls"); tb.textContent = missed > 99 ? "99+" : String(missed); tb.classList.toggle("hidden", missed === 0);
    calls.slice().reverse().forEach(function (cl) {
      var row = document.createElement("div"); row.className = "call-row";
      row.innerHTML = '<div class="avatar">' + esc(initials(cl.peer)) + '</div>' +
        '<div class="chat-meta"><div class="chat-top"><span class="chat-name">' + esc(cl.peer) + '</span>' +
        '<span class="call-when">' + esc(fmtDateTime(cl.at)) + "</span></div>" +
        '<div class="chat-prev"><span class="' + (cl.status === "missed" ? "missed" : "answered") + '">' +
        (cl.status === "missed" ? "✕ Missed " : "✓ Answered ") + esc(cl.kind || "voice") + " call</span>" +
        '<span>' + (cl.duration ? Math.floor(cl.duration / 60) + ":" + pad(cl.duration % 60) : "") + "</span></div></div>";
      list.appendChild(row);
    });
  }
  function logCall(peer, kind, status, duration) {
    var rec = { id: uid(), peer: peer, kind: kind, status: status, at: Date.now(), duration: duration || 0 };
    local.calls.push(rec); state.calls = local.calls; saveLocal(); renderCalls();
    return rec;
  }
  function startCall(peerName, kind) {
    if (!peerName) { showModal("New call", '<p class="hint">Search an exact username first, then call from their chat.</p>', "OK"); return; }
    var overlay = $("call-overlay"); overlay.classList.remove("hidden");
    $("call-avatar").textContent = initials(peerName);
    $("call-name").textContent = peerName;
    $("call-state").textContent = kind === "video" ? "Video calling…" : "Calling…";
    $("call-accept").classList.add("hidden"); $("call-decline").classList.add("hidden"); $("call-end").classList.remove("hidden");
    $("call-remote-video").classList.add("hidden"); $("call-local-video").classList.add("hidden");
    var started = Date.now();
    activeCall = { peer: peerName, kind: kind, started: started, id: null, answered: false };
    // 1) Invite via the backend (it relays the offer / rings the peer).
    var invite = apiPost("/api/chat-v2/calls", { peer: peerName, kind: kind }).then(function (j) { return j && (j.callId || j.id); });
    // 2) Local media + offer (best effort; needs the backend answer relay to connect).
    var media = (navigator.mediaDevices && navigator.mediaDevices.getUserMedia ?
      navigator.mediaDevices.getUserMedia({ audio: true, video: kind === "video" }) : Promise.reject(new Error("no media")))
      .then(function (stream) {
        localStream = stream;
        if (kind === "video") { var lv = $("call-local-video"); lv.srcObject = stream; lv.classList.remove("hidden"); }
        pc = new RTCPeerConnection(STUN);
        stream.getTracks().forEach(function (t) { pc.addTrack(t, stream); });
        pc.ontrack = function (ev) { var rv = $("call-remote-video"); rv.srcObject = ev.streams[0]; rv.classList.remove("hidden"); };
        return pc.createOffer().then(function (offer) { return pc.setLocalDescription(offer).then(function () { return offer; }); });
      }).catch(function () { return null; });
    Promise.all([invite, media]).then(function (res) {
      if (!activeCall) return;
      activeCall.id = res[0] || null;
      if (res[1] && activeCall.id) apiPost("/api/chat-v2/calls/" + encodeURIComponent(activeCall.id) + "/offer", { sdp: res[1].sdp, type: res[1].type });
      // Poll for the peer's answer (30s ring window).
      var tries = 0;
      callTimer = setInterval(function () {
        if (!activeCall) { clearInterval(callTimer); return; }
        tries++;
        if (tries > 15) { clearInterval(callTimer); endCall(true); return; }
        if (!activeCall.id) return;
        api("/api/chat-v2/calls/" + encodeURIComponent(activeCall.id)).then(function (j) {
          if (!j || !activeCall) return;
          if (j.status === "answered" && j.answer && pc) {
            activeCall.answered = true; clearInterval(callTimer);
            pc.setRemoteDescription(new RTCSessionDescription(j.answer)).catch(function () {});
            $("call-state").textContent = "Connected";
          } else if (j.status === "declined" || j.status === "missed") { clearInterval(callTimer); endCall(true); }
        });
      }, 2000);
    });
  }
  function endCall(missed) {
    if (callTimer) clearInterval(callTimer); callTimer = null;
    if (pc) { try { pc.close(); } catch (e) {} pc = null; }
    if (localStream) { localStream.getTracks().forEach(function (t) { t.stop(); }); localStream = null; }
    if (activeCall) {
      var dur = activeCall.answered ? Math.floor((Date.now() - activeCall.started) / 1000) : 0;
      logCall(activeCall.peer, activeCall.kind, activeCall.answered ? "answered" : (missed ? "missed" : "answered"), dur);
      if (activeCall.id) apiPost("/api/chat-v2/calls/" + encodeURIComponent(activeCall.id) + "/end", { status: activeCall.answered ? "answered" : "missed", duration: dur });
      activeCall = null;
    }
    $("call-overlay").classList.add("hidden");
  }

  // ---------- updates: status (24h) + channels ----------
  function renderUpdates() {
    var now = Date.now();
    var list = $("status-list"); list.innerHTML = "";
    var live = local.status.filter(function (s) { return now - s.at < 86400000; });
    live.forEach(function (s) {
      var d = document.createElement("div"); d.className = "status-item" + (s.seen ? " seen" : "");
      d.innerHTML = '<div class="avatar">' + esc(initials(s.name)) + '</div><div class="status-meta"><strong>' + esc(s.name) + '</strong><span>' + esc(fmtTime(s.at)) + "</span></div>";
      d.addEventListener("click", function () { s.seen = true; saveLocal(); showModal(s.name + " — status", "<p>" + esc(s.text || "") + "</p><p class='hint'>Posted " + esc(fmtDateTime(s.at)) + " · disappears after 24h.</p>", "Close"); renderUpdates(); });
      list.appendChild(d);
    });
    var isAdmin = me && me.email && me.email.toLowerCase() === ADMIN_EMAIL;
    $("channel-admin-box").classList.toggle("hidden", !isAdmin);
    renderChannels(false);
  }
  function renderChannels(showAll) {
    var wrap = $("channel-list"); wrap.innerHTML = "";
    var chans = local.channels.slice(0, showAll ? 99 : 3);
    chans.forEach(function (ch) { wrap.appendChild(channelNode(ch)); });
    $("channel-all").classList.toggle("hidden", !showAll);
    $("channels-view-more").textContent = showAll ? "Show less" : "View more";
  }
  function channelNode(ch) {
    var d = document.createElement("div"); d.className = "channel-row";
    var last = ch.posts[ch.posts.length - 1];
    d.innerHTML = "<h3>" + esc(ch.name) + "</h3><p>" + esc(ch.desc || "") + "</p>" +
      (last ? "<p>“" + esc(last.text) + "”</p>" : "<p class='hint'>No posts yet.</p>") +
      '<div class="ch-meta">' + esc(String(ch.followers || 0)) + " followers · " + esc(ch.posts.length) + " posts · read-only for members</div>";
    return d;
  }
  function postToChannel() {
    var text = $("channel-post-text").value.trim(); if (!text) return;
    var ch = local.channels[0];
    apiPost("/api/chat-v2/channels/" + encodeURIComponent(ch.id) + "/posts", { text: text }).then(function (j) {
      if (j === null && !apiDown) { /* server answered non-OK (e.g. 403 non-admin) */ showModal("Channel post", "<p>Could not post — the server refused (admin only).</p>", "OK"); return; }
      ch.posts.push({ id: uid(), text: text, at: Date.now() }); saveLocal();
      $("channel-post-text").value = ""; renderChannels(false);
    });
  }

  // ---------- emoji picker + custom keyboard emoji ----------
  var EMOJIS = "😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😗 😙 😚 😋 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 🥸 😎 🤓 🧐 😕 😟 🙁 ☹️ 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 ☠️ 💩 🤡 👹 👺 👻 👽 👾 🤖 😺 😸 😹 😻 😼 😽 🙀 😿 😾 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 💯 💥 💫 💦 💨 👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👋 🤏 💪 🙏 ✍️ 👏 🙌 👐 🤲 🤝 💅 👊 ✊ 🤛 🤜 🎉 🎊 🎁 🎂 ⚽ 🏀 🏈 ⚾ 🎾 🏐 🏉 🎱 🏓 🏸 🥅 🏆 🥇 🥈 🥉 🚀 ✈️ 🚗 🏠 🌙 ⭐ 🔥 💧 🌈 ☀️ 🌧️ ⛄ 🎄 🎃".split(" ");
  var GIFTS = [["🎁", "Gift box"], ["🌹", "Rose"], ["💎", "Diamond"], ["👑", "Crown"], ["🍫", "Chocolate"], ["☕", "Coffee"], ["🎂", "Cake"], ["💐", "Bouquet"], ["🧸", "Teddy"], ["⭐", "Star"], ["🔥", "Fire"], ["🚀", "Rocket"]];
  function buildEmoji() {
    var grid = $("emoji-grid"); grid.innerHTML = "";
    EMOJIS.forEach(function (e) {
      var s = document.createElement("span"); s.textContent = e;
      s.addEventListener("click", function () { insertEmoji(e); });
      s.addEventListener("contextmenu", function (ev) { ev.preventDefault(); addCustomEmoji(e); });
      grid.appendChild(s);
    });
    renderKeyboardEmoji();
  }
  function renderKeyboardEmoji() {
    var kb = $("emoji-keyboard"); kb.innerHTML = "";
    var set = ["😀", "😂", "❤️", "👍", "🙏", "🔥"].concat(local.customEmoji || []);
    set.forEach(function (e) {
      var s = document.createElement("span"); s.textContent = e;
      s.addEventListener("click", function () { insertEmoji(e); });
      kb.appendChild(s);
    });
    kb.classList.remove("hidden");
  }
  function addCustomEmoji(e) {
    if ((local.customEmoji || []).indexOf(e) < 0) { local.customEmoji.push(e); saveLocal(); renderKeyboardEmoji(); }
  }
  function insertEmoji(e) {
    var inp = $("composer-input"); inp.value += e; inp.focus();
    if (!$("emoji-sheet").classList.contains("hidden")) hideSheets();
  }

  // ---------- attach / media options / voice ----------
  var mediaRecorder = null, voiceChunks = [], voiceStart = 0, voiceTimer = null;
  function openAttach() { showSheet($("attach-sheet")); }
  function handleAttach(kind) {
    hideSheets();
    var c = state.openConv; if (!c) { showModal("Attach", "<p>Open a chat first, then attach.</p>", "OK"); return; }
    var trim = Number($("opt-trim").value || 0);
    // HD checkbox + quality select agree: HD only when both say HD.
    var quality = ($("opt-quality").value === "hd" && $("opt-hd").checked) ? "HD" : "lower pixels";
    if (kind === "location") { queueOrSend(c, { id: uid(), mine: true, kind: "location", text: "Shared location", at: Date.now(), read: false }); return; }
    if (kind === "contact") {
      showModal("Share contact", '<input id="contact-name" type="text" placeholder="Contact name / username" />', "Send", function () {
        var v = $("contact-name").value.trim(); if (v) queueOrSend(c, { id: uid(), mine: true, kind: "contact", text: v, at: Date.now(), read: false });
      });
      return;
    }
    var fi = $("file-input");
    fi.accept = kind === "gallery" ? "image/*,video/*" : kind === "camera" ? "image/*,video/*" : kind === "document" ? "*/*" : "audio/*";
    if (kind === "camera") fi.setAttribute("capture", "environment"); else fi.removeAttribute("capture");
    fi.onchange = function () {
      var f = fi.files && fi.files[0]; if (!f) return;
      var isVideo = /video/i.test(f.type), isAudio = /audio/i.test(f.type);
      queueOrSend(c, { id: uid(), mine: true, kind: isVideo ? "video" : isAudio ? "audio" : "image", text: f.name, at: Date.now(), read: false, viewOnce: $("opt-view-once").checked, trim: trim || undefined, quality: quality });
      fi.value = "";
    };
    fi.click();
  }
  function toggleVoice() {
    var c = state.openConv;
    if (mediaRecorder && mediaRecorder.state === "recording") {
      mediaRecorder.stop(); return;
    }
    if (!c) { showModal("Voice message", "<p>Open a chat first.</p>", "OK"); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) { showModal("Voice message", "<p>Voice recording is not supported in this browser.</p>", "OK"); return; }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      voiceChunks = []; voiceStart = Date.now();
      mediaRecorder = new MediaRecorder(stream);
      mediaRecorder.ondataavailable = function (e) { if (e.data.size) voiceChunks.push(e.data); };
      mediaRecorder.onstop = function () {
        stream.getTracks().forEach(function (t) { t.stop(); });
        $("btn-voice").classList.remove("recording");
        var secs = Math.max(1, Math.round((Date.now() - voiceStart) / 1000));
        queueOrSend(c, { id: uid(), mine: true, kind: "voice", text: "", seconds: secs, at: Date.now(), read: false });
        mediaRecorder = null;
      };
      mediaRecorder.start();
      $("btn-voice").classList.add("recording");
      showModal("Recording…", "<p>Tap OK to stop and send the voice message.</p>", "Stop & send", function () { if (mediaRecorder && mediaRecorder.state === "recording") mediaRecorder.stop(); });
    }).catch(function () { showModal("Voice message", "<p>Microphone permission was denied.</p>", "OK"); });
  }

  // ---------- groups ----------
  function newGroupFlow() {
    hideSheets();
    showModal("New Group", '<input id="group-name" type="text" placeholder="Group name" /><input id="group-user" type="text" placeholder="Add user by exact username" style="margin-top:8px" /><p class="hint">Add one user now — more can be added later by exact username.</p>', "Create", function () {
      var name = $("group-name").value.trim(); if (!name) return;
      var uname = $("group-user").value.trim();
      var done = function (memberName) {
        var c = { id: "g_" + uid(), username: "", name: name, unread: 0, lastPreview: memberName ? memberName + " added" : "Group created", lastAt: Date.now(), isGroup: true };
        local.conversations.unshift(c); local.messages[c.id] = []; local.groups.push(c.id);
        state.conversations = local.conversations; saveLocal(); renderChats(); switchTab("chats"); openChat(c);
      };
      if (!uname) { done(""); return; }
      api("/api/chat-v2/search?username=" + encodeURIComponent(uname)).then(function (j) {
        var u = j && (j.user || j);
        if (u && String(u.username || u.name || "").toLowerCase() === uname.toLowerCase()) done(u.name || u.username);
        else showModal("New Group", "<p>user not found — group was not created. Check the exact username.</p>", "OK");
      });
    });
  }

  // ---------- settings ----------
  function openSettings() {
    hideSheets();
    $("set-name").value = (me && me.name) || local.settings.name || "";
    $("set-username").value = (me && me.username) || local.settings.username || "";
    $("set-banner").value = local.settings.banner || "";
    $("settings-note").textContent = "";
    showSheet($("settings-sheet"));
  }
  function saveSettings() {
    var data = { name: $("set-name").value.trim(), username: $("set-username").value.trim(), banner: $("set-banner").value.trim() };
    var dpFile = $("set-dp").files && $("set-dp").files[0];
    if (dpFile) { var r = new FileReader(); r.onload = function () { local.settings.dp = r.result; saveLocal(); }; r.readAsDataURL(dpFile); }
    local.settings = Object.assign(local.settings || {}, data); saveLocal();
    // Try the panel profile endpoints if they exist; otherwise local-only + note.
    var tried = apiPost("/api/auth/profile", data).then(function (j) { return !!j; });
    tried.then(function (ok) {
      if (ok) { $("settings-note").textContent = "Saved to your panel profile."; return; }
      return api("/api/auth/me", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(function (j2) {
        $("settings-note").textContent = j2 ? "Saved to your panel profile." : "Saved on this device only — no panel profile endpoint answered, so banner/DP/name change is local to this device.";
      });
    });
  }

  // ---------- service worker: SYSTEM notifications when backgrounded/closed-tab ----------
  function registerSW() {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("./sw.js").then(function (reg) {
      // Best-effort background polling while the PWA/browser is alive.
      try {
        if ("periodicSync" in reg) reg.periodicSync.register("chat-v2-poll", { minInterval: 15 * 60 * 1000 }).catch(function () {});
      } catch (e) {}
      try { if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(function () {}); } catch (e) {}
    }).catch(function () {});
    // Ask the SW for any queued notification it stored while we were away.
    try { if (navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({ type: "get-pending" }); } catch (e) {}
  }
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", function (ev) {
      var d = ev.data || {};
      if (d.type === "pending" && Array.isArray(d.items)) checkNewNotifs(d.items);
    });
  }

  // ---------- init ----------
  function boot() {
    buildPanelMenu(); buildEmoji();
    // Gift grid
    var gg = $("gift-grid");
    GIFTS.forEach(function (g) {
      var b = document.createElement("button"); b.type = "button";
      b.innerHTML = g[0] + "<span>" + esc(g[1]) + "</span>";
      b.addEventListener("click", function () {
        hideSheets(); var c = state.openConv; if (!c) { showModal("Gift", "<p>Open a chat first.</p>", "OK"); return; }
        queueOrSend(c, { id: uid(), mine: true, kind: "gift", gift: g[0], text: "sent a " + g[1], at: Date.now(), read: false });
      });
      gg.appendChild(b);
    });
    // Tabs
    document.querySelectorAll(".tab").forEach(function (t) { t.addEventListener("click", function () { switchTab(t.dataset.tab); }); });
    // Filters
    document.querySelectorAll(".chip").forEach(function (ch) {
      ch.addEventListener("click", function () {
        document.querySelectorAll(".chip").forEach(function (x) { x.classList.remove("active"); });
        ch.classList.add("active"); state.filter = ch.dataset.filter; renderChats();
      });
    });
    // Header search
    $("btn-bell").addEventListener("click", function () { renderBell(); showSheet($("notify-sheet")); });
    $("btn-camera").addEventListener("click", function () { switchTab("calls"); showModal("New call", "<p>Search an exact username first, then call from their chat.</p>", "OK"); });
    $("btn-menu").addEventListener("click", function () { showSheet($("menu-sheet")); });
    $("notify-read-all").addEventListener("click", function () {
      apiPost("/api/notifications/read-all", {}).then(function () { state.notifs.forEach(function (n) { n.isRead = true; }); renderBell(); });
    });
    document.querySelectorAll("#menu-sheet [data-act]").forEach(function (b) {
      b.addEventListener("click", function () {
        var act = b.dataset.act;
        if (act === "new-group") newGroupFlow();
        else if (act === "link-devices") showModal("Link Devices", "<p>Coming Soon — device linking is not available yet.</p>", "OK");
        else if (act === "read-all") { hideSheets(); apiPost("/api/notifications/read-all", {}).then(function () { state.notifs.forEach(function (n) { n.isRead = true; }); convList().forEach(function (c) { c.unread = 0; }); saveLocal(); renderChats(); renderBell(); }); }
        else if (act === "settings") openSettings();
      });
    });
    // Contact search
    $("contact-search-btn").addEventListener("click", searchUser);
    $("contact-search-input").addEventListener("keydown", function (e) { if (e.key === "Enter") searchUser(); });
    // Thread
    $("thread-back").addEventListener("click", function () { state.openConv = null; switchTab("chats"); renderChats(); });
    $("btn-send").addEventListener("click", sendText);
    $("composer-input").addEventListener("keydown", function (e) { if (e.key === "Enter") sendText(); });
    $("btn-emoji").addEventListener("click", function () { showSheet($("emoji-sheet")); });
    $("btn-attach").addEventListener("click", openAttach);
    $("btn-camera-send").addEventListener("click", function () { handleAttach("camera"); });
    $("btn-voice").addEventListener("click", toggleVoice);
    document.querySelectorAll("#attach-sheet [data-attach]").forEach(function (b) { b.addEventListener("click", function () { handleAttach(b.dataset.attach); }); });
    document.querySelectorAll("#msg-menu [data-msg-act]").forEach(function (b) { b.addEventListener("click", function () { handleMsgAction(b.dataset.msgAct); }); });
    // Calls in thread
    $("thread-voice-call").addEventListener("click", function () { if (state.openConv) startCall(state.openConv.name, "voice"); });
    $("thread-video-call").addEventListener("click", function () { if (state.openConv) startCall(state.openConv.name, "video"); });
    $("call-end").addEventListener("click", function () { endCall(false); });
    $("call-decline").addEventListener("click", function () { endCall(true); });
    // Updates / channels
    $("my-status").addEventListener("click", function () {
      showModal("Post status", '<input id="status-text" type="text" placeholder="What\'s on your mind?" /><p class="hint">Disappears after 24 hours.</p>', "Post", function () {
        var v = $("status-text").value.trim(); if (!v) return;
        local.status.unshift({ id: uid(), name: (me && me.name) || "Me", text: v, at: Date.now(), seen: false }); saveLocal();
        apiPost("/api/chat-v2/status", { text: v }); renderUpdates();
      });
    });
    $("channels-view-more").addEventListener("click", function () {
      var showingAll = $("channels-view-more").textContent === "Show less";
      renderChannels(!showingAll);
    });
    $("channel-post-btn").addEventListener("click", postToChannel);
    // Settings
    $("settings-save").addEventListener("click", saveSettings);
    // Header search toggle (search icon lives in the contact area; use bell-adjacent long-press? keep simple: tapping brand toggles)
    $("gate-login-btn").addEventListener("click", function () { goPanel("/login"); });
    // Network changes: net-off queue flushes automatically on net-on.
    window.addEventListener("online", function () { apiDown = false; setOfflineNote(); flushOutbox(); pollAll(); });
    window.addEventListener("offline", function () { setOfflineNote(); });
    document.addEventListener("visibilitychange", function () { if (!document.hidden) { flushOutbox(); pollAll(); } });
    // Deep link: panel Channels entry opens /chat-v2/index.html?view=channels
    var params = new URLSearchParams(window.location.search || "");
    var view = params.get("view");

    // Auth gate
    if (!getToken()) { $("login-gate").classList.remove("hidden"); return; }
    api("/api/auth/me").then(function (j) {
      if (!j || (!j.email && !j.user)) { $("login-gate").classList.remove("hidden"); return; }
      me = j.user || j;
      me.username = me.username || (me.email ? me.email.split("@")[0] : "");
      $("main").classList.remove("hidden");
      state.conversations = local.conversations;
      renderChats(); renderCalls(); renderUpdates(); renderBell();
      registerSW();
      pollAll(); flushOutbox();
      setInterval(pollAll, POLL_MS);
      setInterval(function () { api("/api/chat-v2/heartbeat", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); }, HEARTBEAT_MS);
      if (view === "channels") switchTab("updates");
      // If the SW stored notifications while we were away, show them now.
      if (navigator.serviceWorker && navigator.serviceWorker.controller) {
        try { navigator.serviceWorker.controller.postMessage({ type: "get-pending" }); } catch (e) {}
      }
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
