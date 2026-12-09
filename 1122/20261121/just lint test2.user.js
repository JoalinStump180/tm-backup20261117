// ==UserScript==
// @name         just lint test2

// @namespace    local.yt-cue-snaps
// @version      0.4.0
// @description  Site-agnostic video frame capture with site/range rules, tn_cover, display exclusion filters, and image-area fold/unfold toggles.
// @match        https://*/*
// @match        http://*/*
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      *
// @run-at       document-idle
// ==/UserScript==
// --- Dirty cache for loadSnaps / allSnaps ---
  let cachedSnapsRows = null;
  let cachedSnapsKey = "";

  function loadSnaps(forceReload = false) {
    const curKey = `${location.href}|${videoIdFromLocation()}`;
    if (!forceReload && cachedSnapsRows !== null && cachedSnapsKey === curKey) {
      return cachedSnapsRows;
    }
    try {
      const rows = GM_getValue(SNAPS_KEY, []);
      cachedSnapsRows = Array.isArray(rows) ? rows : [];
    } catch {
      cachedSnapsRows = [];
    }
    cachedSnapsKey = curKey;
    return cachedSnapsRows;
  }

  function saveSnaps(rows) {
    cachedSnapsRows = Array.isArray(rows) ? rows : [];
    cachedSnapsKey = `${location.href}|${videoIdFromLocation()}`;
    GM_setValue(SNAPS_KEY, cachedSnapsRows);
  }

  async function allSnaps(forceReload = false) {
    return loadSnaps(forceReload);
  }

  async function putSnap(row) {
    const rows = loadSnaps().filter((item) => item.key !== row.key);
    rows.push(row);
    saveSnaps(rows);
  }

  async function deleteWhere(pred) {
    saveSnaps(loadSnaps().filter((row) => !pred(row)));
  }