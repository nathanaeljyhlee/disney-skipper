// Main-world script: reads time from mp.timeline.info.playheadPositionMs,
// seeks via mp.seek(ms). Renders an editable panel; edits sync to chrome.storage
// via the bridge. Show/hide panel + global enable controlled from popup.
(() => {
  const SKIP_BUFFER = 0.4;
  const SAVE_DEBOUNCE_MS = 350;
  const SEEK_LAND_TOLERANCE_SEC = 0.3;
  const SEEK_STALL_TIMEOUT_MS = 5000;
  const PROGRESS_EPSILON_SEC = 0.05;

  const STATE = {
    enabled: true,
    panelVisible: true,
    mp: null,
    uuid: null,
    ranges: [],
    skipsByUuid: null,
    // Disney's player can take 1-3s to apply a seek; meanwhile the playhead may
    // briefly snap back to a keyframe inside the skip range. pendingSkip blocks
    // re-triggering until the seek actually lands, killing the stutter loop.
    pendingSkip: null,
    lastT: NaN,
    skipBackoffUntil: 0,
  };

  const log = (...a) => console.log("[d+skipper]", ...a);

  // ---------- time / skip logic ----------

  function uuidFromUrl() {
    const m = location.pathname.match(/\/play\/([0-9a-f-]{8,})/i);
    return m ? m[1] : null;
  }

  function refreshRangesFromStorage() {
    const uuid = uuidFromUrl();
    const ranges = (uuid && STATE.skipsByUuid && STATE.skipsByUuid[uuid]) ? STATE.skipsByUuid[uuid] : [];
    const uuidChanged = uuid !== STATE.uuid;
    STATE.uuid = uuid;
    STATE.ranges = ranges.slice();
    if (uuidChanged) log("uuid →", uuid, `(${ranges.length} range(s))`);
  }

  function currentTimeSec() {
    const info = STATE.mp?.timeline?.info;
    if (!info || typeof info.playheadPositionMs !== "number") return NaN;
    return info.playheadPositionMs / 1000;
  }

  function maybeSkip() {
    if (!STATE.enabled || !STATE.mp || !STATE.ranges?.length) return;
    const t = currentTimeSec();
    if (!isFinite(t)) return;
    const now = performance.now();

    if (STATE.pendingSkip) {
      const p = STATE.pendingSkip;
      if (t >= p.target - SEEK_LAND_TOLERANCE_SEC) {
        STATE.pendingSkip = null;
      } else if (isFinite(STATE.lastT) && t < STATE.lastT - 1) {
        STATE.pendingSkip = null;
      } else {
        if (t > p.lastObservedT + PROGRESS_EPSILON_SEC) {
          p.lastObservedT = t;
          p.lastProgressAt = now;
        }
        if (now - p.lastProgressAt > SEEK_STALL_TIMEOUT_MS) {
          log("skip STALLED at", t.toFixed(2) + "s (target " + p.target.toFixed(2) + "s)");
          flashPanel("⚠ skip stalled — player not responding");
          STATE.pendingSkip = null;
          STATE.skipBackoffUntil = now + SEEK_STALL_TIMEOUT_MS;
        }
        STATE.lastT = t;
        return;
      }
    }

    STATE.lastT = t;
    if (now < STATE.skipBackoffUntil) return;

    for (const r of STATE.ranges) {
      if (r.start >= r.end) continue;
      if (t >= r.start && t < r.end) {
        const targetSec = r.end + SKIP_BUFFER;
        STATE.pendingSkip = {
          target: targetSec,
          lastObservedT: t,
          lastProgressAt: now,
        };
        log("skip", r.label || "(unnamed)", `${t.toFixed(2)}s → ${targetSec}s`);
        try {
          STATE.mp.seek(Math.round(targetSec * 1000));
          flashPanel(r.label);
        } catch (e) {
          log("seek failed", e);
          STATE.pendingSkip = null;
          flashPanel("⚠ seek failed");
        }
        return;
      }
    }
  }

  function bindToPlayer() {
    const dwp = document.querySelector("disney-web-player");
    const mp = dwp?.mediaPlayer;
    if (!mp || !mp.timeline) return false;
    if (STATE.mp === mp) return true;
    STATE.mp = mp;
    log("bound to mediaPlayer");
    renderPanel();
    maybeSkip();
    return true;
  }

  let lastUrl = location.href;
  function startWatching() {
    bindToPlayer();
    setInterval(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        refreshRangesFromStorage();
        if (!isEditingPanel()) renderPanel();
      }
      bindToPlayer();
      maybeSkip();
    }, 250);
    log("watcher started");
  }

  function patchHistory() {
    const fire = () => setTimeout(() => { refreshRangesFromStorage(); renderPanel(); }, 0);
    const push = history.pushState;
    const replace = history.replaceState;
    history.pushState = function (...a) { const r = push.apply(this, a); fire(); return r; };
    history.replaceState = function (...a) { const r = replace.apply(this, a); fire(); return r; };
    window.addEventListener("popstate", fire);
  }

  // ---------- formatting ----------

  function parseTime(s) {
    s = String(s).trim();
    if (!s) return NaN;
    if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
    const parts = s.split(":");
    if (parts.some(p => !/^\d+(\.\d+)?$/.test(p))) return NaN;
    if (parts.length === 2) return (+parts[0]) * 60 + (+parts[1]);
    if (parts.length === 3) return (+parts[0]) * 3600 + (+parts[1]) * 60 + (+parts[2]);
    return NaN;
  }

  function fmtMSS(s) {
    if (!isFinite(s) || s < 0) s = 0;
    const m = Math.floor(s / 60);
    const sec = Math.floor(s - m * 60);
    return `${m}:${sec.toString().padStart(2, "0")}`;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // ---------- save / sync ----------

  let saveTimer = null;
  function saveSkipsDebounced() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!STATE.uuid || !STATE.skipsByUuid) return;
      const merged = { ...STATE.skipsByUuid };
      if (STATE.ranges.length) merged[STATE.uuid] = STATE.ranges.slice();
      else delete merged[STATE.uuid];
      window.postMessage({ type: "d+skipper:save-skips", data: merged }, "*");
    }, SAVE_DEBOUNCE_MS);
  }

  function saveEnabled(v) {
    window.postMessage({ type: "d+skipper:save-enabled", value: !!v }, "*");
  }

  // ---------- panel UI ----------

  let panelEl, panelStatus, panelList, panelFlash, panelToggle;
  function ensurePanel() {
    if (panelEl) return;
    panelEl = document.createElement("div");
    panelEl.id = "dpskip-panel";
    Object.assign(panelEl.style, {
      position: "fixed", top: "12px", right: "12px",
      zIndex: 2147483647,
      background: "rgba(0,0,0,0.82)", color: "#fff",
      font: "12px/1.4 system-ui, sans-serif",
      padding: "8px 10px", borderRadius: "8px",
      width: "320px", maxHeight: "70vh", overflowY: "auto",
      pointerEvents: "auto",
      border: "1px solid #1d1fff",
      boxShadow: "0 4px 12px rgba(0,0,0,0.4)",
    });
    panelEl.innerHTML = `
      <style>
        #dpskip-panel * { box-sizing: border-box; }
        #dpskip-panel header { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
        #dpskip-panel header strong { flex: 1; }
        #dpskip-panel label.toggle { cursor: pointer; user-select: none; }
        #dpskip-panel #dpskip-status { opacity: 0.75; font-size: 11px; margin-bottom: 6px; }
        #dpskip-panel ul { margin: 0; padding: 0; list-style: none; }
        #dpskip-panel li.row { display: flex; align-items: center; gap: 4px; margin: 4px 0; }
        #dpskip-panel li.row input {
          background: rgba(255,255,255,0.08);
          color: #fff;
          border: 1px solid rgba(255,255,255,0.18);
          padding: 3px 5px;
          font: 11px/1.2 ui-monospace, Consolas, monospace;
          border-radius: 3px;
          min-width: 0;
        }
        #dpskip-panel li.row input.time { width: 56px; text-align: center; }
        #dpskip-panel li.row input.label { flex: 1; min-width: 0; font-family: system-ui, sans-serif; }
        #dpskip-panel li.row input.invalid { border-color: #ff6b6b; background: rgba(255,107,107,0.12); }
        #dpskip-panel li.row button.del {
          background: transparent; color: #ff8a8a; border: 0; cursor: pointer;
          padding: 2px 6px; font-size: 14px; line-height: 1;
        }
        #dpskip-panel li.row button.del:hover { color: #ff5a5a; }
        #dpskip-panel .actions { display: flex; gap: 6px; margin-top: 6px; }
        #dpskip-panel .actions button {
          background: rgba(255,255,255,0.08);
          color: #fff;
          border: 1px solid rgba(255,255,255,0.18);
          padding: 4px 8px;
          font: 11px system-ui, sans-serif;
          border-radius: 3px;
          cursor: pointer;
        }
        #dpskip-panel .actions button:hover { background: rgba(255,255,255,0.15); }
        #dpskip-panel #dpskip-flash { margin-top: 6px; color: #7fff7f; height: 14px; font-size: 11px; }
        #dpskip-panel .empty { opacity: 0.6; padding: 4px 0; }
      </style>
      <header>
        <strong>D+ Skipper</strong>
        <label class="toggle"><input type="checkbox" id="dpskip-toggle"> on</label>
      </header>
      <div id="dpskip-status"></div>
      <ul id="dpskip-list"></ul>
      <div class="actions">
        <button id="dpskip-add">+ add range</button>
        <button id="dpskip-copy">copy json</button>
      </div>
      <div id="dpskip-flash"></div>
    `;
    document.body.appendChild(panelEl);
    panelStatus = panelEl.querySelector("#dpskip-status");
    panelList = panelEl.querySelector("#dpskip-list");
    panelFlash = panelEl.querySelector("#dpskip-flash");
    panelToggle = panelEl.querySelector("#dpskip-toggle");

    panelToggle.addEventListener("change", () => {
      STATE.enabled = panelToggle.checked;
      saveEnabled(panelToggle.checked);
    });
    panelEl.querySelector("#dpskip-add").addEventListener("click", () => {
      const now = isFinite(currentTimeSec()) ? Math.floor(currentTimeSec()) : 0;
      STATE.ranges.push({ start: now, end: now + 30, label: "" });
      renderPanel();
      saveSkipsDebounced();
    });
    panelEl.querySelector("#dpskip-copy").addEventListener("click", () => {
      const out = STATE.skipsByUuid ? { ...STATE.skipsByUuid } : {};
      if (STATE.uuid) out[STATE.uuid] = STATE.ranges.slice();
      navigator.clipboard.writeText(JSON.stringify(out, null, 2)).then(() => {
        flashPanel("copied to clipboard");
      }).catch(e => log("copy failed", e));
    });
  }

  function isEditingPanel() {
    const a = document.activeElement;
    return panelEl && panelEl.contains(a) && a.tagName === "INPUT";
  }

  function renderPanel() {
    ensurePanel();

    panelEl.style.display = (STATE.panelVisible && STATE.uuid) ? "block" : "none";
    if (!STATE.panelVisible || !STATE.uuid) return;

    panelToggle.checked = STATE.enabled;

    const bound = !!STATE.mp;
    const skipsLoaded = !!STATE.skipsByUuid;
    let note = "";
    if (!skipsLoaded) note = " (loading…)";
    else if (!bound) note = " (waiting for player)";
    panelStatus.textContent = `${STATE.uuid.slice(0, 8)}… — ${STATE.ranges.length} range(s)${note}`;

    if (isEditingPanel()) return;

    panelList.innerHTML = "";
    if (!STATE.ranges.length) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = "no ranges — click + add range";
      panelList.appendChild(li);
      return;
    }
    STATE.ranges.forEach((r, i) => {
      const li = document.createElement("li");
      li.className = "row";
      li.dataset.idx = i;
      li.innerHTML = `
        <input class="time" data-field="start" value="${fmtMSS(r.start)}" title="start (m:ss or seconds)">
        <span>–</span>
        <input class="time" data-field="end" value="${fmtMSS(r.end)}" title="end (m:ss or seconds)">
        <input class="label" data-field="label" value="${escapeHtml(r.label || "")}" title="label">
        <button class="del" title="delete range">×</button>
      `;
      panelList.appendChild(li);
    });
  }

  function flashPanel(label) {
    if (!panelFlash) return;
    panelFlash.textContent = label || "";
    clearTimeout(flashPanel._t);
    flashPanel._t = setTimeout(() => { panelFlash.textContent = ""; }, 2000);
  }

  // Event delegation for row inputs / delete buttons.
  function attachPanelDelegates() {
    panelEl.addEventListener("input", (e) => {
      const inp = e.target;
      if (!inp.matches("li.row input")) return;
      const li = inp.closest("li.row");
      const idx = +li.dataset.idx;
      const field = inp.dataset.field;
      const r = STATE.ranges[idx];
      if (!r) return;
      if (field === "label") {
        r.label = inp.value;
        inp.classList.remove("invalid");
      } else {
        const v = parseTime(inp.value);
        if (isFinite(v) && v >= 0) {
          r[field] = v;
          inp.classList.remove("invalid");
        } else {
          inp.classList.add("invalid");
          return;
        }
      }
      saveSkipsDebounced();
    });
    panelEl.addEventListener("click", (e) => {
      const btn = e.target.closest("button.del");
      if (!btn) return;
      const li = btn.closest("li.row");
      const idx = +li.dataset.idx;
      STATE.ranges.splice(idx, 1);
      renderPanel();
      saveSkipsDebounced();
    });
  }

  // ---------- init ----------

  function init() {
    log("main-world starting");
    ensurePanel();
    attachPanelDelegates();

    window.addEventListener("message", (e) => {
      if (e.source !== window) return;
      if (e.data && e.data.type === "d+skipper:state") {
        STATE.skipsByUuid = e.data.skips || {};
        STATE.panelVisible = e.data.panelVisible !== false;
        STATE.enabled = e.data.enabled !== false;
        refreshRangesFromStorage();
        if (!isEditingPanel()) renderPanel();
        else if (panelEl) panelEl.style.display = STATE.panelVisible ? "block" : "none";
      }
    });

    window.postMessage({ type: "d+skipper:request-state" }, "*");

    patchHistory();
    refreshRangesFromStorage();
    startWatching();
    log("ready");
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
