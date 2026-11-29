/* A4CHAND Chat V2 — standalone frontend (rewrite).
 * Uses the panel session (Bearer a4s_token from localStorage). NO separate
 * login. NO open user list: contact only by exact username or email search.
 *
 * BACKEND CONTRACT (api-server /api/chat-v2/* + /api/notifications/*):
 *   GET  /api/chat-v2/me                                  -> {id,username,name,email,isMainAdmin}
 *   GET  /api/chat-v2/search?username=|q=|email=          -> {user:{id,username,name,email}|null}
 *   POST /api/chat-v2/conversations {username}            -> 201 DM (200 existing); {type:"group",title,usernames,bio,dpUrl} -> 201
 *   GET  /api/chat-v2/conversations                       -> BARE ARRAY of shaped conversations
 *   GET  /api/chat-v2/conversations/:id/messages          -> {messages:[{id,conversationId,senderId,senderName,body,mediaType,mediaUrl,viewOnce,viewedOnce,durationSec,status:"sent"|"delivered"|"read",edited,editedAt,replyTo,createdAt}],hasMore}
 *   POST /api/chat-v2/conversations/:id/messages {body,mediaType?,mediaUrl?,viewOnce?,durationSec?,replyTo?} -> 201
 *   POST /api/chat-v2/messages/reply {conversationId,notificationId?,body} -> 201
 *   PATCH /api/chat-v2/messages/:id {body}                (edit own, <=15 min)
 *   POST /api/chat-v2/messages/:id/delete {mode:"for-me"|"for-everyone"}
 *   POST /api/chat-v2/conversations/:id/read
 *   POST /api/chat-v2/conversations/:id/favorite {favorite?} (toggle)
 *   POST /api/chat-v2/conversations/:id/pin {pinned?} (toggle)
 *   DELETE /api/chat-v2/conversations/:id                (delete/leave for me)
 *   PATCH /api/chat-v2/conversations/:id {title?,bio?,dpUrl?} (group edit)
 *   GET  /api/chat-v2/unread                             -> {conversations,totalUnread}
 *   GET  /api/chat-v2/status; POST /api/chat-v2/status {caption?,mediaUrl?} (caption-only)
 *   GET  /api/chat-v2/calls; POST /api/chat-v2/calls {conversationId,kind:"audio"|"video"} -> 201 {id,status,ringing}
 *   PATCH /api/chat-v2/calls/:id {status:"answered"|"declined"|"missed"}
 *   GET  /api/chat-v2/calls/incoming -> ringing calls for me (callee)
 *   GET  /api/chat-v2/calls/:id/signal -> {offer,answer,ice,status,ringing}
 *   POST /api/chat-v2/calls/:id/offer {sdp} (caller); POST .../answer {sdp} (callee)
 *   POST /api/chat-v2/calls/:id/ice {candidate}
 *   POST /api/chat-v2/upload (multipart file) -> 201 {url}; GET /api/chat-v2/media/:file
 *   POST /api/chat-v2/profile {name?,username?,dpUrl?} -> saved panel user (name IS username; dpUrl -> avatar_url)
 *   POST /api/chat-v2/presence/offline -> {ok,isOnline:false,lastSeen} (pagehide, keepalive)
 *   GET  /api/chat-v2/channels; GET /api/chat-v2/channels/:id/messages; POST /api/chat-v2/channels/:id/messages {body,...} (main admin only)
 *   GET  /api/chat-v2/presence/:userId -> {userId,lastSeen,isOnline}
 *   POST /api/chat-v2/presence/heartbeat -> {ok,isOnline:true,lastSeen}
 *   POST /api/chat-v2/push/subscribe {fcmToken,platform?}
 *   GET  /api/chat-v2/contacts -> [{peerId,username,name,email,customName}]
 *   POST /api/chat-v2/contacts/:peerId {name}            (rename; empty clears)
 *   POST /api/chat-v2/block {userId}; POST /api/chat-v2/unblock {userId}; GET /api/chat-v2/blocked
 *   GET  /api/notifications; GET /api/notifications/pending
 *   POST /api/notifications/:id/read; POST /api/notifications/read-all
 *   GET  /api/auth/me for the login gate.
 *
 * Rules this frontend follows:
 *  - Server is the source of truth for chats/messages. localStorage holds
 *    ONLY a net-off outbox, keyed PER USER (key includes the logged-in user
 *    id; if the stored owner differs, the old outbox is wiped).
 *  - A 404 on ONE endpoint never flips the whole app offline — only that
 *    feature is marked unavailable. 401 shows the login gate.
 *  - Ticks come from server message.status only: sent = single grey tick,
 *    delivered = double grey ticks, read = double BLUE ticks.
 */
(function () {
  "use strict";
  var ADMIN_EMAIL = "aymen4chand@gmail.com";
  var TOKEN_KEYS = ["a4s_token", "token"];
  var POLL_MS = 15000, HEARTBEAT_MS = 20000;
  var STUN = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }] };
  // Real panel sidebar, same items + order + routes as the panel itself
  // (assets bundle sidebar): Dashboard, Bot Safety, Panels, Orders group
  // (Scheduled / Multi-Panel / Auto / Ratio / Custom), Draft Orders, Slot
  // Generator, Chat, Chat V2, Channels (main admin only), Editors & Updates,
  // New Slots, Approved Slots, History, Help Center, Panel Home.
  // [label, route, children?, mainAdminOnly?]
  var PANEL_MENU = [
    ["Dashboard", "/dashboard"], ["Bot Safety", "/bot-safety"], ["Panels", "/panels"],
    ["Orders", null, [["Scheduled", "/orders/scheduled"], ["Multi-Panel", "/orders/multi-panel"], ["Auto", "/orders/auto"], ["Ratio", "/orders/ratio"], ["Custom", "/orders/custom"]]],
    ["Draft Orders", "/draft-orders"], ["Slot Generator", "/slots"],
    ["Chat", "/chat"], ["Chat V2", "/chat-v2"], ["Channels", "/channels", null, true],
    ["Editors & Updates", "/editors"], ["New Slots", "/slots-items"], ["Approved Slots", "/approved-slots"],
    ["History", "/history"], ["Help Center", "/help"], ["Panel Home", "/"]
  ];

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function fmtTime(v) { if (!v) return ""; var d = new Date(v); if (isNaN(d)) return String(v); return pad(d.getHours()) + ":" + pad(d.getMinutes()); }
  function fmtDateTime(v) { if (!v) return ""; var d = new Date(v); if (isNaN(d)) return String(v); return d.getDate() + "/" + (d.getMonth() + 1) + "/" + d.getFullYear() + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()); }
  function fmtLastSeen(v) {
    if (!v) return "last seen unknown";
    var d = new Date(v); if (isNaN(d)) return "last seen " + String(v);
    return "last seen " + fmtDateTime(v);
  }
  function uid() { return "l" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function initials(name) { return (name || "?").trim().charAt(0).toUpperCase(); }

  // ---------- per-user local store: ONLY the net-off outbox ----------
  // Key includes the logged-in user id; a different owner wipes the old data.
  var me = null; // {id,username,name,email,isMainAdmin}
  var OWNER_KEY = "a4cv2:owner";
  function outboxKey() { return "a4cv2:" + (me && me.id ? me.id : "anon") + ":outbox"; }
  function loadOutbox() {
    try {
      var owner = localStorage.getItem(OWNER_KEY);
      var myId = me && me.id ? String(me.id) : null;
      if (owner && myId && owner !== myId) {
        // Switched account: wipe every per-user chat-v2 key of the old owner.
        var drop = [];
        for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && k.indexOf("a4cv2:") === 0) drop.push(k); }
        drop.forEach(function (k) { localStorage.removeItem(k); });
      }
      if (myId) localStorage.setItem(OWNER_KEY, myId);
      return JSON.parse(localStorage.getItem(outboxKey()) || "[]");
    } catch (e) { return []; }
  }
  function saveOutbox(list) { try { localStorage.setItem(outboxKey(), JSON.stringify(list || [])); } catch (e) {} }
  var outbox = [];

  // ---------- auth / api ----------
  function getToken() { try { for (var i = 0; i < TOKEN_KEYS.length; i++) { var t = localStorage.getItem(TOKEN_KEYS[i]); if (t) return t; } } catch (e) {} return null; }
  var apiDown = false; // true only on NETWORK failure (not on a single 404)
  var unavailable = {}; // endpoint -> true (single 404: feature unavailable only)
  function apiRaw(path, opts) {
    var token = getToken();
    if (!token) return Promise.resolve({ status: 0, data: null });
    return fetch(path, Object.assign({ credentials: "same-origin" }, opts || {}, {
      headers: Object.assign({ Authorization: "Bearer " + token }, (opts && opts.headers) || {})
    })).then(function (r) {
      if (r.status === 401) { showGate(); return { status: 401, data: null }; }
      if (r.status === 404 || r.status === 501) { unavailable[path.split("?")[0]] = true; return { status: r.status, data: null }; }
      return r.json().catch(function () { return null; }).then(function (j) { return { status: r.status, data: j }; });
    }).catch(function () { apiDown = true; setOfflineNote(); return { status: 0, data: null }; });
  }
  // api(): parsed JSON on success, null otherwise. A 404 never flips apiDown.
  function api(path, opts) { return apiRaw(path, opts).then(function (r) { return (r.status >= 200 && r.status < 300) ? r.data : null; }); }
  function apiPost(path, body) { return api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) }); }
  function apiPatch(path, body) { return api(path, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) }); }
  function apiDelete(path) { return api(path, { method: "DELETE" }); }
  // Multipart upload: POST /api/chat-v2/upload (FormData {file}) -> {url,...}.
  // Files never ride inside the JSON message body (100kb JSON cap + voice
  // messages with no mediaUrl at all used to 400). Returns null on failure.
  function apiUpload(file) {
    var token = getToken();
    if (!token) return Promise.resolve(null);
    var fd = new FormData();
    fd.append("file", file);
    return fetch("/api/chat-v2/upload", { method: "POST", credentials: "same-origin", headers: { Authorization: "Bearer " + token }, body: fd })
      .then(function (r) {
        if (r.status === 401) { showGate(); return null; }
        return r.json().catch(function () { return null; });
      })
      .then(function (j) { return (j && j.url) ? j : null; })
      .catch(function () { apiDown = true; setOfflineNote(); return null; });
  }
  function setOfflineNote() { var n = $("backend-note"); if (n) n.classList.toggle("hidden", !apiDown); var d = $("net-dot"); if (d) d.classList.toggle("offline", !navigator.onLine || apiDown); }
  function showGate() { var g = $("login-gate"); if (g) g.classList.remove("hidden"); var m = $("main"); if (m) m.classList.add("hidden"); }

  var state = { filter: "all", tab: "chats", openConv: null, conversations: [], threadMessages: [], notifs: [], presence: {}, calls: [], query: "", contacts: {} };
  var seenNotifIds = {};
  var lastConvSig = "";
  var presenceTimer = null;

  // ---------- sheets / modal helpers ----------
  var openSheetEl = null;
  function showSheet(el) { hideSheets(); if (el) { el.classList.remove("hidden"); openSheetEl = el; } }
  function hideSheets() { document.querySelectorAll(".sheet").forEach(function (s) { s.classList.add("hidden"); }); openSheetEl = null; var m = $("modal"); if (m) m.classList.add("hidden"); }
  function showModal(title, bodyHtml, okLabel, onOk) {
    $("modal-title").textContent = title; $("modal-body").innerHTML = bodyHtml;
    $("modal-ok").textContent = okLabel || "OK";
    $("modal").classList.remove("hidden");
    $("modal-ok").onclick = function () { $("modal").classList.add("hidden"); if (onOk) onOk(); };
    $("modal-cancel").onclick = function () { $("modal").classList.add("hidden"); };
  }

  // ---------- panel drawer (green hamburger, top-left) ----------
  function goPanel(route) {
    try { if (window.top && window.top !== window) { window.top.location.href = route; return; } } catch (e) {}
    window.location.href = route === "/" ? "/" : route;
  }
  function buildPanelMenu() {
    var list = $("panel-menu-list"); list.innerHTML = "";
    var isMainAdmin = (me && me.isMainAdmin) || (me && me.email && me.email.toLowerCase() === ADMIN_EMAIL);
    PANEL_MENU.forEach(function (item) {
      if (item[3] && !isMainAdmin) return; // Channels: main admin only, like the panel
      if (item[2]) {
        var g = document.createElement("div");
        g.className = "drawer-group";
        g.innerHTML = '<span class="drawer-group-label">' + esc(item[0]) + "</span>";
        item[2].forEach(function (sub) {
          var sb = document.createElement("button");
          sb.className = "menu-item drawer-item drawer-sub"; sb.type = "button";
          sb.innerHTML = esc(sub[0]) + '<span class="sub">Open ' + esc(sub[1]) + ' in the panel</span>';
          sb.addEventListener("click", function () { closeDrawer(); goPanel(sub[1]); });
          g.appendChild(sb);
        });
        list.appendChild(g);
        return;
      }
      var b = document.createElement("button");
      b.className = "menu-item drawer-item"; b.type = "button";
      b.innerHTML = esc(item[0]) + '<span class="sub">Open ' + esc(item[1]) + ' in the panel</span>';
      b.addEventListener("click", function () { closeDrawer(); goPanel(item[1]); });
      list.appendChild(b);
    });
  }
  function openDrawer() { $("panel-drawer").classList.remove("hidden"); $("drawer-overlay").classList.remove("hidden"); }
  function closeDrawer() { $("panel-drawer").classList.add("hidden"); $("drawer-overlay").classList.add("hidden"); }
  function toggleDrawer() { if ($("panel-drawer").classList.contains("hidden")) openDrawer(); else closeDrawer(); }

  // ---------- tabs / views ----------
  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll(".tab").forEach(function (t) { t.classList.toggle("active", t.dataset.tab === tab); });
    ["chats", "updates", "community", "calls"].forEach(function (v) { $("view-" + v).classList.toggle("active", v === tab); });
    $("view-thread").classList.remove("active");
    state.openConv = null;
    $("tabs").classList.remove("hidden");
    if (tab === "calls") renderCalls();
    if (tab === "updates") renderUpdates();
  }
  function switchView(id) {
    ["chats", "updates", "community", "calls"].forEach(function (v) { $("view-" + v).classList.remove("active"); });
    $(id).classList.add("active");
  }

  // ---------- conversations (server is source of truth; bare array) ----------
  function displayName(c) {
    if (!c) return "?";
    if (c.type === "group" || c.isGroup) return c.title || c.name || "Group";
    return c.customName || (c.peer && c.peer.name) || c.name || (c.peer && c.peer.username) || c.username || "?";
  }
  function peerOf(c) { return c && c.peer ? c.peer : null; }
  function convPeerId(c) { var p = peerOf(c); return p ? p.id : null; }
  function convUnread(c) { return c.unreadCount != null ? c.unreadCount : (c.unread || 0); }
  function isGroupConv(c) { return !!(c && (c.type === "group" || c.isGroup)); }
  function applyCustomNames(list) {
    list.forEach(function (c) {
      var p = peerOf(c);
      if (p && state.contacts[String(p.id)] && state.contacts[String(p.id)].customName) c.customName = state.contacts[String(p.id)].customName;
    });
  }
  function renderChats() {
    var list = $("chat-list"); list.innerHTML = "";
    var q = state.query.trim().toLowerCase();
    var rows = state.conversations.filter(function (c) {
      if (state.filter === "unread" && !(convUnread(c) > 0)) return false;
      if (state.filter === "favorites" && !c.isFavorite) return false;
      if (state.filter === "groups" && !isGroupConv(c)) return false;
      if (q && displayName(c).toLowerCase().indexOf(q) < 0 && ((peerOf(c) && peerOf(c).username) || c.username || "").toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    rows.sort(function (a, b) { return (b.isPinned ? 1 : 0) - (a.isPinned ? 1 : 0); });
    $("chat-list-empty").classList.toggle("hidden", rows.length > 0);
    var totalUnread = 0;
    state.conversations.forEach(function (c) { totalUnread += convUnread(c); });
    var tb = $("tab-badge-chats"); tb.textContent = totalUnread > 99 ? "99+" : String(totalUnread); tb.classList.toggle("hidden", totalUnread === 0);
    $("fav-add-btn").classList.toggle("hidden", state.filter !== "favorites");
    $("group-create-btn").classList.toggle("hidden", state.filter !== "groups");
    rows.forEach(function (c) {
      var row = document.createElement("div"); row.className = "chat-row";
      var p = peerOf(c);
      var online = p && state.presence[String(p.id)] && state.presence[String(p.id)].isOnline;
      var last = c.lastMessage;
      var dp = c.dpUrl || (p && p.dpUrl);
      row.innerHTML =
        '<div class="avatar">' + (dp ? '<img src="' + esc(dp) + '" alt="" />' : esc(initials(displayName(c)))) + (online ? '<span class="online-dot"></span>' : "") + "</div>" +
        '<div class="chat-meta"><div class="chat-top"><span class="chat-name">' + esc(displayName(c)) +
        (c.isFavorite ? ' <span class="fav">★</span>' : "") + (c.isPinned ? ' <span class="fav">📌</span>' : "") +
        '</span><span class="chat-time">' + esc(fmtTime(last && last.createdAt)) + "</span></div>" +
        '<div class="chat-prev"><span>' + esc(last ? (last.body || "") : (c.lastPreview || "")) + "</span>" +
        ((convUnread(c) > 0) ? '<span class="unread-badge">' + (convUnread(c) > 99 ? "99+" : convUnread(c)) + "</span>" : "") +
        "</div></div>";
      row.addEventListener("click", function () { openChat(c); });
      attachChatLongPress(row, c);
      list.appendChild(row);
    });
  }
  function attachChatLongPress(row, c) {
    var timer = null;
    row.addEventListener("contextmenu", function (ev) { ev.preventDefault(); openChatMenu(c); });
    row.addEventListener("touchstart", function () { timer = setTimeout(function () { openChatMenu(c); }, 550); }, { passive: true });
    ["touchend", "touchmove", "touchcancel"].forEach(function (ev) { row.addEventListener(ev, function () { clearTimeout(timer); }, { passive: true }); });
  }
  var chatMenuTarget = null;
  function openChatMenu(c) {
    chatMenuTarget = c;
    $("chat-menu-title").textContent = displayName(c);
    var pinBtn = document.querySelector('#chat-menu [data-chat-act="pin"]');
    var favBtn = document.querySelector('#chat-menu [data-chat-act="favorite"]');
    if (pinBtn) pinBtn.textContent = (c.isPinned ? "📌 Unpin" : "📌 Pin");
    if (favBtn) favBtn.textContent = (c.isFavorite ? "⭐ Unfavorite" : "⭐ Favorite");
    showSheet($("chat-menu"));
  }
  function handleChatAction(act) {
    hideSheets();
    var c = chatMenuTarget; if (!c || act === "close") return;
    if (act === "delete") {
      showModal("Delete Chat", "<p>Delete this chat for you? Messages stay on the other side.</p>", "Delete", function () {
        apiDelete("/api/chat-v2/conversations/" + encodeURIComponent(c.id)).then(function () { refreshConversations(); });
      });
    } else if (act === "block") {
      var pid = convPeerId(c);
      if (!pid) { showModal("Block", "<p>Only a DM peer can be blocked.</p>", "OK"); return; }
      apiPost("/api/chat-v2/block", { userId: pid }).then(function () { refreshConversations(); });
    } else if (act === "pin") {
      apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/pin", { pinned: !c.isPinned }).then(function () { refreshConversations(); });
    } else if (act === "favorite") {
      apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/favorite", { favorite: !c.isFavorite }).then(function () { refreshConversations(); });
    }
  }

  function openChat(c) {
    state.openConv = c;
    switchView("view-thread");
    $("tabs").classList.add("hidden"); // no bottom tabs inside a thread
    $("thread-name").textContent = displayName(c);
    var dp = c.dpUrl || (peerOf(c) && peerOf(c).dpUrl);
    $("thread-avatar").innerHTML = dp ? '<img src="' + esc(dp) + '" alt="" />' : esc(initials(displayName(c)));
    if (isGroupConv(c)) { $("thread-presence").textContent = c.bio || (c.members ? c.members.length + " members" : "Group"); }
    else updatePresenceLine(c);
    fetchThread(c);
    markRead(c);
    startPresencePoll(c);
  }
  function updatePresenceLine(c) {
    var p = peerOf(c); if (!p) { $("thread-presence").textContent = ""; return; }
    var pr = state.presence[String(p.id)];
    var el = $("thread-presence");
    if (pr) {
      el.textContent = pr.isOnline ? "online" : fmtLastSeen(pr.lastSeen);
      el.classList.toggle("presence-online", !!pr.isOnline);
    } else if (p.isOnline) { el.textContent = "online"; el.classList.add("presence-online"); }
    else { el.textContent = fmtLastSeen(p.lastSeen); el.classList.remove("presence-online"); }
  }
  function startPresencePoll(c) {
    if (presenceTimer) clearInterval(presenceTimer);
    presenceTimer = null;
    if (isGroupConv(c)) return;
    var p = peerOf(c); if (!p) return;
    presenceTimer = setInterval(function () {
      if (!state.openConv || String(convPeerId(state.openConv)) !== String(p.id)) { clearInterval(presenceTimer); presenceTimer = null; return; }
      api("/api/chat-v2/presence/" + encodeURIComponent(p.id)).then(function (j) {
        if (j) { state.presence[String(p.id)] = j; updatePresenceLine(state.openConv); }
      });
    }, POLL_MS);
  }
  function fetchThread(c) {
    api("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/messages").then(function (j) {
      if (!j) return;
      var msgs = Array.isArray(j) ? j : (j.messages || []);
      if (state.openConv && String(state.openConv.id) === String(c.id)) {
        state.threadMessages = msgs;
        renderThread(c);
      }
    });
  }
  function renderThread(c) {
    var body = $("thread-body"); body.innerHTML = "";
    state.threadMessages.forEach(function (m) { body.appendChild(msgNode(c, m)); });
    body.scrollTop = body.scrollHeight;
  }
  // Ticks from server status ONLY: sent = single grey, delivered = double grey, read = double BLUE.
  function ticksHtml(m) {
    if (!m.mine && !(me && String(m.senderId) === String(me.id))) return "";
    var s = m.status || "sent";
    if (s === "read") return ' <span class="ticks read">✓✓</span>';
    if (s === "delivered") return ' <span class="ticks delivered">✓✓</span>';
    return ' <span class="ticks sent">✓</span>';
  }
  function msgNode(c, m) {
    var mine = me && String(m.senderId) === String(me.id);
    var d = document.createElement("div");
    d.className = "msg " + (mine ? "out" : "in"); d.dataset.mid = m.id;
    var inner = "";
    var mt = m.mediaType || "text";
    if (m.deletedForAll || m.body === null) inner = '<span class="view-once">This message was deleted</span>';
    else if (mt === "image" || mt === "photo") inner = (m.mediaUrl ? '<img class="msg-media" src="' + esc(m.mediaUrl) + '" alt="" />' : "🖼️ Photo") + (m.body ? "<br />" + esc(m.body) : "") + (m.viewOnce ? ' <span class="view-once">(view once)</span>' : "");
    else if (mt === "video") inner = (m.mediaUrl ? '<video class="msg-media" src="' + esc(m.mediaUrl) + '" controls></video>' : "🎥 Video") + (m.body ? "<br />" + esc(m.body) : "") + (m.viewOnce ? ' <span class="view-once">(view once)</span>' : "");
    else if (mt === "audio" || mt === "voice") inner = (m.mediaUrl ? '<audio class="msg-media msg-audio" src="' + esc(m.mediaUrl) + '" controls></audio>' : "🎙️ Voice message") + (m.durationSec ? " (" + m.durationSec + "s)" : "");
    else if (mt === "document") inner = (m.mediaUrl ? '<a class="msg-doc" href="' + esc(m.mediaUrl) + '" download>📄 ' + esc(m.body || "Document") + "</a>" : "📄 " + esc(m.body || "Document"));
    else inner = esc(m.body || "");
    if (!mine && m.senderName && isGroupConv(c)) inner = '<span class="msg-sender">' + esc(m.senderName) + "</span><br />" + inner;
    d.innerHTML = inner + (m.edited ? ' <span class="edited">(edited)</span>' : "") +
      '<span class="msg-time">' + esc(fmtTime(m.createdAt)) + ticksHtml(Object.assign({}, m, { mine: mine })) + "</span>";
    attachLongPress(d, c, m, mine);
    return d;
  }
  function attachLongPress(node, c, m, mine) {
    var timer = null;
    node.addEventListener("contextmenu", function (ev) { ev.preventDefault(); openMsgMenu(c, m, mine); });
    node.addEventListener("touchstart", function () { timer = setTimeout(function () { openMsgMenu(c, m, mine); }, 550); }, { passive: true });
    ["touchend", "touchmove", "touchcancel"].forEach(function (ev) { node.addEventListener(ev, function () { clearTimeout(timer); }, { passive: true }); });
  }
  var msgMenuTarget = null;
  function openMsgMenu(c, m, mine) {
    msgMenuTarget = { conv: c, msg: m, mine: mine };
    var editBtn = document.querySelector('#msg-menu [data-msg-act="edit"]');
    if (editBtn) editBtn.classList.toggle("hidden", !mine);
    showSheet($("msg-menu"));
  }
  function handleMsgAction(act) {
    hideSheets();
    if (!msgMenuTarget) return;
    var c = msgMenuTarget.conv, m = msgMenuTarget.msg;
    if (act === "close") return;
    if (act === "delete-me") {
      apiPost("/api/chat-v2/messages/" + encodeURIComponent(m.id) + "/delete", { mode: "for-me" }).then(function () { fetchThread(c); });
    } else if (act === "delete-all") {
      apiPost("/api/chat-v2/messages/" + encodeURIComponent(m.id) + "/delete", { mode: "for-everyone" }).then(function () { fetchThread(c); });
    } else if (act === "edit") {
      if (m.createdAt && Date.now() - new Date(m.createdAt).getTime() > 15 * 60 * 1000) { showModal("Edit message", "<p>Messages can only be edited within 15 minutes.</p>", "OK"); return; }
      showModal("Edit message", '<input id="edit-text" type="text" value="' + esc(m.body || "") + '" />', "Save", function () {
        var v = $("edit-text").value.trim(); if (!v) return;
        apiPatch("/api/chat-v2/messages/" + encodeURIComponent(m.id), { body: v }).then(function () { fetchThread(c); });
      });
      setTimeout(function () { var i = $("edit-text"); if (i) i.focus(); }, 50);
    }
  }
  function markRead(c) {
    apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/read", {}).then(function () {
      c.unreadCount = 0; renderChats();
    });
  }

  // ---------- exact search: username OR email; found card -> server DM ----------
  function searchUser() {
    var input = $("contact-search-input");
    var q = input.value.trim();
    var box = $("contact-search-result");
    if (!q) { box.classList.add("hidden"); return; }
    box.classList.remove("hidden");
    box.innerHTML = '<span class="hint">Searching…</span>';
    // email param handling: full email (or local-part) goes as email=, otherwise username=
    var url = q.indexOf("@") >= 0
      ? "/api/chat-v2/search?email=" + encodeURIComponent(q)
      : "/api/chat-v2/search?username=" + encodeURIComponent(q) + "&q=" + encodeURIComponent(q);
    api(url).then(function (j) {
      var user = j && (j.user || null);
      if (user && (user.username || user.email)) {
        box.innerHTML = "";
        var row = document.createElement("div"); row.className = "found";
        row.innerHTML = '<div class="avatar">' + esc(initials(user.name || user.username)) + '</div><div><strong>' + esc(user.name || user.username) + '</strong><br /><span class="hint">@' + esc(user.username || "") + (user.email ? " · " + esc(user.email) : "") + '</span></div>';
        row.addEventListener("click", function () { box.classList.add("hidden"); input.value = ""; startChatWith(user); });
        box.appendChild(row);
      } else {
        box.innerHTML = '<span class="notfound">user not found</span>';
      }
    });
  }
  function startChatWith(user) {
    var username = user.username || user.name;
    apiPost("/api/chat-v2/conversations", { username: username }).then(function (conv) {
      if (!conv) { showModal("Chat", "<p>Could not start the chat — the server did not answer.</p>", "OK"); return; }
      upsertConversation(conv);
      openChat(conv);
    });
  }
  function upsertConversation(conv) {
    var i = state.conversations.findIndex(function (x) { return String(x.id) === String(conv.id); });
    if (i >= 0) state.conversations[i] = conv; else state.conversations.unshift(conv);
    applyCustomNames(state.conversations);
    renderChats();
  }
  function refreshConversations() {
    api("/api/chat-v2/conversations").then(function (j) {
      if (!j) return;
      // Backend returns a BARE ARRAY of conversations.
      var arr = Array.isArray(j) ? j : (j.conversations || []);
      applyCustomNames(arr);
      state.conversations = arr;
      renderChats();
    });
  }

  // ---------- send message / outbox (net-off queue, per user) ----------
  function sendMessage(c, payload) {
    return apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/messages", payload).then(function (j) {
      if (j) { fetchThread(c); refreshConversations(); return j; }
      // Network down (or server unreachable): queue to the per-user outbox.
      outbox.push({ convId: c.id, payload: payload, at: Date.now() });
      saveOutbox(outbox);
      return null;
    });
  }
  function flushOutbox() {
    if (!outbox.length || !navigator.onLine || apiDown) return;
    var items = outbox.splice(0); saveOutbox(outbox);
    items.forEach(function (it) {
      apiPost("/api/chat-v2/conversations/" + encodeURIComponent(it.convId) + "/messages", it.payload);
    });
  }
  function sendText() {
    var c = state.openConv; if (!c) return;
    var inp = $("composer-input"); var text = inp.value.trim(); if (!text) return;
    inp.value = "";
    updateComposerToggle();
    // Optimistic bubble (status "sent" = single grey tick) then re-fetch for the real tick.
    state.threadMessages.push({ id: "tmp-" + uid(), conversationId: c.id, senderId: me && me.id, senderName: me && me.name, body: text, mediaType: "text", status: "sent", createdAt: new Date().toISOString() });
    renderThread(c);
    sendMessage(c, { body: text });
  }
  function updateComposerToggle() {
    var hasText = $("composer-input").value.trim().length > 0;
    $("btn-send").classList.toggle("hidden", !hasText);
    $("btn-voice").classList.toggle("hidden", hasText);
  }

  // ---------- polling: notifications (system only) + conversations (15s) ----------
  function pollAll() {
    if (!me) return;
    api("/api/notifications").then(function (j) {
      if (j) { state.notifs = j.notifications || []; checkNewNotifs(state.notifs); }
    });
    api("/api/notifications/pending").then(function (j) {
      if (j && Array.isArray(j.pending)) { checkNewNotifs(j.pending.map(function (p) { return { id: "p" + (p.id || p.refId || uid()), title: p.title || "New message", body: p.body || "", actorName: p.actorName || "", createdAt: p.createdAt || Date.now(), section: p.section || "chat-v2", refType: p.refType || "", refId: p.refId || null }; })); }
    });
    refreshConversations();
    pollIncomingCalls();
    if (state.openConv) fetchThread(state.openConv);
    setOfflineNote();
    var mp = $("my-presence"); if (mp) { mp.textContent = navigator.onLine ? "online" : "offline"; mp.classList.toggle("presence-online", navigator.onLine); }
  }
  function heartbeat() {
    // Presence heartbeat: POST /api/chat-v2/presence/heartbeat every 20s + once on load.
    apiPost("/api/chat-v2/presence/heartbeat", {}).then(function (j) {
      if (j && j.lastSeen) { /* server confirms online */ }
    });
  }
  // Last seen on disconnect/close: keepalive fetch on pagehide stamps
  // lastSeen at the moment the app closes and flips isOnline off at once
  // (instead of lingering "online" until the 60s heartbeat window lapses).
  // sendBeacon cannot carry the Bearer header, so keepalive fetch is used.
  function sendOffline() {
    var token = getToken();
    if (!token) return;
    try {
      fetch("/api/chat-v2/presence/offline", { method: "POST", keepalive: true, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: "{}" }).catch(function () {});
    } catch (e) {}
  }
  // New items -> SYSTEM notification via the service worker when the app is
  // backgrounded (phone bar), IN-APP toast when it is open. No bell anywhere.
  function checkNewNotifs(items) {
    var fresh = [];
    items.forEach(function (n) {
      var key = String(n.id);
      if (!seenNotifIds[key]) { seenNotifIds[key] = true; if (!n.isRead) fresh.push(n); }
    });
    if (!fresh.length) return;
    fresh.forEach(function (n) {
      // A message in the thread I am already looking at needs no toast.
      if (!document.hidden && n.refType === "chat_v2_conversation" && state.openConv && String(n.refId) === String(state.openConv.id)) return;
      if (document.hidden) notifySystem(n);
      else showToast(n);
    });
  }
  var toastTimer = null;
  function showToast(n) {
    var t = $("notify-toast"); if (!t) return;
    var title = n.actorName ? n.actorName : (n.title || "A4CHAND Chat V2");
    t.innerHTML = "<strong>" + esc(title) + "</strong><span>" + esc(n.body || n.title || "New message") + "</span>";
    t.classList.remove("hidden");
    t.onclick = function () {
      t.classList.add("hidden");
      if (n.refType === "chat_v2_call") { switchTab("calls"); fetchCalls(); return; }
      if (n.refType === "chat_v2_conversation" && n.refId) {
        var c = state.conversations.find(function (x) { return String(x.id) === String(n.refId); });
        if (c) openChat(c);
      }
    };
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add("hidden"); }, 5000);
  }
  function notifySystem(n) {
    var payload = { type: "notify", title: n.actorName ? n.actorName : (n.title || "A4CHAND Chat V2"), body: n.body || n.title || "New message", tag: "a4cv2-" + String(n.id), conversationId: n.refId || n.conversationId || null, notificationId: n.id, url: "./index.html" };
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage(payload);
    } catch (e) {}
    try {
      if ("Notification" in window && Notification.permission === "granted" && !navigator.serviceWorker.controller) {
        new Notification(payload.title, { body: payload.body, tag: payload.tag });
      }
    } catch (e) {}
  }

  // ---------- calls (WebRTC, public STUN; signalling via the API) ----------
  // Signalling is poll-based (no WebSocket in this app): offer/answer/ICE
  // ride POST /calls/:id/offer|answer|ice and GET /calls/:id/signal, and
  // the callee polls GET /calls/incoming. The old build POSTed the offer
  // to a route that did not exist and never polled for incoming calls.
  var pc = null, localStream = null, activeCall = null, callTimer = null, signalTimer = null;
  var appliedIce = 0, remoteDescSet = false, incomingShownId = null;
  function renderCalls() {
    var list = $("call-list"); list.innerHTML = "";
    var calls = state.calls;
    $("call-list-empty").classList.toggle("hidden", calls.length > 0);
    var missed = calls.filter(function (x) { return x.status === "missed"; }).length;
    var tb = $("tab-badge-calls"); tb.textContent = missed > 99 ? "99+" : String(missed); tb.classList.toggle("hidden", missed === 0);
    calls.slice().reverse().forEach(function (cl) {
      var row = document.createElement("div"); row.className = "call-row";
      var peer = cl.peerName || cl.peer || "?";
      row.innerHTML = '<div class="avatar">' + esc(initials(peer)) + '</div>' +
        '<div class="chat-meta"><div class="chat-top"><span class="chat-name">' + esc(peer) + '</span>' +
        '<span class="call-when">' + esc(fmtDateTime(cl.createdAt || cl.at)) + "</span></div>" +
        '<div class="chat-prev"><span class="' + (cl.status === "missed" ? "missed" : "answered") + '">' +
        (cl.status === "missed" ? "✕ Missed " : "✓ Answered ") + esc(cl.kind || "audio") + " call</span></div></div>";
      list.appendChild(row);
    });
  }
  function fetchCalls() {
    api("/api/chat-v2/calls").then(function (j) {
      if (j) { state.calls = Array.isArray(j) ? j : (j.calls || []); if (state.tab === "calls") renderCalls(); }
    });
  }
  function makeCallPc(kind) {
    var peer = new RTCPeerConnection(STUN);
    peer.onicecandidate = function (ev) {
      if (ev.candidate && activeCall && activeCall.id) {
        apiPost("/api/chat-v2/calls/" + encodeURIComponent(activeCall.id) + "/ice", { candidate: ev.candidate });
      }
    };
    peer.ontrack = function (ev) { var rv = $("call-remote-video"); rv.srcObject = ev.streams[0]; rv.classList.remove("hidden"); };
    return peer;
  }
  function drainRemoteIce(sig) {
    if (!pc || !sig || !Array.isArray(sig.ice)) return;
    for (var i = appliedIce; i < sig.ice.length; i++) {
      var item = sig.ice[i];
      if (item && item.by !== (me && me.id) && item.candidate) {
        try { pc.addIceCandidate(new RTCIceCandidate(item.candidate)); } catch (e) {}
      }
    }
    appliedIce = sig.ice.length;
  }
  // Poll GET /calls/:id/signal while a call is live: caller picks up the
  // callee's answer + ICE, callee picks up the caller's ICE; either side
  // sees a decline and hangs up.
  function pollSignal() {
    if (!activeCall || !activeCall.id) return;
    api("/api/chat-v2/calls/" + encodeURIComponent(activeCall.id) + "/signal").then(function (sig) {
      if (!sig || !activeCall) return;
      if (sig.status === "declined" || sig.status === "missed") { endCall(true); return; }
      if (activeCall.role === "caller" && sig.answer && !remoteDescSet && pc) {
        remoteDescSet = true;
        try { var p = pc.setRemoteDescription(new RTCSessionDescription(sig.answer)); if (p && p.catch) p.catch(function () {}); } catch (e) {}
      }
      if (sig.status === "answered" && activeCall.role === "caller") {
        activeCall.answered = true;
        $("call-state").textContent = "Connected";
      }
      drainRemoteIce(sig);
    });
  }
  var incomingCall = null;
  function pollIncomingCalls() {
    if (!me || activeCall) return;
    api("/api/chat-v2/calls/incoming").then(function (j) {
      if (!j || activeCall) return;
      var list = Array.isArray(j) ? j : [];
      var ringing = list.filter(function (c) { return c.ringing; })[0];
      if (ringing) showIncomingCall(ringing);
      else if (incomingCall) {
        // Ring expired / was answered elsewhere: clear the ringing overlay.
        incomingCall = null; incomingShownId = null;
        $("call-overlay").classList.add("hidden");
      }
    });
  }
  function showIncomingCall(call) {
    if (activeCall || incomingShownId === String(call.id)) return;
    incomingCall = call;
    incomingShownId = String(call.id);
    var peerName = call.callerName || "Incoming call";
    var overlay = $("call-overlay"); overlay.classList.remove("hidden");
    $("call-avatar").textContent = initials(peerName);
    $("call-name").textContent = peerName;
    $("call-state").textContent = call.kind === "video" ? "Incoming video call…" : "Incoming voice call…";
    $("call-accept").classList.remove("hidden"); $("call-decline").classList.remove("hidden"); $("call-end").classList.add("hidden");
    $("call-remote-video").classList.add("hidden"); $("call-local-video").classList.add("hidden");
  }
  function answerCall(call) {
    var kind = call.kind || "audio";
    var peerName = call.callerName || "Incoming call";
    incomingCall = null; incomingShownId = null;
    var overlay = $("call-overlay"); overlay.classList.remove("hidden");
    $("call-avatar").textContent = initials(peerName);
    $("call-name").textContent = peerName;
    $("call-state").textContent = "Connecting…";
    $("call-accept").classList.add("hidden"); $("call-decline").classList.add("hidden"); $("call-end").classList.remove("hidden");
    var conv = null;
    state.conversations.forEach(function (c) { if (String(c.id) === String(call.conversationId)) conv = c; });
    activeCall = { conv: conv || { id: call.conversationId }, kind: kind, started: Date.now(), id: call.id, answered: true, role: "callee" };
    appliedIce = 0; remoteDescSet = false;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.RTCPeerConnection) {
      showModal("Call", "<p>Calling is not supported in this browser.</p>", "OK");
      endCall(true); return;
    }
    navigator.mediaDevices.getUserMedia({ audio: true, video: kind === "video" }).then(function (stream) {
      if (!activeCall || activeCall.id !== call.id) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      localStream = stream;
      if (kind === "video") { var lv = $("call-local-video"); lv.srcObject = stream; lv.classList.remove("hidden"); }
      pc = makeCallPc(kind);
      stream.getTracks().forEach(function (t) { pc.addTrack(t, stream); });
      return api("/api/chat-v2/calls/" + encodeURIComponent(call.id) + "/signal").then(function (sig) {
        if (!sig || !sig.offer || !activeCall) throw new Error("no offer");
        return pc.setRemoteDescription(new RTCSessionDescription(sig.offer)).then(function () {
          return pc.createAnswer().then(function (answer) {
            return pc.setLocalDescription(answer).then(function () { return answer; });
          });
        });
      }).then(function (answer) {
        if (!activeCall) return;
        remoteDescSet = true;
        apiPost("/api/chat-v2/calls/" + encodeURIComponent(call.id) + "/answer", { sdp: answer.sdp, type: answer.type });
        apiPatch("/api/chat-v2/calls/" + encodeURIComponent(call.id), { status: "answered" });
        $("call-state").textContent = "Connected";
        if (signalTimer) clearInterval(signalTimer);
        signalTimer = setInterval(pollSignal, 2000);
      });
    }).catch(function () {
      if (activeCall && activeCall.id === call.id) { showModal("Call", "<p>Microphone/camera permission was denied.</p>", "OK"); endCall(true); }
    });
  }
  function startCall(conv, kind) {
    if (!conv) { showModal("New call", '<p class="hint">Open a chat first, then call from it.</p>', "OK"); return; }
    var peerName = displayName(conv);
    var overlay = $("call-overlay"); overlay.classList.remove("hidden");
    $("call-avatar").textContent = initials(peerName);
    $("call-name").textContent = peerName;
    $("call-state").textContent = kind === "video" ? "Video calling…" : "Calling…";
    $("call-accept").classList.add("hidden"); $("call-decline").classList.add("hidden"); $("call-end").classList.remove("hidden");
    $("call-remote-video").classList.add("hidden"); $("call-local-video").classList.add("hidden");
    var started = Date.now();
    activeCall = { conv: conv, kind: kind, started: started, id: null, answered: false, role: "caller" };
    appliedIce = 0; remoteDescSet = false;
    // Invite via the backend with conversationId (not peer name).
    var invite = apiPost("/api/chat-v2/calls", { conversationId: conv.id, kind: kind }).then(function (j) { return j && (j.id || j.callId); });
    var media = (navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.RTCPeerConnection ?
      navigator.mediaDevices.getUserMedia({ audio: true, video: kind === "video" }) : Promise.reject(new Error("no media")))
      .then(function (stream) {
        localStream = stream;
        if (kind === "video") { var lv = $("call-local-video"); lv.srcObject = stream; lv.classList.remove("hidden"); }
        pc = makeCallPc(kind);
        stream.getTracks().forEach(function (t) { pc.addTrack(t, stream); });
        return pc.createOffer().then(function (offer) { return pc.setLocalDescription(offer).then(function () { return offer; }); });
      }).catch(function () { return null; });
    Promise.all([invite, media]).then(function (res) {
      if (!activeCall) return;
      activeCall.id = res[0] || null;
      if (res[1] && activeCall.id) apiPost("/api/chat-v2/calls/" + encodeURIComponent(activeCall.id) + "/offer", { sdp: res[1].sdp, type: res[1].type });
      if (!activeCall.id) { showModal("Call", "<p>Could not start the call — the server did not answer.</p>", "OK"); endCall(true); return; }
      if (signalTimer) clearInterval(signalTimer);
      signalTimer = setInterval(pollSignal, 2000);
      var tries = 0;
      callTimer = setInterval(function () {
        if (!activeCall) { clearInterval(callTimer); return; }
        tries++;
        if (tries > 30) { clearInterval(callTimer); endCall(true); return; } // ~60s ring timeout
      }, 2000);
    });
  }
  function endCall(missed) {
    if (callTimer) clearInterval(callTimer); callTimer = null;
    if (signalTimer) clearInterval(signalTimer); signalTimer = null;
    if (pc) { try { pc.close(); } catch (e) {} pc = null; }
    if (localStream) { localStream.getTracks().forEach(function (t) { t.stop(); }); localStream = null; }
    if (activeCall) {
      if (activeCall.id) apiPatch("/api/chat-v2/calls/" + encodeURIComponent(activeCall.id), { status: activeCall.answered ? "answered" : (missed ? "missed" : "declined") });
      activeCall = null;
    }
    incomingCall = null; incomingShownId = null;
    $("call-overlay").classList.add("hidden");
    fetchCalls();
  }

  // ---------- updates: status (24h, caption-only) + channels ----------
  function renderUpdates() {
    api("/api/chat-v2/status").then(function (j) {
      var list = $("status-list"); list.innerHTML = "";
      var items = Array.isArray(j) ? j : (j && j.status) || [];
      var now = Date.now();
      items.filter(function (s) { return now - new Date(s.createdAt || s.at).getTime() < 86400000; }).forEach(function (s) {
        var d = document.createElement("div"); d.className = "status-item";
        d.innerHTML = '<div class="avatar">' + esc(initials(s.name || s.username)) + '</div><div class="status-meta"><strong>' + esc(s.name || s.username || "?") + '</strong><span>' + esc(fmtTime(s.createdAt || s.at)) + "</span></div>";
        d.addEventListener("click", function () { showModal((s.name || "Status") + " — status", "<p>" + esc(s.caption || s.text || "") + "</p>", "Close"); });
        list.appendChild(d);
      });
    });
    var isAdmin = (me && me.isMainAdmin) || (me && me.email && me.email.toLowerCase() === ADMIN_EMAIL);
    $("channel-admin-box").classList.toggle("hidden", !isAdmin);
    renderChannels(false);
  }
  function renderChannels(showAll) {
    api("/api/chat-v2/channels").then(function (j) {
      var wrap = $("channel-list"); wrap.innerHTML = "";
      var chans = Array.isArray(j) ? j : (j && j.channels) || [];
      chans.slice(0, showAll ? 99 : 3).forEach(function (ch) { wrap.appendChild(channelNode(ch)); });
      $("channel-all").classList.toggle("hidden", !showAll);
      $("channels-view-more").textContent = showAll ? "Show less" : "View more";
    });
  }
  function channelNode(ch) {
    var d = document.createElement("div"); d.className = "channel-row";
    d.innerHTML = "<h3>" + esc(ch.title || ch.name) + "</h3><p>" + esc(ch.bio || ch.desc || "") + "</p>" +
      '<div class="ch-meta">' + esc(String(ch.followers || 0)) + " followers · read-only for members</div>";
    d.addEventListener("click", function () {
      api("/api/chat-v2/channels/" + encodeURIComponent(ch.id) + "/messages").then(function (j) {
        var msgs = Array.isArray(j) ? j : (j && j.messages) || [];
        var last = msgs[msgs.length - 1];
        showModal(ch.title || ch.name, "<p>" + esc(last ? (last.body || "") : "No posts yet.") + "</p>", "Close");
      });
    });
    return d;
  }
  function postToChannel() {
    var text = $("channel-post-text").value.trim(); if (!text) return;
    api("/api/chat-v2/channels").then(function (j) {
      var chans = Array.isArray(j) ? j : (j && j.channels) || [];
      var ch = chans[0]; if (!ch) return;
      apiPost("/api/chat-v2/channels/" + encodeURIComponent(ch.id) + "/messages", { body: text }).then(function (res) {
        if (res === null) { showModal("Channel post", "<p>Could not post — the server refused (admin only).</p>", "OK"); return; }
        $("channel-post-text").value = ""; renderChannels(false);
      });
    });
  }

  // ---------- emoji picker (sheet only; no emoji row in the composer) ----------
  var EMOJIS = "😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😗 😙 😚 😋 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 🥸 😎 🤓 🧐 😕 😟 🙁 ☹️ 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 ☠️ 💩 🤡 👹 👺 👻 👽 👾 🤖 😺 😸 😹 😻 😼 😽 🙀 😿 😾 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 💯 💥 💫 💦 💨 👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👋 🤏 💪 🙏 ✍️ 👏 🙌 👐 🤲 🤝 💅 👊 ✊ 🤛 🤜 🎉 🎊 🎁 🎂 ⚽ 🏀 🏈 ⚾ 🎾 🏐 🏉 🎱 🏓 🏸 🥅 🏆 🥇 🥈 🥉 🚀 ✈️ 🚗 🏠 🌙 ⭐ 🔥 💧 🌈 ☀️ 🌧️ ⛄ 🎄 🎃".split(" ");
  function buildEmoji() {
    var grid = $("emoji-grid"); grid.innerHTML = "";
    EMOJIS.forEach(function (e) {
      var s = document.createElement("span"); s.textContent = e;
      s.addEventListener("click", function () { insertEmoji(e); });
      grid.appendChild(s);
    });
  }
  function insertEmoji(e) {
    var inp = $("composer-input"); inp.value += e; inp.focus();
    updateComposerToggle();
    if (!$("emoji-sheet").classList.contains("hidden")) hideSheets();
  }

  // ---------- attach / media preview / voice ----------
  var mediaRecorder = null, voiceChunks = [], voiceStart = 0;
  var pendingMedia = null; // {file, kind, dataUrl, isVideo}
  function openAttach() { showSheet($("attach-sheet")); }
  function handleAttach(kind) {
    hideSheets();
    var c = state.openConv; if (!c) { showModal("Attach", "<p>Open a chat first, then attach.</p>", "OK"); return; }
    if (kind === "location") { sendMessage(c, { body: "Shared location", mediaType: "location" }); return; }
    if (kind === "contact") {
      showModal("Share contact", '<input id="contact-name" type="text" placeholder="Contact name / username" />', "Send", function () {
        var v = $("contact-name").value.trim(); if (v) sendMessage(c, { body: v, mediaType: "contact" });
      });
      return;
    }
    var fi = $("file-input");
    fi.accept = kind === "gallery" ? "image/*,video/*" : kind === "camera" ? "image/*,video/*" : kind === "document" ? "*/*" : "audio/*";
    if (kind === "camera") fi.setAttribute("capture", "environment"); else fi.removeAttribute("capture");
    fi.onchange = function () {
      var f = fi.files && fi.files[0]; if (!f) return;
      var isVideo = /video/i.test(f.type), isAudio = /audio/i.test(f.type);
      if (isVideo || /image/i.test(f.type)) {
        var r = new FileReader();
        r.onload = function () { openMediaPreview(f, isVideo ? "video" : "image", r.result); };
        r.readAsDataURL(f);
      } else {
        // Document / audio: upload the real file first, then send the URL.
        apiUpload(f).then(function (up) {
          if (!up) { showModal("Attach", "<p>Upload failed — check your connection and try again.</p>", "OK"); return; }
          sendMessage(c, { body: f.name, mediaType: isAudio ? "audio" : "document", mediaUrl: up.url });
        });
      }
      fi.value = "";
    };
    fi.click();
  }
  function openMediaPreview(file, kind, dataUrl) {
    pendingMedia = { file: file, kind: kind, dataUrl: dataUrl };
    var wrap = $("media-preview-wrap"); wrap.innerHTML = "";
    if (kind === "video") { var v = document.createElement("video"); v.src = dataUrl; v.controls = true; v.className = "media-preview"; wrap.appendChild(v); }
    else { var img = document.createElement("img"); img.src = dataUrl; img.className = "media-preview"; wrap.appendChild(img); }
    $("media-caption").value = "";
    $("preview-view-once").checked = false;
    $("preview-hd").checked = true;
    $("preview-quality").value = "hd";
    showSheet($("media-preview-sheet"));
  }
  function sendPendingMedia() {
    var c = state.openConv; if (!c || !pendingMedia) return;
    var trim = Number($("opt-trim").value || 0);
    var quality = ($("preview-quality").value === "hd" && $("preview-hd").checked) ? "HD" : "lower pixels";
    var caption = $("media-caption").value.trim();
    var file = pendingMedia.file, kind = pendingMedia.kind;
    var viewOnce = $("preview-view-once").checked;
    pendingMedia = null;
    hideSheets();
    // Upload the real file first — the message stores only the returned URL.
    apiUpload(file).then(function (up) {
      if (!up) { showModal("Send media", "<p>Upload failed — check your connection and try again.</p>", "OK"); return; }
      sendMessage(c, {
        body: caption || file.name,
        mediaType: kind,
        mediaUrl: up.url,
        viewOnce: viewOnce,
        durationSec: trim || undefined
      });
    });
  }
  function toggleVoice() {
    var c = state.openConv;
    if (mediaRecorder && mediaRecorder.state === "recording") { mediaRecorder.stop(); return; }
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
        var mime = (mediaRecorder && mediaRecorder.mimeType) || "audio/webm";
        mediaRecorder = null;
        // Voice messages MUST carry the uploaded audio URL: an empty body
        // with no mediaUrl is rejected by the server (400) — that is why
        // voice messages never arrived before.
        var blob = new Blob(voiceChunks, { type: mime });
        var file = new File([blob], "voice-" + Date.now() + ".webm", { type: blob.type });
        apiUpload(file).then(function (up) {
          if (!up) { showModal("Voice message", "<p>Upload failed — the voice message was not sent.</p>", "OK"); return; }
          sendMessage(c, { body: "", mediaType: "audio", mediaUrl: up.url, durationSec: secs });
        });
      };
      mediaRecorder.start();
      $("btn-voice").classList.add("recording");
      showModal("Recording…", "<p>Tap OK to stop and send the voice message.</p>", "Stop & send", function () { if (mediaRecorder && mediaRecorder.state === "recording") mediaRecorder.stop(); });
    }).catch(function () { showModal("Voice message", "<p>Microphone permission was denied.</p>", "OK"); });
  }

  // ---------- groups: create with name + exact usernames + bio + DP ----------
  function openGroupSheet() {
    hideSheets();
    $("group-name").value = ""; $("group-users").value = ""; $("group-bio").value = "";
    $("group-dp").value = ""; $("group-note").textContent = "";
    showSheet($("group-sheet"));
  }
  function createGroup() {
    var title = $("group-name").value.trim();
    var usernames = $("group-users").value.split("\n").map(function (s) { return s.trim(); }).filter(Boolean);
    var bio = $("group-bio").value.trim();
    if (!title) { $("group-note").textContent = "Group name is required."; return; }
    if (!usernames.length) { $("group-note").textContent = "Add at least one user by exact username."; return; }
    var dpFile = $("group-dp").files && $("group-dp").files[0];
    var done = function (dpUrl) {
      apiPost("/api/chat-v2/conversations", { type: "group", title: title, usernames: usernames, bio: bio || undefined, dpUrl: dpUrl || undefined }).then(function (conv) {
        if (!conv) { $("group-note").textContent = "Could not create the group — check the exact usernames and try again."; return; }
        hideSheets();
        upsertConversation(conv);
        switchTab("chats");
        openChat(conv);
      });
    };
    if (dpFile) apiUpload(dpFile).then(function (up) { done(up ? up.url : null); }); else done(null);
  }

  // ---------- favorites picker ----------
  function openFavPicker() {
    var list = $("fav-list"); list.innerHTML = "";
    var cands = state.conversations.filter(function (c) { return !c.isFavorite; });
    $("fav-empty").classList.toggle("hidden", cands.length > 0);
    cands.forEach(function (c) {
      var row = document.createElement("div"); row.className = "chat-row";
      row.innerHTML = '<div class="avatar">' + esc(initials(displayName(c))) + '</div><div class="chat-meta"><div class="chat-top"><span class="chat-name">' + esc(displayName(c)) + "</span></div></div>";
      row.addEventListener("click", function () {
        apiPost("/api/chat-v2/conversations/" + encodeURIComponent(c.id) + "/favorite", { favorite: true }).then(function () { hideSheets(); refreshConversations(); });
      });
      list.appendChild(row);
    });
    showSheet($("fav-sheet"));
  }

  // ---------- contact rename (DM) / group edit ----------
  function openRenameSheet() {
    var c = state.openConv; if (!c) return;
    hideSheets();
    if (isGroupConv(c)) {
      $("rename-title").textContent = "Edit group";
      $("rename-input").value = c.title || "";
      $("rename-bio-label").classList.remove("hidden");
      $("rename-dp-label").classList.remove("hidden");
      $("rename-bio").value = c.bio || "";
      $("rename-dp").value = "";
    } else {
      $("rename-title").textContent = "Rename contact";
      $("rename-input").value = displayName(c);
      $("rename-bio-label").classList.add("hidden");
      $("rename-dp-label").classList.add("hidden");
    }
    showSheet($("rename-sheet"));
  }
  function saveRename() {
    var c = state.openConv; if (!c) return;
    if (isGroupConv(c)) {
      var title = $("rename-input").value.trim();
      var bio = $("rename-bio").value.trim();
      var dpFile = $("rename-dp").files && $("rename-dp").files[0];
      var done = function (dpUrl) {
        var body = {};
        if (title) body.title = title;
        body.bio = bio;
        if (dpUrl) body.dpUrl = dpUrl;
        apiPatch("/api/chat-v2/conversations/" + encodeURIComponent(c.id), body).then(function () { hideSheets(); refreshConversations(); if (state.openConv) { state.openConv.title = title || state.openConv.title; state.openConv.bio = bio; $("thread-name").textContent = displayName(state.openConv); } });
      };
      if (dpFile) apiUpload(dpFile).then(function (up) { done(up ? up.url : null); }); else done(null);
      return;
    }
    var pid = convPeerId(c); if (!pid) return;
    var name = $("rename-input").value.trim();
    // POST /api/chat-v2/contacts/:peerId {name} — empty clears the custom name.
    apiPost("/api/chat-v2/contacts/" + encodeURIComponent(pid), { name: name }).then(function () {
      state.contacts[String(pid)] = { customName: name || null };
      if (name) c.customName = name; else delete c.customName;
      hideSheets(); renderChats();
      $("thread-name").textContent = displayName(c);
    });
  }
  function loadContacts() {
    api("/api/chat-v2/contacts").then(function (j) {
      if (!j) return;
      var arr = Array.isArray(j) ? j : (j.contacts || []);
      arr.forEach(function (ct) { state.contacts[String(ct.peerId)] = ct; });
      applyCustomNames(state.conversations);
      renderChats();
    });
  }

  // ---------- settings ----------
  function openSettings() {
    hideSheets();
    $("set-name").value = (me && me.name) || "";
    $("set-username").value = (me && me.username) || "";
    $("set-banner").value = "";
    $("settings-note").textContent = "";
    showSheet($("settings-sheet"));
  }
  function saveSettings() {
    var name = $("set-name").value.trim();
    var username = $("set-username").value.trim();
    var dpFile = $("set-dp").files && $("set-dp").files[0];
    $("settings-note").textContent = "Saving…";
    var done = function (dpUrl) {
      var data = { name: name, username: username };
      if (dpUrl) data.dpUrl = dpUrl;
      // POST /api/chat-v2/profile persists name (= username) + DP server-side
      // on the panel user, so the home dashboard and every chat show them.
      apiPost("/api/chat-v2/profile", data).then(function (j) {
        if (j) {
          me = Object.assign({}, me, j);
          renderMyAvatar();
          $("settings-note").textContent = "Saved — shows on your panel dashboard and in chats.";
        } else {
          $("settings-note").textContent = "Could not save — the server did not answer. Nothing was changed.";
        }
      });
    };
    if (dpFile) apiUpload(dpFile).then(function (up) { done(up ? up.url : null); }); else done(null);
  }
  function renderMyAvatar() {
    var el = $("my-avatar"); if (!el) return;
    var dp = me && me.dpUrl;
    el.innerHTML = dp ? '<img src="' + esc(dp) + '" alt="" />' : esc(initials(me && (me.name || me.username)));
  }

  // ---------- service worker: SYSTEM notifications when backgrounded/closed-tab ----------
  function registerSW() {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("./sw.js").then(function (reg) {
      try {
        if ("periodicSync" in reg) reg.periodicSync.register("chat-v2-poll", { minInterval: 15 * 60 * 1000 }).catch(function () {});
      } catch (e) {}
      try { if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(function () {}); } catch (e) {}
    }).catch(function () {});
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
    // Tabs
    document.querySelectorAll(".tab").forEach(function (t) { t.addEventListener("click", function () { switchTab(t.dataset.tab); }); });
    // Filters
    document.querySelectorAll(".chip[data-filter]").forEach(function (ch) {
      ch.addEventListener("click", function () {
        document.querySelectorAll(".chip[data-filter]").forEach(function (x) { x.classList.remove("active"); });
        ch.classList.add("active"); state.filter = ch.dataset.filter; renderChats();
      });
    });
    $("fav-add-btn").addEventListener("click", openFavPicker);
    $("group-create-btn").addEventListener("click", openGroupSheet);
    // Hamburger drawer (top-left, green) — tap outside or hamburger again closes.
    $("btn-hamburger").addEventListener("click", toggleDrawer);
    $("drawer-close").addEventListener("click", closeDrawer);
    $("drawer-overlay").addEventListener("click", closeDrawer);
    // Header
    $("btn-camera").addEventListener("click", function () { switchTab("calls"); showModal("New call", "<p>Search an exact username or email first, then call from their chat.</p>", "OK"); });
    // Top-right three-dot (thread header) AND the topbar ⋮ open the REAL
    // panel sidebar drawer — no custom menu, no back button, no
    // full-screen toggle. The drawer closes with its X, the overlay, or
    // the same button again. Settings lives on my avatar (top bar).
    $("thread-menu-btn").addEventListener("click", function (ev) { ev.stopPropagation(); toggleDrawer(); });
    var menuTop = $("btn-menu-top");
    if (menuTop) menuTop.addEventListener("click", function (ev) { ev.stopPropagation(); toggleDrawer(); });
    $("my-avatar").addEventListener("click", openSettings);
    // Contact search (username OR email)
    $("contact-search-btn").addEventListener("click", searchUser);
    $("contact-search-input").addEventListener("keydown", function (e) { if (e.key === "Enter") searchUser(); });
    // Thread
    $("thread-back").addEventListener("click", function () { state.openConv = null; if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null; } switchTab("chats"); renderChats(); });
    $("thread-peer").addEventListener("click", openRenameSheet);
    $("thread-avatar").addEventListener("click", openRenameSheet);
    $("btn-send").addEventListener("click", sendText);
    $("composer-input").addEventListener("keydown", function (e) { if (e.key === "Enter") sendText(); });
    $("composer-input").addEventListener("input", updateComposerToggle);
    $("btn-emoji").addEventListener("click", function () { showSheet($("emoji-sheet")); });
    $("btn-attach").addEventListener("click", openAttach);
    $("btn-camera-send").addEventListener("click", function () { handleAttach("camera"); });
    $("btn-voice").addEventListener("click", toggleVoice);
    $("media-send-btn").addEventListener("click", sendPendingMedia);
    document.querySelectorAll("#attach-sheet [data-attach]").forEach(function (b) { b.addEventListener("click", function () { handleAttach(b.dataset.attach); }); });
    document.querySelectorAll("#msg-menu [data-msg-act]").forEach(function (b) { b.addEventListener("click", function () { handleMsgAction(b.dataset.msgAct); }); });
    document.querySelectorAll("#chat-menu [data-chat-act]").forEach(function (b) { b.addEventListener("click", function () { handleChatAction(b.dataset.chatAct); }); });
    // Calls in thread (conversationId, not peer name)
    $("thread-voice-call").addEventListener("click", function () { if (state.openConv) startCall(state.openConv, "audio"); });
    $("thread-video-call").addEventListener("click", function () { if (state.openConv) startCall(state.openConv, "video"); });
    $("call-end").addEventListener("click", function () { endCall(false); });
    $("call-accept").addEventListener("click", function () { if (incomingCall) answerCall(incomingCall); });
    $("call-decline").addEventListener("click", function () {
      // Ringing incoming call (not yet answered): decline it, don't endCall.
      if (incomingCall && !activeCall) {
        var id = incomingCall.id;
        apiPatch("/api/chat-v2/calls/" + encodeURIComponent(id), { status: "declined" });
        incomingCall = null; incomingShownId = null;
        $("call-overlay").classList.add("hidden");
        fetchCalls();
        return;
      }
      endCall(true);
    });
    // Groups / favorites / rename
    $("group-create-confirm").addEventListener("click", createGroup);
    $("rename-save").addEventListener("click", saveRename);
    // Updates / channels
    $("my-status").addEventListener("click", function () {
      showModal("Post status", '<input id="status-text" type="text" placeholder="What\'s on your mind?" /><p class="hint">Disappears after 24 hours. Caption only.</p>', "Post", function () {
        var v = $("status-text").value.trim(); if (!v) return;
        apiPost("/api/chat-v2/status", { caption: v }).then(function () { renderUpdates(); });
      });
    });
    $("channels-view-more").addEventListener("click", function () {
      var showingAll = $("channels-view-more").textContent === "Show less";
      renderChannels(!showingAll);
    });
    $("channel-post-btn").addEventListener("click", postToChannel);
    // Settings
    $("settings-save").addEventListener("click", saveSettings);
    $("gate-login-btn").addEventListener("click", function () { goPanel("/login"); });
    // Network changes: net-off queue flushes automatically on net-on.
    window.addEventListener("online", function () { apiDown = false; setOfflineNote(); flushOutbox(); pollAll(); });
    window.addEventListener("offline", function () { setOfflineNote(); });
    // Disconnect / close: stamp last-seen now (keepalive survives pagehide).
    window.addEventListener("pagehide", sendOffline);
    window.addEventListener("beforeunload", sendOffline);
    document.addEventListener("visibilitychange", function () { if (!document.hidden) { flushOutbox(); pollAll(); } });
    // Deep link: panel Channels entry opens /chat-v2/index.html?view=channels
    var params = new URLSearchParams(window.location.search || "");
    var view = params.get("view");

    // Auth gate
    if (!getToken()) { showGate(); return; }
    api("/api/auth/me").then(function (j) {
      if (!j || (!j.email && !j.user)) { showGate(); return; }
      var authUser = j.user || j;
      // Identity from the chat-v2 contract; fall back to the panel auth user.
      api("/api/chat-v2/me").then(function (m2) {
        me = m2 || authUser;
        me.username = me.username || (me.email ? me.email.split("@")[0] : "");
        outbox = loadOutbox(); // per-user key; wipes the previous account's outbox
        $("main").classList.remove("hidden");
        buildPanelMenu(); // re-build now that me is known (Channels: main admin only)
        renderMyAvatar();
        $("my-presence").textContent = navigator.onLine ? "online" : "offline";
        $("my-presence").classList.toggle("presence-online", navigator.onLine);
        renderChats(); renderCalls(); renderUpdates();
        loadContacts();
        registerSW();
        heartbeat(); // once on load
        pollAll(); flushOutbox(); fetchCalls();
        setInterval(pollAll, POLL_MS);
        setInterval(heartbeat, HEARTBEAT_MS);
        if (view === "channels") switchTab("updates");
        if (navigator.serviceWorker && navigator.serviceWorker.controller) {
          try { navigator.serviceWorker.controller.postMessage({ type: "get-pending" }); } catch (e) {}
        }
      });
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
