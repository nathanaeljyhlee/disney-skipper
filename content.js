// Bridge (ISOLATED world): owns chrome.storage as source of truth.
// On first run, seeds storage from skips.json. Broadcasts state to main.js
// via window.postMessage. Listens for save messages from main.js and from
// popup-driven storage changes.
(() => {
  const K_SKIPS = "skips";
  const K_PANEL = "panelVisible";
  const K_ENABLED = "enabled";

  async function loadSeedSkips() {
    try {
      const res = await fetch(chrome.runtime.getURL("skips.json"));
      const data = await res.json();
      return Object.fromEntries(
        Object.entries(data).filter(([k]) => !k.startsWith("_"))
      );
    } catch (e) {
      console.error("[d+skipper bridge] failed to read skips.json", e);
      return {};
    }
  }

  async function initStorage() {
    const stored = await chrome.storage.local.get([K_SKIPS, K_PANEL, K_ENABLED]);
    const updates = {};
    if (!stored[K_SKIPS]) updates[K_SKIPS] = await loadSeedSkips();
    if (stored[K_PANEL] === undefined) updates[K_PANEL] = true;
    if (stored[K_ENABLED] === undefined) updates[K_ENABLED] = true;
    if (Object.keys(updates).length) await chrome.storage.local.set(updates);
  }

  async function broadcastState() {
    const s = await chrome.storage.local.get([K_SKIPS, K_PANEL, K_ENABLED]);
    window.postMessage({
      type: "d+skipper:state",
      skips: s[K_SKIPS] || {},
      panelVisible: s[K_PANEL] !== false,
      enabled: s[K_ENABLED] !== false,
    }, "*");
  }

  window.addEventListener("message", async (e) => {
    if (e.source !== window) return;
    const msg = e.data;
    if (!msg || typeof msg.type !== "string") return;
    if (msg.type === "d+skipper:request-state") {
      await broadcastState();
    } else if (msg.type === "d+skipper:save-skips") {
      await chrome.storage.local.set({ [K_SKIPS]: msg.data || {} });
    } else if (msg.type === "d+skipper:save-enabled") {
      await chrome.storage.local.set({ [K_ENABLED]: !!msg.value });
    }
  });

  chrome.storage.onChanged.addListener((_changes, area) => {
    if (area === "local") broadcastState();
  });

  initStorage().then(broadcastState);
  console.log("[d+skipper bridge] ready");
})();
