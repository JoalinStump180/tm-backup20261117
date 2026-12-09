// ==UserScript==
// @name         YT cue snapshots add export dirty fix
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

(function () {
  "use strict";

  // Init: control which group keys log (any unlisted key is a no-op)
const YTCUE_ENABLED_GROUPS = new Set(["cover", "video"]); // e.g. add "capture", "fetch", "slot" as needed
globalThis.YTCUE_ENABLED_GROUPS = YTCUE_ENABLED_GROUPS; // optional: toggle in DevTools console

const createGroupLogger = (method, color) => (group, ...args) => {
  if (!YTCUE_ENABLED_GROUPS.has("*") && !YTCUE_ENABLED_GROUPS.has(group)) return;
  console[method](`%c[YTCUE:${group}]`, `color:${color};font-weight:bold`, ...args);
};

const LOG = createGroupLogger("log", "#0af");
const WARN = createGroupLogger("warn", "orange");
const ERR = createGroupLogger("error", "red");


var disableCapure=0
  const SNAPS_KEY = "ytCueSnaps";
  const SITE_RULES_KEY = "ytCueSnapsSiteRules";
  const CAPTURE_KEY = "yt-cue-snaps-capture-on";
  const MAX_LEN_KEY = "yt-cue-snaps-folder-max-len";

  // Each rule line: "host; min1%-max1%, min2%-max2%[;tn_cover]"
  // Display filter lines:
  //   disp-url-exclude: urltok1 "url tok2"
  //   disp-title-exclude: titletok1 "title tok2"
  const DEFAULT_SITE_RULES = [
    "www.youtube.com; 5%-15%, 25%-50%, 60%-90%",
    "www.site1.com; 5%-10%, 15%-30%;tn_cover",
    "disp-url-exclude:",
    "disp-title-exclude:"
  ];

  let currentURL = "currurl";
  let lastURL = "lasturl";
  let currentTitle = "currtitle";
  let lastTitle = "lasttitle";

  const TRIED_COVER_SRC = new Set();
  let allThumbsFolded = false;
  const itemThumbFolded = new Map(); // videoId -> boolean

  function styleBtn(b) {
    Object.assign(b.style, {
      display: "inline-block",
      background: "#e1e1e1",
      color: "#222",
      border: "1px solid #888",
      borderRadius: "4px",
      padding: "2px 8px",
      margin: "0 4px 4px 0",
      height: "24px",
      font: "12px/20px Segoe UI, sans-serif",
      cursor: "pointer",
      visibility: "visible",
      opacity: "1",
      boxSizing: "border-box"
    });
    return b;
  }

  // --- Token parser for quoted & unquoted display exclusion tokens ---
  function extractTokens(raw) {
    const tokens = [];
    const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
    let m;
    while ((m = re.exec(String(raw || ""))) !== null) {
      const tok = (m[1] ?? m[2] ?? m[3] ?? "").trim().toLowerCase();
      if (tok) tokens.push(tok);
    }
    return tokens;
  }

  // --- Site rule vector & display filter parsing ---
  function normalizeHost(raw) {
    const s = String(raw || "").trim().toLowerCase();
    if (!s) return "";
    try {
      if (s.includes("://")) return new URL(s).hostname.toLowerCase();
      return new URL("https://" + s).hostname.toLowerCase();
    } catch {
      return s.replace(/^https?:\/\//, "").split("/")[0];
    }
  }

  function parseRuleLine(line) {
    const clean = String(line || "").trim();
    if (!clean || clean.startsWith("#")) return null;

    const urlExMatch = clean.match(/^disp-url-exclude\s*:\s*(.*)$/i);
    if (urlExMatch) {
      return { kind: "disp-url-exclude", tokens: extractTokens(urlExMatch[1]) };
    }

    const titleExMatch = clean.match(/^disp-title-exclude\s*:\s*(.*)$/i);
    if (titleExMatch) {
      return { kind: "disp-title-exclude", tokens: extractTokens(titleExMatch[1]) };
    }

    const parts = clean.split(";");
    if (parts.length < 2) return null;

    const host = normalizeHost(parts[0]);
    if (!host) return null;

    const ranges = [];
    for (const part of String(parts[1] || "").split(",")) {
      const token = part.trim();
      if (!token) continue;
      const m = token.match(/^(\d+(?:\.\d+)?)\s*%?\s*-\s*(\d+(?:\.\d+)?)\s*%?$/);
      if (!m) continue;
      const min = Math.max(0, Math.min(100, parseFloat(m[1])));
      const max = Math.max(0, Math.min(100, parseFloat(m[2])));
      if (max > min) ranges.push({ min, max });
    }

    const tail = parts.slice(2).join(";").toLowerCase();
    const tnCover = /\btn_cover\b/.test(tail);

    return ranges.length || tnCover ? { kind: "site", host, ranges, tnCover } : null;
  }

  function parseRulesConfig(vecOrText) {
    const lines = Array.isArray(vecOrText)
      ? vecOrText
      : String(vecOrText || "").split(/\r?\n/);

    const siteRules = [];
    const urlExclude = [];
    const titleExclude = [];

    for (const line of lines) {
      const parsed = parseRuleLine(line);
      if (!parsed) continue;
      if (parsed.kind === "site") {
        siteRules.push(parsed);
      } else if (parsed.kind === "disp-url-exclude") {
        urlExclude.push(...parsed.tokens);
      } else if (parsed.kind === "disp-title-exclude") {
        titleExclude.push(...parsed.tokens);
      }
    }

    return { siteRules, urlExclude, titleExclude };
  }

  function loadRawRuleLines() {
    const saved = GM_getValue(SITE_RULES_KEY, DEFAULT_SITE_RULES);
    if (Array.isArray(saved)) return saved;
    return String(saved || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  }

  function loadRulesConfig() {
    return parseRulesConfig(loadRawRuleLines());
  }

  function loadSiteRules() {
    return loadRulesConfig().siteRules;
  }

  function saveSiteRules(lines) {
    GM_setValue(SITE_RULES_KEY, lines);
  }

  function findRuleForLocation(rules = loadSiteRules()) {
    const host = location.hostname.toLowerCase();
    const bare = host.replace(/^www\./, "");
    return (
      rules.find((r) => r.host === host) ||
      rules.find((r) => r.host.replace(/^www\./, "") === bare) ||
      null
    );
  }

  function slotForRule(cue, duration, rule) {
    if (!rule || !Array.isArray(rule.ranges) || !Number.isFinite(cue) || !Number.isFinite(duration) || duration <= 0) {
      return 0;
    }
    const pct = (cue / duration) * 100;
    for (let i = 0; i < rule.ranges.length; i++) {
      const { min, max } = rule.ranges[i];
      if (pct >= min && pct <= max) return i + 1;
    }
    return 0;
  }

  function isItemExcludedByDisplayRule(url, title, cfg) {
    const u = String(url || "").toLowerCase();
    const t = String(title || "").toLowerCase();
    if (cfg.urlExclude.some((tok) => u.includes(tok))) return true;
    if (cfg.titleExclude.some((tok) => t.includes(tok))) return true;
    return false;
  }

  // --- Storage (GM_getValue / GM_setValue) ---
  function isCoverRow(row) {
    return Boolean(row && (row.kind === "tn_cover" || row.slot === 0));
  }

  function snapKey(videoId, slot) {
    return videoId + "|" + slot;
  }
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
  async function getSnap(videoId, slot) {
    const key = snapKey(videoId, slot);
    return loadSnaps().find((row) => row.key === key) || null;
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







  async function snapsFor(videoId) {
    const rows = await allSnaps();
    return rows
      .filter((r) => r.videoId === videoId && !isCoverRow(r))
      .sort((a, b) => a.slot - b.slot);
  }

  async function coverFor(videoId) {
    const rows = await allSnaps();
    return rows.find((r) => r.videoId === videoId && isCoverRow(r)) || null;
  }

  async function deleteWhere(pred) {
    saveSnaps(loadSnaps().filter((row) => !pred(row)));
  }

  // --- Site-agnostic video & page helpers ---
  function videoIdFromLocation() {
    try {
      const u = new URL(location.href);
      const host = u.hostname.toLowerCase();
      if (/(^|\.)youtube\.com$/.test(host)) {
        if (u.searchParams.get("v")) return u.searchParams.get("v");
        const parts = u.pathname.split("/").filter(Boolean);
        if (["shorts", "embed", "live"].includes(parts[0])) return parts[1] || "";
        return "";
      }
      const qId = u.searchParams.get("v") || u.searchParams.get("id") || "";
      const path = u.pathname.replace(/\/+$/, "") || "/";
      return qId ? `${host}${path}?${qId}` : `${host}${path}`;
    } catch {
      return "";
    }
  }

  function videoEl() {
    const videos = [...document.querySelectorAll("video")].filter((v) => v.readyState >= 2);
    if (!videos.length) return document.querySelector("video");
    videos.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    });
    return videos[0];
  }

  function cleanPageTitle() {
    return String(document.title || "")
      .replace(/\s*-\s*YouTube$/i, "")
      .trim();
  }

  function videoUrlFromRecord(id, sampleRow) {
    if (sampleRow && sampleRow.pageUrl) return sampleRow.pageUrl;
    if (/^[A-Za-z0-9_-]{11}$/.test(id)) return "https://www.youtube.com/watch?v=" + id;
    return "https://" + id;
  }

  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const p = (n) => String(n).padStart(2, "0");
    return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
  }

  // --- Frame quality check: discard near-black or near-pure-color ---
  function isNearBlackOrPureColor(canvas, {
    blackCutoff = 14,
    colorTol = 10,
    minUniformRatio = 0.96,
    borderRatio = 0.05,
    step = 16
  } = {}) {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const { width: w, height: h } = canvas;
    if (!w || !h) return true;

    const padX = Math.floor(w * borderRatio);
    const padY = Math.floor(h * borderRatio);
    const x0 = Math.min(padX, Math.floor(w / 4));
    const y0 = Math.min(padY, Math.floor(h / 4));
    const x1 = Math.max(x0 + 1, w - x0);
    const y1 = Math.max(y0 + 1, h - y0);

    const img = ctx.getImageData(0, 0, w, h).data;

    let total = 0;
    let nearBlack = 0;
    let refR = null, refG = null, refB = null;
    let nearRef = 0;

    for (let y = y0; y < y1; y += step) {
      for (let x = x0; x < x1; x += step) {
        const idx = (y * w + x) * 4;
        const r = img[idx];
        const g = img[idx + 1];
        const b = img[idx + 2];
        total++;

        if (r < blackCutoff && g < blackCutoff && b < blackCutoff) {
          nearBlack++;
        }

        if (refR === null) {
          refR = r;
          refG = g;
          refB = b;
        }
        if (
          Math.abs(r - refR) <= colorTol &&
          Math.abs(g - refG) <= colorTol &&
          Math.abs(b - refB) <= colorTol
        ) {
          nearRef++;
        }
      }
    }

    if (!total) return true;
    const blackRatio = nearBlack / total;
    const uniformRatio = nearRef / total;
    return blackRatio >= minUniformRatio || uniformRatio >= minUniformRatio;
  }

  function captureFrameIfValid(video) {
    const w = video.videoWidth || video.clientWidth;
    const h = video.videoHeight || video.clientHeight;
    if (!w || !h) throw new Error("video has no size");
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, 0, 0, w, h);

    if (isNearBlackOrPureColor(canvas)) {
      return null;
    }
    return canvas.toDataURL("image/jpeg", 0.72);
  }

  // --- helper4: pre-load static cover snapshot capture ---
  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  function gmFetchBlob(url) {
    return new Promise((resolve, reject) => {
      if (typeof GM_xmlhttpRequest !== "function") {
        reject(new Error("GM_xmlhttpRequest unavailable"));
        return;
      }
      GM_xmlhttpRequest({
        method: "GET",
        url,
        responseType: "blob",
        onload: (res) => {
          if (res.status >= 200 && res.status < 300 && res.response) {
            resolve(res.response);
          } else {
            reject(new Error("HTTP " + res.status));
          }
        },
        onerror: () => reject(new Error("GM_xmlhttpRequest network error")),
        ontimeout: () => reject(new Error("GM_xmlhttpRequest timeout"))
      });
    });
  }

  function isVisibleEl(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const st = getComputedStyle(el);
    return st.display !== "none" && st.visibility !== "hidden" && parseFloat(st.opacity || "1") > 0;
  }

  function isYouTubeAdPlaying(video) {
    if (!/(^|\.)youtube\.com$/i.test(location.hostname)) return false;

    const player = document.querySelector("#movie_player, .html5-video-player");
    if (player && (player.classList.contains("ad-showing") || player.classList.contains("ad-interrupting"))) {
      return true;
    }

    const adSelectors = [
      ".ytp-ad-player-overlay",
      ".ytp-ad-player-overlay-layout",
      ".ytp-ad-skip-button-modern",
      ".ytp-skip-ad-button",
      ".ytp-ad-preview-container",
      ".ytp-ad-badge",
      ".ytp-ad-text"
    ];
    for (const sel of adSelectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (isVisibleEl(el)) return true;
      }
    }

    const adModule = document.querySelector(".video-ads.ytp-ad-module, .ytp-ad-module");
    if (adModule && adModule.children.length > 0 && video && Number.isFinite(video.duration) && video.duration > 0 && video.duration <= 35) {
      return true;
    }

    return false;
  }

  function isAdOn(video = null) {
    if (isYouTubeAdPlaying(video)) return true;
    if (document.querySelector(".ad-showing, .ytp-ad-player-overlay, .ytp-ad-text")) {
      return true;
    }
    for (const el of document.querySelectorAll("[data-ad], [data-is-ad], [class*='ad-slot' i]")) {
      if (isVisibleEl(el)) {
        const r = el.getBoundingClientRect();
        if (r.width > 120 && r.height > 60) return true;
      }
    }
    return false;
  }


      function isVideoNotLoadedOrPlaying0() {
    const videos = [...document.querySelectorAll("video")];
    if (!videos.length) return true;
    for (const v of videos) {
        console.log( "[YTCUE]: " , "!v.paused"  , !v.paused   ,  "v.currentTime > 0  ", v.currentTime > 0   , "v.readyState >= 2 ",  v.readyState >= 2   , "v.networkState === 2 "  ,     v.networkState === 2 )
      if (!v.paused || v.currentTime > 0 || v.readyState >= 2 || v.networkState === 2) {
        return false;
      }
    }
    return true;
  }


function isVideoNotLoadedOrPlaying() {
    const videos = [...document.querySelectorAll("video")];

    for (let idx = 0; idx < videos.length; idx++) {
      const v = videos[idx];
      const notPaused = !v.paused;
      const hasCurrentTime = v.currentTime > 0;
      const hasReadyStateGe2 = v.readyState >= 2;
      const isNetworkLoading = v.networkState === 2;
      const anyActive = notPaused || hasCurrentTime || hasReadyStateGe2;

      LOG("video", `isVideoNotLoadedOrPlaying v[${idx}]`, {
        notPaused,
        hasCurrentTime,
        hasReadyStateGe2,
        isNetworkLoading,
        anyActive,
        raw: {
          paused: v.paused,
          currentTime: v.currentTime,
          readyState: v.readyState,
          networkState: v.networkState,
          duration: v.duration
        }
      });
	}


    if (!videos.length) {
      LOG("video", "isVideoNotLoadedOrPlaying: no <video> elements -> true");
      return true;
    }

    for (let idx = 0; idx < videos.length; idx++) {
      const v = videos[idx];
      const notPaused = !v.paused;
      const hasCurrentTime = v.currentTime > 0;
      const hasReadyStateGe2 = v.readyState >= 2;
      const isNetworkLoading = v.networkState === 2;
      const anyActive = notPaused || hasCurrentTime || hasReadyStateGe2;



      if (anyActive) {
        return false;
      }
    }

    LOG("video", "isVideoNotLoadedOrPlaying -> true");
    return true;
  }

function isVideoPureColor(targetOrIndex = 0, {
  blackCutoff = 14,
  colorTol = 10,
  minUniformRatio = 0.96,
  borderRatio = 0.05,
  step = 16
} = {}) {
  const videos = [...document.querySelectorAll("video")];
  const video = typeof targetOrIndex === "number"
    ? videos[targetOrIndex]
    : (targetOrIndex || videos[0]);

  if (!video) {
    console.warn("[isVideoPureColor] No <video> found");
    return true;
  }

  const w = video.videoWidth || video.clientWidth;
  const h = video.videoHeight || video.clientHeight;
  if (!w || !h || video.readyState < 2) {
    console.warn("[isVideoPureColor] Video not ready or has 0 size", {
      w,
      h,
      readyState: video.readyState
    });
    return true;
  }

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  try {
    ctx.drawImage(video, 0, 0, w, h);
  } catch (err) {
    console.error("[isVideoPureColor] drawImage failed (CORS/tainted/DRM?)", err);
    return true;
  }

  const padX = Math.floor(w * borderRatio);
  const padY = Math.floor(h * borderRatio);
  const x0 = Math.min(padX, Math.floor(w / 4));
  const y0 = Math.min(padY, Math.floor(h / 4));
  const x1 = Math.max(x0 + 1, w - x0);
  const y1 = Math.max(y0 + 1, h - y0);

  let data;
  try {
    data = ctx.getImageData(0, 0, w, h).data;
  } catch (err) {
    console.error("[isVideoPureColor] getImageData failed (tainted canvas)", err);
    return true;
  }

  let total = 0;
  let nearBlack = 0;
  let refR = null, refG = null, refB = null;
  let nearRef = 0;

  for (let y = y0; y < y1; y += step) {
    for (let x = x0; x < x1; x += step) {
      const idx = (y * w + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      total++;

      if (r < blackCutoff && g < blackCutoff && b < blackCutoff) {
        nearBlack++;
      }

      if (refR === null) {
        refR = r;
        refG = g;
        refB = b;
      }
      if (
        Math.abs(r - refR) <= colorTol &&
        Math.abs(g - refG) <= colorTol &&
        Math.abs(b - refB) <= colorTol
      ) {
        nearRef++;
      }
    }
  }

  if (!total) return true;
  const blackRatio = nearBlack / total;
  const uniformRatio = nearRef / total;
  const isPureOrBlack = blackRatio >= minUniformRatio || uniformRatio >= minUniformRatio;

  console.log("[YTCUE:isVideoPureColor]", {
    isPureOrBlack,
    blackRatio: Number(blackRatio.toFixed(4)),
    uniformRatio: Number(uniformRatio.toFixed(4)),
    sampled: total,
    size: `${w}x${h}`
  });

  return isPureOrBlack;
}

 const g = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;
g.ivvy = isVideoNotLoadedOrPlaying;
g.ivvy0 = isVideoNotLoadedOrPlaying0;
g.isVideoNotLoadedOrPlaying = isVideoNotLoadedOrPlaying;
g.ivvpc = isVideoPureColor;














  function findStaticCoverImg() {
    const imgs = [...document.querySelectorAll("img")].filter((img) => {
      if (!img.complete || img.naturalWidth < 160 || img.naturalHeight < 90) return false;
      const r = img.getBoundingClientRect();
      const vw = window.innerWidth || document.documentElement.clientWidth;
      const vh = window.innerHeight || document.documentElement.clientHeight;
      return r.width >= 200 && r.height >= 110 && r.top < vh && r.bottom > 0 && r.left < vw && r.right > 0;
    });
    imgs.sort((a, b) => {
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      return (rb.width * rb.height) - (ra.width * ra.height);
    });
    return imgs[0] || null;
  }

  async function captureCoverSnapshotDataUrl() {
    if (isAdOn() || !isVideoNotLoadedOrPlaying()) return null;

    const img = findStaticCoverImg();
    if (!img) return null;

    const src = (img.currentSrc || img.src || "").trim();
    if (!src || src.startsWith("data:") || TRIED_COVER_SRC.has(src)) return null;

    const r = img.getBoundingClientRect();
    const w = Math.min(Math.round(r.width), 1280);
    const h = Math.min(Math.round(r.height), 720);
    if (w < 40 || h < 40) return null;

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");

    try {
      ctx.drawImage(img, 0, 0, w, h);
      if (isNearBlackOrPureColor(canvas)) return null;
      TRIED_COVER_SRC.add(src);
      return canvas.toDataURL("image/jpeg", 0.82);
    } catch {
      TRIED_COVER_SRC.add(src);
      try {
        const blob = await gmFetchBlob(src);
        const dataUrl = await blobToDataUrl(blob);
        if (!/^data:image\//i.test(dataUrl)) return null;
        return dataUrl;
      } catch {
        return null;
      }
    }
  }

  // --- UI ---
  let panel, titleEl, bodyEl, listEl, minBtn, captureBox, rulesBox, foldAllBtn;
  let captureOn = localStorage.getItem(CAPTURE_KEY) !== "0";

  function clampFolderMaxLen(raw) {
    const n = Number.parseInt(String(raw ?? "").trim(), 10);
    if (!Number.isInteger(n) || n < 1) return 80;
    return Math.min(n, 200);
  }
  let folderMaxLen = clampFolderMaxLen(localStorage.getItem(MAX_LEN_KEY));
  let searchBox, rangeBox, maxLenBox, hitCountEl, pageLabel, goBox;
  let expanded = false;
  let busy = false;
  let pageIndex = 0;
  const PAGE = 10;
  let collected = [];

  function isItemFolded(videoId) {
    if (itemThumbFolded.has(videoId)) return itemThumbFolded.get(videoId);
    return allThumbsFolded;
  }

  function applyThumbRowFold(thumbRow, btn, folded) {
    if (thumbRow) {
      thumbRow.style.display = folded ? "none" : "flex";
    }
    if (btn) {
      btn.textContent = folded ? "unfold imgs" : "fold imgs";
    }
  }

  function syncFoldAllButtonLabel() {
    if (!foldAllBtn) return;
    foldAllBtn.textContent = allThumbsFolded ? "unfold all imgs" : "fold all imgs";
  }

  function toggleAllThumbsFold() {
    allThumbsFolded = !allThumbsFolded;
    itemThumbFolded.clear();
    syncFoldAllButtonLabel();
    if (!listEl) return;
    for (const rowEl of listEl.querySelectorAll("[data-thumb-row='1']")) {
      const vid = rowEl.getAttribute("data-video-id") || "";
      const btn = listEl.querySelector(`button[data-fold-btn="${CSS.escape(vid)}"]`);
      applyThumbRowFold(rowEl, btn, allThumbsFolded);
    }
  }

  let hoverBox, hoverImg, hoverMeta;

function ensureHoverPreview() {
  if (hoverBox && hoverBox.isConnected) return;
  hoverBox = document.createElement("div");
  hoverBox.id = "yt-cue-hover-preview";
  Object.assign(hoverBox.style, {
    position: "fixed",
    top: "0",
    left: "50vw",
    width: "50vw",
    height: "100vh",
    zIndex: "2147483647",
    display: "none",
    overflow: "auto",
    background: "rgba(15, 15, 15, 0.92)",
    borderLeft: "2px solid rgba(255, 255, 255, 0.25)",
    boxSizing: "border-box",
    padding: "12px",
    pointerEvents: "none"
  });

  hoverMeta = document.createElement("div");
  Object.assign(hoverMeta.style, {
    position: "sticky",
    top: "0",
    display: "inline-block",
    background: "rgba(0, 0, 0, 0.8)",
    color: "#fff",
    font: "12px/1.4 Consolas, monospace",
    padding: "3px 8px",
    borderRadius: "4px",
    marginBottom: "8px",
    zIndex: "1"
  });

  hoverImg = document.createElement("img");
  Object.assign(hoverImg.style, {
    display: "block",
    maxWidth: "none",
    maxHeight: "none"
  });

  hoverBox.append(hoverMeta, hoverImg);
  document.documentElement.appendChild(hoverBox);
}

function showHoverPreview(srcImg) {
  if (!srcImg || !srcImg.src) return;
  ensureHoverPreview();
  const nw = srcImg.naturalWidth || 0;
  const nh = srcImg.naturalHeight || 0;
  hoverImg.src = srcImg.src;
  hoverImg.style.width = nw > 0 ? `${nw}px` : "auto";
  hoverImg.style.height = nh > 0 ? `${nh}px` : "auto";
  hoverMeta.textContent = nw > 0 && nh > 0 ? `original: ${nw} x ${nh}` : "original size";
  hoverBox.style.display = "block";
}

function hideHoverPreview() {
  if (hoverBox) hoverBox.style.display = "none";
}

function bindListHoverPreview() {
  if (!listEl || listEl.dataset.hoverBound === "1") return;
  listEl.dataset.hoverBound = "1";
  listEl.addEventListener("mouseover", (e) => {
    const target = e.target;
    if (target && target.tagName === "IMG") {
      showHoverPreview(target);
    }
  });
  listEl.addEventListener("mouseout", (e) => {
    const target = e.target;
    if (target && target.tagName === "IMG") {
      const next = e.relatedTarget;
      if (!next || !next.closest || !next.closest("#yt-cue-hover-preview")) {
        hideHoverPreview();
      }
    }
  });
}

  function ensureUi() {
    if (panel && panel.isConnected) return;
    panel = document.createElement("div");
    panel.id = "yt-cue-snap-panel";
    Object.assign(panel.style, {
      position: "fixed",
      zIndex: "2147483647",
      left: "8px",
      top: "8px",
      width: "760px",
      background: "rgba(0,0,0,.82)",
      color: "#fff",
      font: "12px/1.4 Consolas, monospace",
      borderRadius: "6px",
      padding: "0"
    });







    const bar = document.createElement("div");
    Object.assign(bar.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      padding: "4px 6px",
      userSelect: "none",
      background: "rgba(255,255,255,.12)"
    });
    titleEl = document.createElement("span");
    titleEl.textContent = "snaps 0";

    minBtn = styleBtn(document.createElement("button"));
    minBtn.type = "button";
    minBtn.textContent = "+";
    Object.assign(minBtn.style, {
      color: "#fff",
      background: "#c0392b",
      border: "1px solid rgba(255,255,255,.4)",
      borderRadius: "3px",
      cursor: "pointer",
      width: "22px",
      height: "18px",
      lineHeight: "14px"
    });

    const capLabel = document.createElement("label");
    capLabel.style.display = "flex";
    capLabel.style.alignItems = "center";
    capLabel.style.gap = "4px";
    capLabel.style.marginLeft = "8px";
    captureBox = document.createElement("input");
    captureBox.type = "checkbox";
    captureBox.checked = captureOn;
    captureBox.title = "Start or pause capture across configured sites.";
    captureBox.addEventListener("change", () => {
      captureOn = captureBox.checked;
      localStorage.setItem(CAPTURE_KEY, captureOn ? "1" : "0");
    });
    capLabel.append(captureBox, document.createTextNode("capture"));
    bar.append(titleEl, capLabel, minBtn);

    const fixed = document.createElement("div");
    fixed.style.background = "rgba(0,0,0,.82)";
    fixed.style.padding = "6px";

    bodyEl = document.createElement("div");
    bodyEl.style.display = "none";
    bodyEl.style.maxHeight = "70vh";
    bodyEl.style.overflow = "auto";
    bodyEl.style.background = "#fff";

    const actions = document.createElement("div");
    actions.style.marginBottom = "8px";
    for (const [label, from] of [["clear 1 and up", 1], ["clear 2 and up", 2], ["clear all", 1]]) {
      const b = styleBtn(document.createElement("button"));
      b.type = "button";
      b.textContent = label;
      b.style.marginRight = "4px";
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        clearSlots(from);
      });
      actions.appendChild(b);
    }

    const viewAll = styleBtn(document.createElement("button"));
    viewAll.type = "button";
    viewAll.textContent = "view all";
    viewAll.addEventListener("click", (e) => {
      e.stopPropagation();
      expanded = true;
      bodyEl.style.display = "";
      minBtn.textContent = "–";
      openPanel(true);
    });

    actions.appendChild(viewAll);

    foldAllBtn = styleBtn(document.createElement("button"));
    foldAllBtn.type = "button";
    foldAllBtn.title = "Fold or unfold every item's image area.";
    syncFoldAllButtonLabel();
    foldAllBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleAllThumbsFold();
    });
    actions.appendChild(foldAllBtn);

    const all = styleBtn(document.createElement("button"));
    all.type = "button";
    all.textContent = "clear all videos";
    all.addEventListener("click", (e) => {
      e.stopPropagation();
      clearSlots(1, "*");
    });
    actions.appendChild(all);

    const export2 = styleBtn(document.createElement("button"));
    export2.type = "button";
    export2.textContent = "export2_dir";
    export2.title = "Zip thumbs into folders. Asks for YYYYMMDD-YYYYMMDD.";
    export2.addEventListener("click", (e) => {
      e.stopPropagation();
      export2Dir().catch((err) => alert("export2_dir failed: " + err));
    });
    actions.appendChild(export2);

    const searchRow = document.createElement("div");
    searchRow.style.display = "flex";
    searchRow.style.alignItems = "center";
    searchRow.style.gap = "6px";
    searchRow.style.margin = "8px 0";
    searchRow.style.flexWrap = "wrap";

    searchBox = document.createElement("input");
    searchBox.type = "search";
    searchBox.placeholder = "Search title, url, length";
    searchBox.style.flex = "1";
    searchBox.style.minWidth = "140px";
    searchBox.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        pageIndex = 0;
        openPanel();
      }
    });

    rangeBox = document.createElement("input");
    rangeBox.type = "text";
    rangeBox.placeholder = "202608 202610";
    rangeBox.title = "YYYYMM YYYYMM, inclusive";
    rangeBox.style.width = "130px";
    rangeBox.addEventListener("input", () => {
      pageIndex = 0;
      openPanel();
    });

    maxLenBox = document.createElement("input");
    maxLenBox.type = "text";
    maxLenBox.value = String(folderMaxLen);
    maxLenBox.placeholder = "80";
    maxLenBox.title = "Max folder title length in ZIP (default 80, 1-200)";
    maxLenBox.style.width = "46px";
    maxLenBox.addEventListener("change", () => {
      folderMaxLen = clampFolderMaxLen(maxLenBox.value);
      maxLenBox.value = String(folderMaxLen);
      localStorage.setItem(MAX_LEN_KEY, String(folderMaxLen));
    });

    hitCountEl = document.createElement("span");
    hitCountEl.textContent = "hits 0";
    hitCountEl.style.minWidth = "64px";

    const prevPage = styleBtn(document.createElement("button"));
    prevPage.type = "button";
    prevPage.textContent = "prev";
    prevPage.addEventListener("click", (e) => { e.stopPropagation(); stepPage(-1); });

    const nextPage = styleBtn(document.createElement("button"));
    nextPage.type = "button";
    nextPage.textContent = "next";
    nextPage.addEventListener("click", (e) => { e.stopPropagation(); stepPage(1); });

    pageLabel = document.createElement("span");
    pageLabel.textContent = "1 / 1";

    goBox = document.createElement("input");
    goBox.type = "text";
    goBox.placeholder = "89";
    goBox.title = "Item number. 89 goes to page 9.";
    goBox.style.width = "52px";

    const goBtn = styleBtn(document.createElement("button"));
    goBtn.type = "button";
    goBtn.textContent = "go";
    goBtn.addEventListener("click", (e) => { e.stopPropagation(); goToItem(); });

    searchRow.append(searchBox, rangeBox, maxLenBox, hitCountEl, prevPage, nextPage, pageLabel, goBox, goBtn);

    // Site vector & display filter editor
    const rulesWrap = document.createElement("div");
    rulesWrap.style.marginTop = "4px";
    const rulesHint = document.createElement("div");
    rulesHint.textContent = 'Rules: "host; 5%-10%, 15%-30%[;tn_cover]" | "disp-url-exclude: tok1 \\"tok 2\\"" | "disp-title-exclude: tok1 \\"tok 2\\""';
    rulesHint.style.color = "#ccc";
    rulesHint.style.marginBottom = "3px";

    rulesBox = document.createElement("textarea");
    rulesBox.rows = 4;
    rulesBox.placeholder = 'www.site1.com; 5%-10%, 15%-30%;tn_cover\ndisp-url-exclude: shorts "watch?v=123"\ndisp-title-exclude: live "part 2"';
    Object.assign(rulesBox.style, {
      width: "100%",
      boxSizing: "border-box",
      font: "12px/1.35 Consolas, monospace",
      background: "#1c1c1c",
      color: "#eee",
      border: "1px solid #666",
      borderRadius: "4px",
      padding: "4px 6px"
    });
    rulesBox.value = loadRawRuleLines().join("\n");
    rulesBox.addEventListener("change", () => {
      const lines = rulesBox.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      saveSiteRules(lines);
      paintCount().catch(() => {});
      if (expanded) openPanel().catch(() => {});
    });
    rulesWrap.append(rulesHint, rulesBox);

    listEl = document.createElement("div");
    ensureHoverPreview();
    bindListHoverPreview();
    fixed.append(actions, searchRow, rulesWrap);
    bodyEl.append(listEl);
    panel.append(bar, fixed, bodyEl);
    document.documentElement.appendChild(panel);
    panel.style.display = "none";
    hideHoverPreview();

    minBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      expanded = !expanded;
      bodyEl.style.display = expanded ? "" : "none";
      minBtn.textContent = expanded ? "–" : "+";
      if (expanded) openPanel();
    });
  }

  async function clearSlots(fromSlot, videoId) {
    const id = videoId || videoIdFromLocation();
    if (!id && videoId !== "*") return;
    const who = videoId === "*" ? "all videos" : id;
    const what = fromSlot <= 1 ? "all slots (including tn_cover)" : "slot " + fromSlot + " and up";
    if (!confirm("Clear " + what + " for " + who + "?")) return;
    await deleteWhere((row) => {
      if (videoId === "*") {
        return isCoverRow(row) ? fromSlot <= 1 : row.slot >= fromSlot;
      }
      if (row.videoId !== id) return false;
      return isCoverRow(row) ? fromSlot <= 1 : row.slot >= fromSlot;
    });
    await paintCount();
    if (expanded) await openPanel();
  }

  function stampParts(ms) {
    const d = new Date(ms || Date.now());
    const p = (n) => String(n).padStart(2, "0");
    return {
      date: d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()),
      time: p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds())
    };
  }

  function cell(text, width) {
    const td = document.createElement("td");
    td.textContent = text || "";
    td.style.padding = "4px 8px";
    td.style.borderBottom = "1px solid #eee";
    td.style.whiteSpace = "nowrap";
    td.style.overflow = "hidden";
    td.style.textOverflow = "ellipsis";
    td.style.color = "#222";
    if (width) td.style.width = width;
    return td;
  }

  function addBtn(parent, label, run) {
    const b = styleBtn(document.createElement("button"));
    b.type = "button";
    b.textContent = label;
    b.style.marginRight = "4px";
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      run();
    });
    parent.appendChild(b);
    return b;
  }

  function monthRange(raw) {
    const m = String(raw || "").trim().match(/^(\d{6})\s+(\d{6})$/);
    if (!m) return null;
    const start = new Date(+m[1].slice(0, 4), +m[1].slice(4, 6) - 1, 1).getTime();
    const endMs = new Date(+m[2].slice(0, 4), +m[2].slice(4, 6), 0, 23, 59, 59, 999).getTime();
    return start <= endMs ? { start, end: endMs } : null;
  }

  function newestAt(list) {
    return Math.max(...list.map((row) => row.capturedAt || 0));
  }

  function sampleRowForVideo(list) {
    return list.find((r) => !isCoverRow(r)) || list[0] || {};
  }

async function collectHits(keyword, forceReload = false) {
    const rows = await allSnaps(forceReload);
    const rulesCfg = loadRulesConfig();
    const byVideo = new Map();
    for (const row of rows) {
      const bag = byVideo.get(row.videoId) || [];
      bag.push(row);
      byVideo.set(row.videoId, bag);
    }
    const q = String(keyword || "").trim().toLowerCase();
    const range = monthRange(rangeBox && rangeBox.value);
    const hits = [];

    for (const [id, list] of byVideo.entries()) {
      const cover = list.find(isCoverRow) || null;
      const slots = list.filter((r) => !isCoverRow(r)).sort((a, b) => a.slot - b.slot);
      const when = newestAt(list);
      if (range && (when < range.start || when > range.end)) continue;
      const sample = sampleRowForVideo(list);
      const title = sample.title || "";
      const url = videoUrlFromRecord(id, sample);

      if (isItemExcludedByDisplayRule(url, title, rulesCfg)) continue;

      const hay = [
        id,
        title,
        url,
        fmtTime(sample.duration)
      ].join(" ").toLowerCase();
      if (q && !hay.includes(q)) continue;
      hits.push({ id, cover, list: slots, when });
    }

    hits.sort((a, b) => b.when - a.when);
    return hits;
  }

  function pageCount() {
    return Math.max(1, Math.ceil(collected.length / PAGE));
  }

  function paintPageLabel() {
    if (hitCountEl) hitCountEl.textContent = "hits " + collected.length;
    if (pageLabel) pageLabel.textContent = (pageIndex + 1) + " / " + pageCount();
  }

  function stepPage(dir) {
    const next = pageIndex + dir;
    if (next < 0 || next >= pageCount()) return;
    pageIndex = next;
    renderPage();
  }

  function goToItem() {
    const n = Number.parseInt(goBox && goBox.value, 10);
    if (!Number.isInteger(n) || n < 1 || !collected.length) return;
    const item = Math.min(n, collected.length);
    pageIndex = Math.ceil(item / PAGE) - 1;
    renderPage();
  }

  function renderPage() {
    if (!listEl) return;
    paintPageLabel();
    syncFoldAllButtonLabel();
    listEl.replaceChildren();
    hideHoverPreview();
    const slice = collected.slice(pageIndex * PAGE, pageIndex * PAGE + PAGE);
    const table = document.createElement("table");
    table.style.width = "100%";
    table.style.borderCollapse = "collapse";
    table.style.tableLayout = "fixed";
    table.style.background = "#fff";
    table.style.color = "#222";

    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    for (const [name, width] of [["Date", "90px"], ["Time", "70px"], ["Title", "180px"], ["URL", ""], ["Len", "60px"]]) {
      const th = document.createElement("th");
      th.textContent = name;
      th.style.textAlign = "left";
      th.style.background = "#f5f5f5";
      th.style.borderBottom = "1px solid #d0d0d0";
      th.style.padding = "5px 8px";
      th.style.color = "#222";
      if (width) th.style.width = width;
      hr.appendChild(th);
    }
    thead.appendChild(hr);
    table.appendChild(thead);

    const tb = document.createElement("tbody");
    if (!slice.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 5;
      td.textContent = collected.length ? "No items on this page." : "No hits.";
      td.style.padding = "12px";
      td.style.color = "#777";
      tr.appendChild(td);
      tb.appendChild(tr);
    }

    slice.forEach((hit, i) => {
      const n = pageIndex * PAGE + i + 1;
      const { id, cover, list } = hit;
      const sample = sampleRowForVideo(list.concat(cover ? [cover] : []));
      const allForVideo = list.concat(cover ? [cover] : []);
      const stamp = stampParts(Math.min(...allForVideo.map((x) => x.capturedAt || Date.now())));
      const nameTd = cell(n + ". " + (sample.title || id), "180px");
      nameTd.title = sample.title || id;
      const fullUrl = videoUrlFromRecord(id, sample);
      const urlTd = cell(fullUrl);
      urlTd.title = fullUrl;

      const tr = document.createElement("tr");
      tr.append(
        cell(stamp.date, "90px"),
        cell(stamp.time, "70px"),
        nameTd,
        urlTd,
        cell(fmtTime(sample.duration), "60px")
      );
      tb.appendChild(tr);

      const detail = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 5;
      td.style.padding = "6px 8px 10px 22px";
      td.style.background = "#fafafa";
      td.style.borderBottom = "1px solid #eee";

      // Item info / action bar
      const clears = document.createElement("div");
      clears.style.marginBottom = "6px";
      addBtn(clears, "clear 1 and up", () => clearSlots(1, id));
      addBtn(clears, "clear 2 and up", () => clearSlots(2, id));
      addBtn(clears, "clear all", () => clearSlots(1, id));

      const foldedNow = isItemFolded(id);
      const thumbRow = document.createElement("div");
      thumbRow.setAttribute("data-thumb-row", "1");
      thumbRow.setAttribute("data-video-id", id);
      thumbRow.style.gap = "8px";
      thumbRow.style.alignItems = "flex-start";
      thumbRow.style.flexWrap = "wrap";

      const itemFoldBtn = addBtn(clears, foldedNow ? "unfold imgs" : "fold imgs", () => {
        const nextFolded = !isItemFolded(id);
        itemThumbFolded.set(id, nextFolded);
        applyThumbRowFold(thumbRow, itemFoldBtn, nextFolded);
      });
      itemFoldBtn.setAttribute("data-fold-btn", id);

      td.appendChild(clears);

      // Dedicated tn_cover box for every item
      const coverBox = document.createElement("div");
      coverBox.style.width = "220px";
      coverBox.style.flex = "0 0 220px";
      if (!cover || !cover.image) {
        coverBox.textContent = "tn_cover: none";
        coverBox.style.color = "#777";
      } else {
        const cap = document.createElement("div");
        cap.style.color = "#555";
        cap.style.fontFamily = "Consolas, monospace";
        cap.textContent = "tn_cover  (pre-load)";
        const img = document.createElement("img");
        img.src = cover.image;
        img.alt = "tn_cover";
        img.style.width = "220px";
        img.style.display = "block";
        img.style.marginTop = "4px";
        img.style.border = "1px solid #ccc";
        coverBox.append(cap, img);
      }
      thumbRow.appendChild(coverBox);

      const maxSlot = Math.max(3, ...list.map((x) => x.slot || 0));
      for (let slot = 1; slot <= maxSlot; slot++) {
        const row = list.find((x) => x.slot === slot);
        if (!row && slot > 3) continue;
        const shot = document.createElement("div");
        shot.style.width = "220px";
        shot.style.flex = "0 0 220px";
        if (!row) {
          shot.textContent = "slot " + slot + ": none";
          shot.style.color = "#777";
        } else {
          const cap = document.createElement("div");
          cap.style.color = "#555";
          cap.style.fontFamily = "Consolas, monospace";
          cap.textContent = "slot " + slot + "  " + fmtTime(row.cue) + " (" + row.percent + "%)";
          const img = document.createElement("img");
          img.src = row.image;
          img.alt = "slot " + slot;
          img.style.width = "220px";
          img.style.display = "block";
          img.style.marginTop = "4px";
          img.style.border = "1px solid #ccc";
          shot.append(cap, img);
        }
        thumbRow.appendChild(shot);
      }

      applyThumbRowFold(thumbRow, itemFoldBtn, foldedNow);
      td.appendChild(thumbRow);
      detail.appendChild(td);
      tb.appendChild(detail);
    });

    table.appendChild(tb);
    listEl.appendChild(table);
  }

async function openPanel(forceReload = false) {
    const keyword = (searchBox && searchBox.value) || "";
    collected = await collectHits(keyword, forceReload);
    if (pageIndex >= pageCount()) pageIndex = 0;
    renderPage();
  }

async function paintCount() {
    const id = videoIdFromLocation();
    const rows = loadSnaps();
    const vidRows = id ? rows.filter((r) => r.videoId === id && !isCoverRow(r)).sort((a, b) => a.slot - b.slot) : [];
    const cov = id ? rows.find((r) => r.videoId === id && isCoverRow(r)) || null : null;
    const rule = findRuleForLocation();
    const v = videoEl();
    const cue = v ? v.currentTime : 0;
    const dur = v ? v.duration : 0;
    const pct = dur ? Math.round((cue / dur) * 1000) / 10 : 0;
    const targetCount = rule ? rule.ranges.length : 0;
    const covTag = rule && rule.tnCover ? (cov ? " · tn_cover:ok" : " · tn_cover:--") : "";
    const stateTag = rule ? `${vidRows.length}/${targetCount} · ${pct}%${covTag}` : "unconfigured site";
    if (titleEl) titleEl.textContent = "snaps " + stateTag;
  }
  function captureEnabled() {
    captureOn = localStorage.getItem(CAPTURE_KEY) !== "0";
    if (captureBox && captureBox.checked !== captureOn) captureBox.checked = captureOn;
    return captureOn;
  }



  async function maybeCapture() {
//isVideoNotLoadedOrPlaying();

      if (disableCapure !== 0) {disableCapure -= 1; return;}
    currentURL = window.location.href;
    currentTitle = document.title;
    if (currentURL !== lastURL && currentTitle === lastTitle) {
        disableCapure = 5;
        return;}
    lastTitle = currentTitle;
    lastURL = currentURL;

    if (!captureEnabled() || busy) return;

    const rule = findRuleForLocation();
    if (!rule) return;

    const id = videoIdFromLocation();
    if (!id) return;

    busy = true;
    try {
      let savedSomething = false;

      if (rule.tnCover && !(await coverFor(id))) {
        const coverImg = await captureCoverSnapshotDataUrl();
        if (coverImg) {
          const vNow = videoEl();
          await putSnap({
            key: snapKey(id, 0),
            kind: "tn_cover",
            videoId: id,
            site: location.hostname.toLowerCase(),
            pageUrl: location.href,
            title: cleanPageTitle(),
            duration: vNow && Number.isFinite(vNow.duration) ? vNow.duration : 0,
            slot: 0,
            cue: 0,
            percent: 0,
            image: coverImg,
            capturedAt: Date.now()
          });
          savedSomething = true;
        }
      }

      const v = videoEl();
      if (v && !isAdOn(v) && v.readyState >= 2 && Number.isFinite(v.duration) && v.duration > 0) {
        const slot = slotForRule(v.currentTime, v.duration, rule);
        if (slot && !(await getSnap(id, slot))) {
          const image = captureFrameIfValid(v);
          if (image) {
            await putSnap({
              key: snapKey(id, slot),
              videoId: id,
              site: location.hostname.toLowerCase(),
              pageUrl: location.href,
              title: cleanPageTitle(),
              duration: v.duration,
              slot,
              cue: v.currentTime,
              percent: Math.round((v.currentTime / v.duration) * 1000) / 10,
              image,
              capturedAt: Date.now()
            });
            savedSomething = true;
          }
        }
      }

      if (savedSomething) {
        await paintCount();
        if (expanded) await openPanel();
      }
    } catch (err) {
      if (titleEl) titleEl.textContent = "capture failed: " + err;
    } finally {
      busy = false;
    }
  }

  // --- ZIP Export ---
  function parseRange(raw) {
    const m = String(raw || "").trim().match(/^(\d{8})-(\d{8})$/);
    if (!m) return null;
    const toDate = (s, end) => new Date(
      Number(s.slice(0, 4)),
      Number(s.slice(4, 6)) - 1,
      Number(s.slice(6, 8)),
      end ? 23 : 0,
      end ? 59 : 0,
      end ? 59 : 0,
      end ? 999 : 0
    );
    const start = toDate(m[1], false);
    const end = toDate(m[2], true);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return null;
    return { start: start.getTime(), end: end.getTime(), label: m[1] + "-" + m[2] };
  }

  function safePart(s) {
    return String(s || "").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
  }

  function dirName(title, videoId, maxLen = folderMaxLen) {
    const len = clampFolderMaxLen(maxLen);
    const raw = String(title || "");
    const cut = raw.indexOf("---");
    const before = safePart(cut >= 0 ? raw.slice(0, cut) : raw) || "untitled";
    const after = cut >= 0 ? raw.slice(cut + 3) : raw;
    const nextPart = safePart(after).slice(0, len) || "untitled";
    return before + "__" + safePart(videoId) + "__" + nextPart;
  }

  function dataUrlBytes(dataUrl) {
    const i = String(dataUrl || "").indexOf(",");
    if (i < 0) throw new Error("bad image");
    const bin = atob(dataUrl.slice(i + 1));
    const out = new Uint8Array(bin.length);
    for (let n = 0; n < bin.length; n++) out[n] = bin.charCodeAt(n);
    return out;
  }

  function crc32(bytes) {
    let c = -1;
    for (let i = 0; i < bytes.length; i++) {
      c ^= bytes[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ -1) >>> 0;
  }

  function u16(n) { return [n & 255, (n >> 8) & 255]; }
  function u32(n) { return [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255]; }

  function dosTimeDate(ms) {
    const d = new Date(Number.isFinite(ms) ? ms : Date.now());
    const year = Math.min(2107, Math.max(1980, d.getFullYear()));
    const month = d.getMonth() + 1;
    const day = d.getDate();
    const hours = d.getHours();
    const minutes = d.getMinutes();
    const seconds = Math.floor(d.getSeconds() / 2);
    const dosTime = (hours << 11) | (minutes << 5) | seconds;
    const dosDate = ((year - 1980) << 9) | (month << 5) | day;
    return { dosTime, dosDate };
  }

  function buildStoredZip(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const file of files) {
      const name = new TextEncoder().encode(file.name);
      const data = file.bytes;
      const crc = crc32(data);
      const { dosTime, dosDate } = dosTimeDate(file.mtime);
      const utf8 = name.length !== file.name.length ? 0x0800 : 0;
      const local = [
        0x50, 0x4b, 0x03, 0x04,
        ...u16(20), ...u16(utf8), ...u16(0),
        ...u16(dosTime), ...u16(dosDate),
        ...u32(crc), ...u32(data.length), ...u32(data.length),
        ...u16(name.length), ...u16(0)
      ];
      locals.push(new Uint8Array(local), name, data);
      const central = [
        0x50, 0x4b, 0x01, 0x02,
        ...u16(20), ...u16(20), ...u16(utf8), ...u16(0),
        ...u16(dosTime), ...u16(dosDate),
        ...u32(crc), ...u32(data.length), ...u32(data.length),
        ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
        ...u32(0), ...u32(offset)
      ];
      centrals.push(new Uint8Array(central), name);
      offset += local.length + name.length + data.length;
    }
    const centralStart = offset;
    let centralSize = 0;
    for (const part of centrals) centralSize += part.length;
    const end = new Uint8Array([
      0x50, 0x4b, 0x05, 0x06,
      ...u16(0), ...u16(0),
      ...u16(files.length), ...u16(files.length),
      ...u32(centralSize), ...u32(centralStart),
      ...u16(0)
    ]);
    return new Blob([...locals, ...centrals, end], { type: "application/zip" });
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function safeCueTag(sec) {
    return fmtTime(sec).replace(/:/g, "-");
  }

  function fmtStampDash(ms) {
    const d = new Date(Number.isFinite(ms) ? ms : Date.now());
    const p = (n) => String(n).padStart(2, "0");
    const ymd = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
    const hms = `${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
    return `${ymd}-${hms}`;
  }

  async function export2Dir() {
    const raw = prompt("Export range YYYYMMDD-YYYYMMDD", "20230101-20290101");
    if (raw == null || !String(raw).trim()) return;
    const range = parseRange(raw);
    if (!range) {
      alert("Bad range. Use YYYYMMDD-YYYYMMDD.");
      return;
    }
    const rows = (await allSnaps()).filter((row) => row.capturedAt >= range.start && row.capturedAt <= range.end);
    const byVideo = new Map();
    for (const row of rows) {
      const bag = byVideo.get(row.videoId) || [];
      bag.push(row);
      byVideo.set(row.videoId, bag);
    }
    const files = [];
    for (const [id, list] of byVideo.entries()) {
      const folderStamp = fmtStampDash(newestAt(list));
      const baseFolder = dirName(list[0].title, id, folderMaxLen);
      const folder = `${folderStamp}_${baseFolder}`;
      for (const row of list) {
        if (!row.image) continue;
        const shotStamp = fmtStampDash(row.capturedAt || Date.now());
        const shotTime = isCoverRow(row) ? "tn_cover" : `slot${row.slot}_${safeCueTag(row.cue)}`;
        const rawTitle = row.title || list[0].title || id;
        const title40 = safePart(rawTitle).slice(0, 40);
        const suffix = title40 ? `_${title40}` : "";
        const fileName = `${shotStamp}_[${safePart(id)}][${safePart(shotTime)}]${suffix}.jpg`;
        files.push({
          name: folder + "/" + fileName,
          bytes: dataUrlBytes(row.image),
          mtime: row.capturedAt || Date.now()
        });
      }
    }
    if (!files.length) {
      alert("No snapshots in that range.");
      return;
    }
    downloadBlob(buildStoredZip(files), "cue-snaps-" + range.label + ".zip");
  }

  // --- Secret hotkey toggle ("zzvv") ---
  function localSecretToggle(options) {
    const secret = options.secret || "zzvv";
    const buttonText = options.buttonText || "YT Cue";
    let keyBuffer = "";
    let button = null;

    function typing(el) {
      if (!el) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable;
    }

    function createButton() {
      if (button) return;
      button = styleBtn(document.createElement("button"));
      button.type = "button";
      button.textContent = typeof buttonText === "function" ? buttonText() : buttonText;
      Object.assign(button.style, {
        position: "fixed",
        left: "8px",
        top: "8px",
        zIndex: "2147483647",
        background: "#c0392b",
        color: "#fff",
        border: "1px solid #888",
        borderRadius: "6px",
        padding: "6px 10px",
        cursor: "pointer"
      });
      button.addEventListener("click", () => {
        if (panel) panel.style.display = panel.style.display === "none" ? "" : "none";
      });
      document.documentElement.appendChild(button);
      if (options.onShow) options.onShow();
    }

    function removeButton() {
      if (button) button.remove();
      button = null;
      if (options.onHide) options.onHide();
    }

    function onKey(e) {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      if (!e.key || e.key.length !== 1) return;
      keyBuffer = (keyBuffer + e.key.toLowerCase()).slice(-secret.length);
      if (keyBuffer !== secret) return;
      keyBuffer = "";
      if (button) removeButton();
      else createButton();
    }

    document.addEventListener("keydown", onKey, true);
    return { show: createButton, hide: removeButton };
  }

  let secretArmed = false;
  function armSecret() {
    if (secretArmed) return;
    secretArmed = true;
    const factory = globalThis.createSecretToggle || localSecretToggle;
    factory({
      secret: "zzvv",
      buttonText: "YT Cue",
      onShow: () => { if (panel) panel.style.display = ""; },
      onHide: () => { if (panel) panel.style.display = "none"; }
    });
  }

  function arm() {
    ensureUi();
    armSecret();
    paintCount().catch(() => {});
  }

  arm();
  setInterval(() => {
    arm();
    maybeCapture().catch(() => {});
  }, 1000);








})();