(async () => {
  const enabled = document.getElementById("enabled-toggle");
  const panel = document.getElementById("panel-toggle");

  const state = await chrome.storage.local.get(["enabled", "panelVisible"]);
  enabled.checked = state.enabled !== false;
  panel.checked = state.panelVisible !== false;

  enabled.addEventListener("change", () => {
    chrome.storage.local.set({ enabled: enabled.checked });
  });
  panel.addEventListener("change", () => {
    chrome.storage.local.set({ panelVisible: panel.checked });
  });
})();
