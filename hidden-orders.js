/* Hidden Orders — order long-press -> "Move to Hidden".
   Hidden orders History + Dashboard lists mein show nahi hote.
   Search mein 3114 type karne par Hidden section ka button aata hai,
   wahan se hidden orders khulte hain aur Unhide bhi hota hai.
   Ye file kabhi koi order place/execute/delete nahi karti. */
(function () {
  if (window.__a4HiddenInstalled) return;
  window.__a4HiddenInstalled = true;
  var ROUTE = "/hidden-orders";
  var CODE = "3114";
  var hiddenIds = new Set();
  var hiddenItems = [];

  function token() { try { return localStorage.getItem("a4s_token") || localStorage.getItem("token") || ""; } catch (e) { return ""; } }
  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ Authorization: "Bearer " + token() },
      opts.body ? { "Content-Type": "application/json" } : {}, opts.headers || {});
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) throw new Error(d.error || ("Server error " + r.status));
        return d;
      });
    });
  }
  function el(tag, css, text) { var n = document.createElement(tag); if (css) n.style.cssText = css; if (text != null) n.textContent = text; return n; }
  var BTN = "padding:10px 16px;border:0;border-radius:10px;background:#00ff88;color:#000;font-weight:800;cursor:pointer;font-size:14px;";
  var BTN2 = "padding:9px 14px;border:1px solid #444;border-radius:10px;background:transparent;color:#fff;font-weight:700;cursor:pointer;font-size:13px;";
  function toast(msg) {
    var t = el("div", "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:100000;background:#14142a;color:#fff;border:1px solid #8b5cf6;border-radius:12px;padding:14px 18px;font-weight:700;font-size:14px;max-width:92vw;text-align:center;box-shadow:0 8px 30px rgba(0,0,0,.6);", msg);
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 5000);
  }

  /* ---------- hide rows everywhere (History + Dashboard) ---------- */
  function campaignIdOf(a) {
    var m = (a.getAttribute("href") || "").match(/^\/history\/(\d+)\/?$/);
    return m ? Number(m[1]) : null;
  }
  function applyHiding() {
    if (location.pathname === ROUTE) return;
    document.querySelectorAll('a[href^="/history/"]').forEach(function (a) {
      var id = campaignIdOf(a);
      if (id == null) return;
      if (hiddenIds.has(id)) { a.style.display = "none"; a.dataset.a4HiddenRow = "1"; }
      else if (a.dataset.a4HiddenRow) { a.style.display = ""; delete a.dataset.a4HiddenRow; }
    });
  }
  function refresh() {
    if (!token()) return Promise.resolve();
    return api("/api/hidden-orders").then(function (d) {
      hiddenItems = d.items || [];
      hiddenIds = new Set((d.ids || []).map(Number));
      applyHiding();
    }).catch(function () {});
  }

  /* ---------- long-press menu: Move to Hidden ---------- */
  var pressTimer = null, pressX = 0, pressY = 0, justLongPressed = 0;
  function rowAnchor(target) {
    var a = target && target.closest ? target.closest('a[href^="/history/"]') : null;
    if (!a || campaignIdOf(a) == null) return null;
    if (a.closest("#a4-hidden-page")) return null;
    return a;
  }
  function openMenu(a) {
    var id = campaignIdOf(a);
    var title = (a.innerText || "").trim().split("\n").filter(Boolean).slice(0, 3).join(" · ").slice(0, 160);
    var overlay = el("div", "position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.72);display:flex;align-items:flex-end;justify-content:center;padding:16px;");
    var card = el("div", "background:#0b0b14;border:1px solid #8b5cf6;border-radius:16px;padding:20px;width:100%;max-width:420px;color:#fff;");
    card.appendChild(el("div", "font-size:17px;font-weight:900;margin-bottom:6px;", "Order options"));
    if (title) card.appendChild(el("div", "font-size:13px;color:#bbb;margin-bottom:14px;word-break:break-word;", title));
    var hide = el("button", "width:100%;padding:14px;border:0;border-radius:12px;background:#8b5cf6;color:#fff;font-weight:900;cursor:pointer;font-size:15px;margin-bottom:10px;",
      "🙈 Move to Hidden");
    hide.onclick = function () {
      hide.disabled = true; hide.textContent = "Hide ho raha hai…";
      api("/api/hidden-orders", {
        method: "POST",
        body: JSON.stringify({ campaignId: id, snapshot: { title: title, href: "/history/" + id } }),
      }).then(function () {
        overlay.remove();
        return refresh();
      }).then(function () {
        toast("🙈 Order Hidden mein chala gaya. Search mein " + CODE + " likho to Hidden section khulega.");
      }).catch(function (e) { hide.disabled = false; hide.textContent = "🙈 Move to Hidden"; toast(e.message); });
    };
    var cancel = el("button", BTN2 + "width:100%;padding:12px;", "Cancel");
    cancel.onclick = function () { overlay.remove(); };
    card.appendChild(hide); card.appendChild(cancel);
    overlay.appendChild(card);
    overlay.onclick = function (e) { if (e.target === overlay) overlay.remove(); };
    document.body.appendChild(overlay);
  }
  document.addEventListener("pointerdown", function (e) {
    var a = rowAnchor(e.target);
    if (!a) return;
    pressX = e.clientX; pressY = e.clientY;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(function () {
      justLongPressed = Date.now();
      try { navigator.vibrate && navigator.vibrate(15); } catch (err) {}
      openMenu(a);
    }, 650);
  }, true);
  ["pointerup", "pointercancel"].forEach(function (ev) {
    document.addEventListener(ev, function () { clearTimeout(pressTimer); }, true);
  });
  document.addEventListener("pointermove", function (e) {
    if (Math.abs(e.clientX - pressX) > 12 || Math.abs(e.clientY - pressY) > 12) clearTimeout(pressTimer);
  }, true);
  document.addEventListener("contextmenu", function (e) {
    var a = rowAnchor(e.target);
    if (!a) return;
    e.preventDefault();
    justLongPressed = Date.now();
    openMenu(a);
  }, true);
  document.addEventListener("click", function (e) {
    if (Date.now() - justLongPressed < 600 && rowAnchor(e.target)) {
      e.preventDefault(); e.stopPropagation();
    }
  }, true);

  /* ---------- search code 3114 -> Hidden section button ---------- */
  function checkSearch(input) {
    var old = document.getElementById("a4-hidden-code-btn");
    if (!input || (input.value || "").trim() !== CODE) { if (old) old.remove(); return; }
    if (old) return;
    var b = el("button", "position:fixed;left:50%;transform:translateX(-50%);bottom:96px;z-index:99998;padding:15px 22px;border:2px solid #8b5cf6;border-radius:14px;background:#14142a;color:#fff;font-weight:900;cursor:pointer;font-size:16px;box-shadow:0 10px 34px rgba(0,0,0,.65);",
      "🙈 Hidden Orders (" + hiddenIds.size + ") — Open Karo");
    b.id = "a4-hidden-code-btn";
    b.type = "button";
    b.onclick = function () {
      b.remove();
      history.pushState({}, "", ROUTE);
      window.dispatchEvent(new PopStateEvent("popstate"));
      renderPage();
    };
    document.body.appendChild(b);
    refresh().then(function () {
      if (document.body.contains(b)) b.textContent = "🙈 Hidden Orders (" + hiddenIds.size + ") — Open Karo";
    });
  }
  document.addEventListener("input", function (e) {
    var t = e.target;
    if (t && t.tagName === "INPUT" && /search/i.test(t.placeholder || "")) checkSearch(t);
  }, true);

  /* ---------- Hidden section page ---------- */
  function renderPage() {
    var old = document.getElementById("a4-hidden-page");
    if (location.pathname !== ROUTE) { if (old) old.remove(); applyHiding(); return; }
    if (!old) {
      old = el("div", "position:fixed;inset:0;z-index:99990;background:#080814;overflow-y:auto;padding:20px 14px 60px;color:#fff;");
      old.id = "a4-hidden-page";
      document.body.appendChild(old);
    }
    old.innerHTML = "";
    var wrap = el("div", "max-width:860px;margin:0 auto;");
    var head = el("div", "display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:6px;");
    head.appendChild(el("div", "font-size:26px;font-weight:900;flex:1;", "🙈 Hidden Orders"));
    var back = el("button", BTN2, "← Wapas");
    back.onclick = function () { history.back(); };
    head.appendChild(back);
    wrap.appendChild(head);
    wrap.appendChild(el("div", "color:#bbb;font-size:14px;line-height:1.6;margin-bottom:18px;",
      "Ye orders History aur Dashboard mein show nahi hote. Yahan se order open kar sakte ho, ya Unhide karke wapas list mein la sakte ho."));
    var list = el("div", "", "Loading…");
    wrap.appendChild(list);
    old.appendChild(wrap);
    refresh().then(function () {
      list.innerHTML = "";
      if (!hiddenItems.length) {
        list.appendChild(el("div", "border:1px dashed #444;border-radius:14px;padding:26px;text-align:center;color:#999;",
          "Abhi koi hidden order nahi. History mein kisi order ko long-press karke \"Move to Hidden\" dabao."));
        return;
      }
      hiddenItems.forEach(function (item) {
        var snap = item.snapshot || {};
        var card = el("div", "border:1px solid #2a2a3a;background:#0e0e1a;border-radius:14px;padding:16px;margin-bottom:12px;");
        card.appendChild(el("div", "font-weight:800;font-size:15px;word-break:break-word;",
          snap.title || ("Order #" + item.campaignId)));
        card.appendChild(el("div", "color:#999;font-size:13px;margin-top:6px;",
          "Order #" + item.campaignId + (item.hiddenAt ? " · Hidden: " + new Date(item.hiddenAt).toLocaleString("en-GB", { timeZone: "Asia/Karachi", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true }) + " PKT" : "")));
        var actions = el("div", "display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;");
        var open = el("button", BTN, "Order Open Karo");
        open.onclick = function () {
          history.pushState({}, "", "/history/" + item.campaignId);
          window.dispatchEvent(new PopStateEvent("popstate"));
          renderPage();
        };
        var unhide = el("button", BTN2, "👁 Unhide");
        unhide.onclick = function () {
          unhide.disabled = true;
          api("/api/hidden-orders/" + item.campaignId, { method: "DELETE" }).then(function () {
            toast("👁 Order wapas History/Dashboard mein show hoga.");
            renderPage();
          }).catch(function (e) { unhide.disabled = false; toast(e.message); });
        };
        actions.appendChild(open); actions.appendChild(unhide);
        card.appendChild(actions);
        list.appendChild(card);
      });
    });
  }

  /* ---------- boot ---------- */
  var lastPath = "";
  function tick() {
    applyHiding();
    if (location.pathname !== lastPath) { lastPath = location.pathname; renderPage(); refresh(); }
  }
  new MutationObserver(function () { tick(); }).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("popstate", tick);
  setInterval(refresh, 60000);
  tick(); refresh();
})();
