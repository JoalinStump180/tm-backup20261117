// ==UserScript==
// @name         IDB Hub Snap Tester
// @namespace    http://tampermonkey.net/
// @version      1.0.0
// @description  Test the postMessage IDB hub bridge and snapshot helpers on any page
// @match        *://*/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  "use strict";

  const HUB_ORIGIN = "http://localhost:8080";
  const HUB_URL = `${HUB_ORIGIN}/hub.html`;
  const HUB_CHANNEL = "idb-hub";
  const HUB_TIMEOUT_MS = 5000;

  let hubIframe = null;
  let hubReady = false;
  let hubReadyPromise = null;
  const hubPending = new Map();
  let hubListenerBound = false;

  function ensureHubBridge() {
    if (!hubIframe || !hubIframe.isConnected) {
      hubIframe = document.createElement("iframe");
      hubIframe.src = HUB_URL;
      hubIframe.style.display = "none";
      hubIframe.setAttribute("aria-hidden", "true");
      (document.body || document.documentElement).appendChild(hubIframe);
    }

    if (hubListenerBound) return;
    hubListenerBound = true;

    window.addEventListener("message", (event) => {
      if (event.origin !== HUB_ORIGIN) return;
      if (hubIframe && hubIframe.contentWindow && event.source !== hubIframe.contentWindow) return;

      const msg = event.data;
      if (!msg || typeof msg !== "object" || msg.channel !== HUB_CHANNEL) return;

      if (msg.type === "hub-ready") {
        hubReady = true;
        return;
      }

      const entry = hubPending.get(msg.reqId);
      if (!entry) return;
      clearTimeout(entry.timer);
      hubPending.delete(msg.reqId);

      if (msg.ok) entry.resolve(msg.data);
      else entry.reject(new Error(msg.error || "Hub operation failed"));
    });
  }

  function waitForHub() {
    ensureHubBridge();
    if (hubReady) return Promise.resolve();
    if (hubReadyPromise) return hubReadyPromise;

    hubReadyPromise = new Promise((resolve, reject) => {
      const deadline = setTimeout(() => {
        hubReadyPromise = null;
        reject(new Error("Timed out waiting for hub-ready"));
      }, HUB_TIMEOUT_MS);

      const onMessage = (event) => {
        if (event.origin !== HUB_ORIGIN) return;
        if (hubIframe && hubIframe.contentWindow && event.source !== hubIframe.contentWindow) return;
        const msg = event.data;
        if (msg && typeof msg === "object" && msg.channel === HUB_CHANNEL && msg.type === "hub-ready") {
          clearTimeout(deadline);
          window.removeEventListener("message", onMessage);
          hubReady = true;
          hubReadyPromise = null;
          resolve();
        }
      };

      window.addEventListener("message", onMessage);
    });

    return hubReadyPromise;
  }

  async function callHub(op, payload = {}) {
    await waitForHub();
    if (!hubIframe || !hubIframe.contentWindow) {
      throw new Error("Hub iframe unavailable");
    }

    const reqId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        hubPending.delete(reqId);
        reject(new Error(`Hub timeout on ${op}`));
      }, HUB_TIMEOUT_MS);

      hubPending.set(reqId, { resolve, reject, timer });
      hubIframe.contentWindow.postMessage(
        { channel: HUB_CHANNEL, reqId, op, payload },
        HUB_ORIGIN
      );
    });
  }

  function snapKey(videoId, slot) {
    return videoId + "|" + slot;
  }

  async function getSnap(videoId, slot) {
    return await callHub("get", { key: snapKey(videoId, slot) });
  }

  async function putSnap(row) {
    await callHub("put", { record: row });
  }

  async function allSnaps() {
    const rows = await callHub("getAll");
    return Array.isArray(rows) ? rows : [];
  }

  async function snapsFor(videoId) {
    const rows = await allSnaps();
    return rows.filter((r) => r.videoId === videoId).sort((a, b) => a.slot - b.slot);
  }

  async function deleteWhere(pred) {
    const rows = await allSnaps();
    const toDelete = rows.filter((row) => pred(row));
    for (const row of toDelete) {
      if (row && row.key) {
        await callHub("delete", { key: row.key });
      }
    }
    return toDelete.length;
  }

  // Expose helpers in console for quick experimentation
  window.snapHub = {
    snapKey,
    getSnap,
    putSnap,
    allSnaps,
    snapsFor,
    deleteWhere,
  };

  // --- Minimal On-Page Test HUD ---
  function mountTestHud() {
    if (document.getElementById("tm-snap-hud")) return;

    const box = document.createElement("div");
    box.id = "tm-snap-hud";
    box.style.cssText = [
      "position:fixed",
      "bottom:16px",
      "right:16px",
      "z-index:2147483647",
      "width:300px",
      "background:#14161a",
      "color:#f1f5f9",
      "border:1px solid #2d333b",
      "border-radius:10px",
      "padding:12px",
      "font:12px/1.4 monospace",
      "box-shadow:0 8px 24px rgba(0,0,0,.45)",
    ].join(";");

    box.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <strong>IDB Hub Playground</strong>
        <button id="tm-hud-close" style="background:none;border:none;color:#94a3b8;cursor:pointer;">✕</button>
      </div>
      <div style="display:flex;gap:6px;margin-bottom:8px;">
        <input id="tm-vid" value="demo-video" style="flex:1;padding:4px 6px;background:#0b0d10;color:#fff;border:1px solid #334155;border-radius:4px;" />
        <input id="tm-slot" type="number" value="1" min="1" style="width:54px;padding:4px 6px;background:#0b0d10;color:#fff;border:1px solid #334155;border-radius:4px;" />
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:8px;">
        <button id="tm-put" style="padding:5px;background:#2563eb;color:#fff;border:none;border-radius:4px;cursor:pointer;">putSnap()</button>
        <button id="tm-get" style="padding:5px;background:#334155;color:#fff;border:none;border-radius:4px;cursor:pointer;">getSnap()</button>
        <button id="tm-for" style="padding:5px;background:#334155;color:#fff;border:none;border-radius:4px;cursor:pointer;">snapsFor()</button>
        <button id="tm-del" style="padding:5px;background:#991b1b;color:#fff;border:none;border-radius:4px;cursor:pointer;">delete slot&gt;1</button>
      </div>
      <pre id="tm-out" style="margin:0;max-height:140px;overflow:auto;background:#0b0d10;padding:8px;border-radius:6px;color:#a5f3fc;">Ready. Open DevTools console or click buttons.</pre>
    `;

    (document.body || document.documentElement).appendChild(box);

    const out = box.querySelector("#tm-out");
    const vidEl = box.querySelector("#tm-vid");
    const slotEl = box.querySelector("#tm-slot");
    const log = (val) => {
      out.textContent = typeof val === "string" ? val : JSON.stringify(val, null, 2);
    };

    box.querySelector("#tm-hud-close").addEventListener("click", () => box.remove());

    box.querySelector("#tm-put").addEventListener("click", async () => {
      try {
        const videoId = vidEl.value.trim() || "demo-video";
        const slot = Number(slotEl.value) || 1;
        const record = {
          key: snapKey(videoId, slot),
          videoId,
          slot,
          timestampSec: Math.floor(performance.now() / 1000),
          savedAt: new Date().toISOString(),
        };
        await putSnap(record);
        log({ saved: record });
      } catch (err) {
        log(`Error: ${err.message}`);
      }
    });

    box.querySelector("#tm-get").addEventListener("click", async () => {
      try {
        const videoId = vidEl.value.trim() || "demo-video";
        const slot = Number(slotEl.value) || 1;
        log(await getSnap(videoId, slot));
      } catch (err) {
        log(`Error: ${err.message}`);
      }
    });

    box.querySelector("#tm-for").addEventListener("click", async () => {
      try {
        const videoId = vidEl.value.trim() || "demo-video";
        log(await snapsFor(videoId));
      } catch (err) {
        log(`Error: ${err.message}`);
      }
    });

    box.querySelector("#tm-del").addEventListener("click", async () => {
      try {
        const videoId = vidEl.value.trim() || "demo-video";
        const removed = await deleteWhere((r) => r.videoId === videoId && r.slot > 1);
        log({ deletedCount: removed });
      } catch (err) {
        log(`Error: ${err.message}`);
      }
    });
  }

  mountTestHud();
})();