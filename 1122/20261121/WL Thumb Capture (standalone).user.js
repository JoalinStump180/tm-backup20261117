// ==UserScript==
// @name         WL Thumb Capture (standalone)
// @namespace    local.wl-thumb-capture
// @version      0.2.2
// @description  Standalone watch-later [WL] button on video list thumbnails with seen-pruned upward/downward extraction, UI-tunable walk cap & multi-thumb guard, zzcc toggle, and ZIP export.
// @match        https://*/*
// @match        http://*/*
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// ==/UserScript==

(function () {
  "use strict";

  const ITEMS_KEY = "wlThumbItems";
  const RULES_KEY = "wlThumbSiteRules";
  const ENABLED_KEY = "wl-thumb-capture-enabled";
  const MAX_STEPS_KEY = "wl-thumb-max-walk-steps";
  const STOP_MULTI_KEY = "wl-thumb-stop-multi-thumb";
  const MAX_CARD_THUMBS_KEY = "wl-thumb-max-card-thumbs";
  const MIN_THUMB_W_KEY = "wl-thumb-min-thumb-w";
  const MIN_THUMB_H_KEY = "wl-thumb-min-thumb-h";

  const DEFAULT_RULES = [
    "www.youtube.com; video-thumb-add-watch-later-button",
    "www.site2.com; 5%-10%, 15%-30%; video-thumb-add-watch-later-button",
    "disp-url-exclude:",
    "disp-title-exclude:"
  ];

  function clampInt(raw, def, min, max) {
    const n = Number.parseInt(String(raw ?? "").trim(), 10);
    if (!Number.isInteger(n)) return def;
    return Math.max(min, Math.min(max, n));
  }

  let enabled = GM_getValue(ENABLED_KEY, true) !== false;
  let maxWalkSteps = clampInt(GM_getValue(MAX_STEPS_KEY, 7), 7, 1, 20);
  let stopMultiThumb = GM_getValue(STOP_MULTI_KEY, true) !== false;
  let maxCardThumbs = clampInt(GM_getValue(MAX_CARD_THUMBS_KEY, 1), 1, 1, 20);
  let minThumbW = clampInt(GM_getValue(MIN_THUMB_W_KEY, 110), 110, 40, 2000);
  let minThumbH = clampInt(GM_getValue(MIN_THUMB_H_KEY, 60), 60, 30, 2000);

  let panel = null;
  let bodyEl = null;
  let listEl = null;
  let minBtn = null;
  let enabledBox = null;
  let maxStepsBox = null;
  let stopMultiBox = null;
  let maxCardThumbsBox = null;
  let minThumbWBox = null;
  let minThumbHBox = null;
  let rulesBox = null;
  let searchBox = null;
  let rangeBox = null;
  let hitCountEl = null;
  let pageLabel = null;
  let goBox = null;
  let expanded = false;
  let pageIndex = 0;
  let showAllRows = false;
  const PAGE = 10;
  let collected = [];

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

    // Feature flags may appear in either the second field or later fields.
    // This also supports the existing default rule format:
    // "www.youtube.com; video-thumb-add-watch-later-button"
    const options = parts.slice(1).join(";").toLowerCase();
    const tnCover = /\btn_cover\b/.test(options);
    const addWatchLaterButton = /\bvideo-thumb-add-watch-later-button\b/.test(options);

    return ranges.length || tnCover || addWatchLaterButton
      ? { kind: "site", host, ranges, tnCover, addWatchLaterButton }
      : null;
  }

  function parseRulesConfig(vecOrText) {
    const lines = Array.isArray(vecOrText)
      ? vecOrText
      : String(vecOrText || "").split(/\r?\n/);

    const siteMap = new Map();
    const urlExclude = [];
    const titleExclude = [];

    for (const line of lines) {
      const parsed = parseRuleLine(line);
      if (!parsed) continue;
      if (parsed.kind === "site") {
        const existing = siteMap.get(parsed.host);
        if (!existing) {
          siteMap.set(parsed.host, {
            kind: "site",
            host: parsed.host,
            ranges: parsed.ranges.slice(),
            tnCover: parsed.tnCover,
            addWatchLaterButton: parsed.addWatchLaterButton
          });
        } else {
          existing.ranges.push(...parsed.ranges);
          existing.tnCover = existing.tnCover || parsed.tnCover;
          existing.addWatchLaterButton = existing.addWatchLaterButton || parsed.addWatchLaterButton;
        }
      } else if (parsed.kind === "disp-url-exclude") {
        urlExclude.push(...parsed.tokens);
      } else if (parsed.kind === "disp-title-exclude") {
        titleExclude.push(...parsed.tokens);
      }
    }

    return {
      siteRules: [...siteMap.values()],
      urlExclude,
      titleExclude
    };
  }

  function loadRawRuleLines() {
    const saved = GM_getValue(RULES_KEY, DEFAULT_RULES);
    if (Array.isArray(saved)) return saved;
    return String(saved || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  }

  function loadRulesConfig() {
    return parseRulesConfig(loadRawRuleLines());
  }

  function saveRawRuleLines(lines) {
    GM_setValue(RULES_KEY, lines);
  }

  function findRuleForLocation(rules = loadRulesConfig().siteRules) {
    const host = location.hostname.toLowerCase();
    const bare = host.replace(/^www\./, "");
    return (
      rules.find((r) => r.host === host) ||
      rules.find((r) => r.host.replace(/^www\./, "") === bare) ||
      null
    );
  }

  function isExcluded(url, title, cfg) {
    const u = String(url || "").toLowerCase();
    const t = String(title || "").toLowerCase();
    return cfg.urlExclude.some((tok) => u.includes(tok)) || cfg.titleExclude.some((tok) => t.includes(tok));
  }

  function loadItems() {
    try {
      const rows = GM_getValue(ITEMS_KEY, []);
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  }

  function saveItems(rows) {
    GM_setValue(ITEMS_KEY, Array.isArray(rows) ? rows : []);
  }

  function videoIdFromUrl(rawUrl) {
    try {
      const u = new URL(rawUrl, location.href);
      const host = u.hostname.toLowerCase();
      if (/(^|\.)youtube\.com$/.test(host)) {
        if (u.searchParams.get("v")) return u.searchParams.get("v");
        const parts = u.pathname.split("/").filter(Boolean);
        if (["shorts", "embed", "live"].includes(parts[0])) return parts[1] || "";
      }
      if (host === "youtu.be") {
        const p = u.pathname.split("/").filter(Boolean)[0];
        if (p) return p;
      }
      const qId = u.searchParams.get("v") || u.searchParams.get("id") || u.searchParams.get("video_id") || "";
      const path = u.pathname.replace(/\/+$/, "") || "/";
      return qId ? `${host}${path}?${qId}` : `${host}${path}`;
    } catch {
      return String(rawUrl || "").trim();
    }
  }

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const st = getComputedStyle(el);
    return st.display !== "none" && st.visibility !== "hidden" && parseFloat(st.opacity || "1") > 0;
  }

  function isThumbImg(img) {
    if (!img || img.tagName !== "IMG" || !isVisible(img)) return false;
    if (img.closest("#wl-thumb-panel, #wl-toggle-btn")) return false;
    const r = img.getBoundingClientRect();
    if (r.width < minThumbW || r.height < minThumbH) return false;
    if (r.width > window.innerWidth * 0.88) return false;
    return true;
  }

  function countThumbImgs(root) {
    if (!root || !root.querySelectorAll) return 0;
    let count = 0;
    for (const img of root.querySelectorAll("img")) {
      if (isThumbImg(img)) {
        count++;
        if (count > maxCardThumbs) return count;
      }
    }
    return count;
  }

  function cleanText(s) {
    return String(s || "").replace(/\s+/g, " ").trim();
  }

  function looksLikeDurationOrStat(s) {
    const t = cleanText(s);
    if (!t) return true;
    if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(t)) return true;
    if (/^(\d+(\.\d+)?[kKmMbB]?|\d[\d,]*)\s*(views?|watching|ago|hours?|days?|weeks?|months?|years?|min|sec)$/i.test(t)) {
      return true;
    }
    return false;
  }

  function classAndIdStr(el) {
    if (!el || el.nodeType !== 1) return "";
    const id = typeof el.id === "string" ? el.id : "";
    const cls = typeof el.className === "string"
      ? el.className
      : (el.classList ? [...el.classList].join(" ") : "");
    return `${id} ${cls}`.toLowerCase();
  }

  function extractCandidateValue(el) {
    if (!el || el.nodeType !== 1) return "";
    const candidates = [
      el.getAttribute("title"),
      el.getAttribute("aria-label"),
      el.textContent
    ];
    for (const raw of candidates) {
      const txt = cleanText(raw);
      if (txt && txt.length >= 2 && !looksLikeDurationOrStat(txt)) {
        return txt;
      }
    }
    return "";
  }

  function findDownForPatterns(root, patterns, seen, rejectValue = "") {
    if (!root || root.nodeType !== 1 || seen.has(root)) return "";
    if (root.closest && root.closest("#wl-thumb-panel, #wl-toggle-btn")) {
      seen.add(root);
      return "";
    }

    const stack = [root];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node || node.nodeType !== 1 || seen.has(node)) continue;
      seen.add(node);

      if (node.closest && node.closest("#wl-thumb-panel, #wl-toggle-btn")) {
        continue;
      }

      const sig = classAndIdStr(node);
      if (sig && patterns.some((p) => sig.includes(p))) {
        const val = extractCandidateValue(node);
        if (val && val !== rejectValue && val.length <= 160) {
          return val;
        }
      }

      const children = node.children;
      if (children && children.length) {
        for (let i = children.length - 1; i >= 0; i--) {
          const ch = children[i];
          if (!seen.has(ch)) stack.push(ch);
        }
      }
    }
    return "";
  }

  function walkUpAndSearch(startEl, patterns, rejectValue = "") {
    const seen = new Set();
    if (startEl && startEl.nodeType === 1) {
      seen.add(startEl);
    }

    let cur = startEl ? startEl.parentElement : null;
    for (let step = 1; step <= maxWalkSteps; step++) {
      if (!cur || cur === document.body || cur === document.documentElement) break;

      if (stopMultiThumb && countThumbImgs(cur) > maxCardThumbs) {
        break;
      }

      const found = findDownForPatterns(cur, patterns, seen, rejectValue);
      if (found) {
        seen.clear();
        return found;
      }

      cur = cur.parentElement;
    }

    seen.clear();
    return "";
  }

  function findCardContainer(thumbEl, linkEl) {
    let cur = thumbEl || linkEl;
    let lastValid = (linkEl && linkEl.parentElement) || (thumbEl && thumbEl.parentElement) || document.body;
    for (let step = 1; step <= maxWalkSteps; step++) {
      if (!cur || !cur.parentElement || cur.parentElement === document.body || cur.parentElement === document.documentElement) {
        break;
      }
      const parent = cur.parentElement;
      if (stopMultiThumb && countThumbImgs(parent) > maxCardThumbs) {
        break;
      }
      lastValid = parent;
      cur = parent;
    }
    return lastValid;
  }

  function extractVideoUrl(card, thumbEl, linkEl) {
    if (linkEl && linkEl.href) return linkEl.href;
    if (thumbEl) {
      const parentA = thumbEl.closest("a[href]");
      if (parentA && parentA.href) return parentA.href;
    }
    if (card && card.querySelectorAll) {
      const links = [...card.querySelectorAll("a[href]")].filter((a) => {
        const h = a.getAttribute("href") || "";
        if (!h || h.startsWith("#") || h.startsWith("javascript:")) return false;
        if (/\/(@|channel|user|c|uploader|author)\b/i.test(h)) return false;
        return true;
      });
      const scored = links
        .map((a) => {
          const txt = cleanText(a.textContent || a.getAttribute("title") || a.getAttribute("aria-label") || "");
          let score = 0;
          if (/watch\?v=|\/video|\/v\/|\/shorts\//i.test(a.href)) score += 4;
          if (a.querySelector("img")) score += 2;
          if (txt.length >= 6 && !looksLikeDurationOrStat(txt)) score += 3;
          return { a, score };
        })
        .sort((x, y) => y.score - x.score);
      if (scored[0]) return scored[0].a.href;
    }
    return location.href;
  }

  function extractVideoTitle(thumbEl, card, videoUrl) {
    const byAttr = walkUpAndSearch(thumbEl, ["title", "video-title", "heading", "headline"]);
    if (byAttr && byAttr.length >= 3) return byAttr;

    if (card && card.querySelectorAll) {
      for (const a of card.querySelectorAll("a[href]")) {
        if (/\/(@|channel|user|c|uploader|author)\b/i.test(a.getAttribute("href") || "")) continue;
        if (a.href === videoUrl) {
          const t = cleanText(a.getAttribute("title") || a.getAttribute("aria-label") || a.textContent || "");
          if (t.length >= 3 && !looksLikeDurationOrStat(t)) return t;
        }
      }
      const lines = String(card.innerText || "")
        .split(/\r?\n/)
        .map(cleanText)
        .filter((t) => t.length >= 3 && !looksLikeDurationOrStat(t));
      if (lines[0]) return lines[0];
    }
    return "";
  }

  function extractUploaderName(thumbEl, card, videoTitle) {
    const byAttr = walkUpAndSearch(
      thumbEl,
      ["uploader", "author", "channel", "creator", "owner", "byline"],
      videoTitle
    );
    if (byAttr) return byAttr;

    if (card && card.querySelectorAll) {
      const channelLinks = [...card.querySelectorAll("a[href]")].filter((a) => {
        const h = (a.getAttribute("href") || "").toLowerCase();
        return (
          h.includes("/@") ||
          h.includes("/channel/") ||
          h.includes("/user/") ||
          h.includes("/c/") ||
          h.includes("/uploader/") ||
          h.includes("/author/")
        );
      });
      for (const a of channelLinks) {
        const name = cleanText(a.getAttribute("title") || a.getAttribute("aria-label") || a.textContent || "");
        if (name && name !== videoTitle && !looksLikeDurationOrStat(name)) {
          return name;
        }
      }
    }
    return "";
  }

  function findThumbContainers() {
    const results = [];
    const seen = new Set();

    const imgs = [...document.querySelectorAll("img")].filter(isThumbImg);
    for (const img of imgs) {
      const link = img.closest("a[href]");
      const container =
        (link &&
          link.querySelector("img") === img &&
          link.getBoundingClientRect().height <= img.getBoundingClientRect().height * 1.45)
          ? link
          : img.parentElement;
      if (!container || seen.has(container)) continue;
      if (container.closest("#wl-thumb-panel, #wl-toggle-btn")) continue;
      seen.add(container);
      results.push({ container, img, link });
    }

    return results;
  }

  function showCaptureDialog(entry, alreadySaved = false) {
    const old = document.getElementById("wl-capture-result-dialog");
    if (old) old.remove();

    const overlay = document.createElement("div");
    overlay.id = "wl-capture-result-dialog";
    Object.assign(overlay.style, {
      position: "fixed",
      inset: "0",
      zIndex: "2147483647",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: "16px",
      background: "rgba(0,0,0,.62)"
    });

    const dialog = document.createElement("div");
    Object.assign(dialog.style, {
      width: "min(560px, calc(100vw - 32px))",
      maxHeight: "80vh",
      overflow: "auto",
      boxSizing: "border-box",
      padding: "18px",
      borderRadius: "10px",
      background: "#fff",
      color: "#222",
      boxShadow: "0 8px 32px rgba(0,0,0,.5)",
      font: "14px/1.5 Segoe UI, sans-serif"
    });

    const heading = document.createElement("div");
    heading.textContent = alreadySaved ? "WL entry updated" : "Saved to WL";
    Object.assign(heading.style, { fontSize: "18px", fontWeight: "700", marginBottom: "12px" });

    const addField = (label, value, isUrl = false) => {
      const wrap = document.createElement("div");
      wrap.style.margin = "9px 0";
      const lab = document.createElement("div");
      lab.textContent = label;
      Object.assign(lab.style, { color: "#666", fontSize: "12px", fontWeight: "600" });
      const val = document.createElement(isUrl ? "a" : "div");
      val.textContent = value || (label === "Author / channel" ? "(author not detected)" : "(not detected)");
      Object.assign(val.style, { overflowWrap: "anywhere", fontSize: "14px" });
      if (isUrl) {
        val.href = value || "#";
        val.target = "_blank";
        val.rel = "noopener noreferrer";
        val.style.color = "#1769aa";
      }
      wrap.append(lab, val);
      dialog.appendChild(wrap);
    };

    const buttonRow = document.createElement("div");
    Object.assign(buttonRow.style, { display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "16px" });
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "Close";
    Object.assign(closeBtn.style, { padding: "7px 18px", border: "0", borderRadius: "5px", background: "#c0392b", color: "#fff", fontWeight: "700", cursor: "pointer" });
    closeBtn.addEventListener("click", () => overlay.remove());
    buttonRow.appendChild(closeBtn);

    dialog.append(heading);
    addField("Video title", entry.title || entry.videoId);
    addField("Author / channel", entry.uploader);
    addField("Video URL", entry.url, true);
    addField("Saved at", new Date(entry.savedAt).toLocaleString());
    dialog.appendChild(buttonRow);
    overlay.appendChild(dialog);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
    document.addEventListener("keydown", function onEsc(e) {
      if (e.key === "Escape" && overlay.isConnected) {
        overlay.remove();
        document.removeEventListener("keydown", onEsc);
      }
    });
    document.documentElement.appendChild(overlay);
    closeBtn.focus();
  }

  function recordWatchLater(thumbEl, linkEl, btnEl) {
    const card = findCardContainer(thumbEl, linkEl);
    const videoUrl = extractVideoUrl(card, thumbEl, linkEl);
    const vid = videoIdFromUrl(videoUrl) || videoUrl;
    const title = extractVideoTitle(thumbEl, card, videoUrl) || vid;
    const uploader = extractUploaderName(thumbEl, card, title);
    const thumbSrc = (thumbEl && (thumbEl.currentSrc || thumbEl.src)) || "";

    const rows = loadItems();
    const existing = rows.find((r) => r.videoId === vid || r.url === videoUrl);
    const entry = {
      key: existing ? existing.key : `${vid}__${Date.now()}`,
      videoId: vid,
      title,
      uploader,
      url: videoUrl,
      thumbSrc,
      site: location.hostname.toLowerCase(),
      savedAt: Date.now()
    };

    const next = rows.filter((r) => r.key !== entry.key);
    next.push(entry);
    saveItems(next);
    showCaptureDialog(entry, Boolean(existing));

    if (btnEl) {
      btnEl.textContent = "WL ✓";
      btnEl.style.background = "#1e8449";
    }
    if (expanded) renderPanel();
  }

  function attachWatchLaterButtons() {
    if (!enabled) return;
    const rule = findRuleForLocation();
    if (!rule || !rule.addWatchLaterButton) return;

    const thumbs = findThumbContainers();
    for (const { container, img, link } of thumbs) {
      if (container.querySelector(".wl-thumb-btn")) continue;

      const pos = getComputedStyle(container).position;
      if (pos === "static") {
        container.style.position = "relative";
      }

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "wl-thumb-btn";
      btn.textContent = "WL";
      btn.title = "Save to Watch Later (capture title & uploader)";

      Object.assign(btn.style, {
        position: "absolute",
        right: "6px",
        bottom: "6px",
        zIndex: "2147483640",
        background: "rgba(20, 20, 20, 0.88)",
        color: "#fff",
        border: "1px solid rgba(255, 255, 255, 0.55)",
        borderRadius: "4px",
        padding: "4px 10px",
        minWidth: "48px",
        minHeight: "30px",
        font: "bold 14px/1.3 Segoe UI, sans-serif",
        cursor: "pointer",
        lineHeight: "20px",
        boxShadow: "0 1px 4px rgba(0,0,0,.45)"
      });

      const stopNav = (e) => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      };

      btn.addEventListener("pointerdown", stopNav, true);
      btn.addEventListener("mousedown", stopNav, true);
      btn.addEventListener("click", (e) => {
        stopNav(e);
        recordWatchLater(img, link, btn);
      }, true);

      container.appendChild(btn);
    }
  }

  function monthRange(raw) {
    const m = String(raw || "").trim().match(/^(\d{6})\s+(\d{6})$/);
    if (!m) return null;
    const start = new Date(+m[1].slice(0, 4), +m[1].slice(4, 6) - 1, 1).getTime();
    const endMs = new Date(+m[2].slice(0, 4), +m[2].slice(4, 6), 0, 23, 59, 59, 999).getTime();
    return start <= endMs ? { start, end: endMs } : null;
  }

  function collectHits(keyword) {
    const rows = loadItems();
    const cfg = loadRulesConfig();
    const q = String(keyword || "").trim().toLowerCase();
    const range = monthRange(rangeBox && rangeBox.value);

    return rows
      .filter((row) => {
        const when = row.savedAt || 0;
        if (range && (when < range.start || when > range.end)) return false;
        if (isExcluded(row.url, row.title, cfg)) return false;
        if (!q) return true;
        const hay = [row.title, row.uploader, row.url, row.videoId, row.site].join(" ").toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  }

  function pageCount() {
    return showAllRows ? 1 : Math.max(1, Math.ceil(collected.length / PAGE));
  }

  function stampParts(ms) {
    const d = new Date(ms || Date.now());
    const p = (n) => String(n).padStart(2, "0");
    return {
      date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`,
      time: `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
    };
  }

  function cell(text, width) {
    const td = document.createElement("td");
    td.textContent = text || "";
    td.style.padding = "5px 8px";
    td.style.borderBottom = "1px solid #eee";
    td.style.whiteSpace = "nowrap";
    td.style.overflow = "hidden";
    td.style.textOverflow = "ellipsis";
    td.style.color = "#222";
    if (width) td.style.width = width;
    return td;
  }

  function renderPanel() {
    if (!listEl) return;
    collected = collectHits(searchBox ? searchBox.value : "");
    if (pageIndex >= pageCount()) pageIndex = 0;

    if (hitCountEl) hitCountEl.textContent = `hits ${collected.length}`;
    if (pageLabel) pageLabel.textContent = `${pageIndex + 1} / ${pageCount()}`;

    listEl.replaceChildren();
    const slice = showAllRows
      ? collected
      : collected.slice(pageIndex * PAGE, pageIndex * PAGE + PAGE);

    const table = document.createElement("table");
    table.style.width = "100%";
    table.style.borderCollapse = "collapse";
    table.style.tableLayout = "fixed";
    table.style.background = "#fff";
    table.style.color = "#222";

    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    for (const [label, width] of [
      ["Date", "86px"],
      ["Time", "66px"],
      ["Title", "190px"],
      ["Uploader", "130px"],
      ["URL", ""],
      ["Act", "64px"]
    ]) {
      const th = document.createElement("th");
      th.textContent = label;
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
      td.colSpan = 6;
      td.textContent = collected.length ? "No items on this page." : "No saved WL items.";
      td.style.padding = "12px";
      td.style.color = "#777";
      tr.appendChild(td);
      tb.appendChild(tr);
    } else {
      slice.forEach((row, idx) => {
        const num = pageIndex * PAGE + idx + 1;
        const stamp = stampParts(row.savedAt);
        const titleCell = cell(`${num}. ${row.title || row.videoId}`, "190px");
        titleCell.title = row.title || row.videoId;
        const upCell = cell(row.uploader || "-", "130px");
        upCell.title = row.uploader || "";
        const urlCell = cell(row.url || "");
        urlCell.title = row.url || "";

        const actTd = document.createElement("td");
        actTd.style.padding = "4px 6px";
        actTd.style.borderBottom = "1px solid #eee";
        const delBtn = styleBtn(document.createElement("button"));
        delBtn.type = "button";
        delBtn.textContent = "del";
        delBtn.style.height = "20px";
        delBtn.style.padding = "0 6px";
        delBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          saveItems(loadItems().filter((x) => x.key !== row.key));
          renderPanel();
        });
        actTd.appendChild(delBtn);

        const tr = document.createElement("tr");
        tr.append(cell(stamp.date, "86px"), cell(stamp.time, "66px"), titleCell, upCell, urlCell, actTd);
        tb.appendChild(tr);
      });
    }

    table.appendChild(tb);
    listEl.appendChild(table);
  }

  // --- ZIP Export ---
  function parseDateRange(raw) {
    const m = String(raw || "").trim().match(/^(\d{8})-(\d{8})$/);
    if (!m) return null;
    const toDate = (s, end) =>
      new Date(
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
    return { start: start.getTime(), end: end.getTime(), label: `${m[1]}-${m[2]}` };
  }

  function safePart(s) {
    return String(s || "").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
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
    return {
      dosTime: (hours << 11) | (minutes << 5) | seconds,
      dosDate: ((year - 1980) << 9) | (month << 5) | day
    };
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

  function exportZip() {
    const raw = prompt("Export WL range YYYYMMDD-YYYYMMDD", "20230101-20290101");
    if (raw == null || !String(raw).trim()) return;
    const range = parseDateRange(raw);
    if (!range) {
      alert("Bad range. Use YYYYMMDD-YYYYMMDD.");
      return;
    }
    const items = loadItems().filter((r) => (r.savedAt || 0) >= range.start && (r.savedAt || 0) <= range.end);
    if (!items.length) {
      alert("No WL items in that range.");
      return;
    }

    const enc = new TextEncoder();
    const files = [
      {
        name: `wl-${range.label}/watch_later.json`,
        bytes: enc.encode(JSON.stringify(items, null, 2)),
        mtime: Date.now()
      }
    ];

    for (const row of items) {
      const folderTitle = safePart(row.title || row.videoId || "untitled").slice(0, 60) || "untitled";
      const folderUp = safePart(row.uploader || "unknown_uploader").slice(0, 40) || "unknown_uploader";
      const folder = `wl-${range.label}/${safePart(row.videoId || "item")}_${folderTitle}__${folderUp}`;
      const metaText = [
        `title: ${row.title || ""}`,
        `uploader: ${row.uploader || ""}`,
        `url: ${row.url || ""}`,
        `videoId: ${row.videoId || ""}`,
        `site: ${row.site || ""}`,
        `savedAt: ${new Date(row.savedAt || Date.now()).toISOString()}`
      ].join("\n");
      files.push({
        name: `${folder}/info.txt`,
        bytes: enc.encode(metaText),
        mtime: row.savedAt || Date.now()
      });
    }

    downloadBlob(buildStoredZip(files), `wl-export-${range.label}.zip`);
  }

  function makeNumInput(val, title, width, onChange) {
    const inp = document.createElement("input");
    inp.type = "text";
    inp.value = String(val);
    inp.title = title;
    inp.style.width = width;
    inp.style.color = "#111";
    inp.style.background = "#fff";
    inp.style.border = "1px solid #888";
    inp.style.borderRadius = "3px";
    inp.style.padding = "1px 4px";
    inp.addEventListener("change", () => onChange(inp));
    return inp;
  }

  function ensureUi() {
    if (panel && panel.isConnected) return;

    panel = document.createElement("div");
    panel.id = "wl-thumb-panel";
    Object.assign(panel.style, {
      position: "fixed",
      zIndex: "2147483647",
      left: "8px",
      top: "44px",
      width: "780px",
      maxWidth: "calc(100vw - 16px)",
      background: "rgba(0,0,0,.86)",
      color: "#fff",
      font: "12px/1.4 Consolas, monospace",
      borderRadius: "6px",
      display: "none"
    });

    const bar = document.createElement("div");
    Object.assign(bar.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      padding: "5px 8px",
      background: "rgba(255,255,255,.12)"
    });

    const titleSpan = document.createElement("span");
    titleSpan.textContent = "WL Thumb Capture (zzcc)";

    const enLabel = document.createElement("label");
    enLabel.style.display = "flex";
    enLabel.style.alignItems = "center";
    enLabel.style.gap = "4px";
    enabledBox = document.createElement("input");
    enabledBox.type = "checkbox";
    enabledBox.checked = enabled;
    enabledBox.addEventListener("change", () => {
      enabled = enabledBox.checked;
      GM_setValue(ENABLED_KEY, enabled);
      if (enabled) attachWatchLaterButtons();
    });
    enLabel.append(enabledBox, document.createTextNode("active"));

    minBtn = styleBtn(document.createElement("button"));
    minBtn.type = "button";
    minBtn.textContent = "+";
    Object.assign(minBtn.style, {
      color: "#fff",
      background: "#c0392b",
      border: "1px solid rgba(255,255,255,.4)",
      width: "24px",
      height: "20px",
      padding: "0"
    });

    bar.append(titleSpan, enLabel, minBtn);

    const fixed = document.createElement("div");
    fixed.style.padding = "6px";

    const actions = document.createElement("div");
    actions.style.marginBottom = "6px";

    const clearBtn = styleBtn(document.createElement("button"));
    clearBtn.type = "button";
    clearBtn.textContent = "clear all WL";
    clearBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!confirm("Clear all saved WL items?")) return;
      saveItems([]);
      renderPanel();
    });

    const exportBtn = styleBtn(document.createElement("button"));
    exportBtn.type = "button";
    exportBtn.textContent = "export .zip";
    exportBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      exportZip();
    });

    actions.append(clearBtn, exportBtn);

    // Tunable walk & multi-thumb guard row
    const tuneRow = document.createElement("div");
    tuneRow.style.display = "flex";
    tuneRow.style.alignItems = "center";
    tuneRow.style.gap = "10px";
    tuneRow.style.flexWrap = "wrap";
    tuneRow.style.marginBottom = "6px";
    tuneRow.style.padding = "4px 6px";
    tuneRow.style.background = "rgba(255,255,255,.07)";
    tuneRow.style.borderRadius = "4px";

    const stepsLbl = document.createElement("span");
    stepsLbl.textContent = "walk steps:";
    maxStepsBox = makeNumInput(maxWalkSteps, "Max parent steps to walk up (1-20)", "36px", (inp) => {
      maxWalkSteps = clampInt(inp.value, 7, 1, 20);
      inp.value = String(maxWalkSteps);
      GM_setValue(MAX_STEPS_KEY, maxWalkSteps);
    });

    const multiLbl = document.createElement("label");
    multiLbl.style.display = "flex";
    multiLbl.style.alignItems = "center";
    multiLbl.style.gap = "4px";
    multiLbl.title = "Stop walking up when ancestor contains more than N thumbnail images";
    stopMultiBox = document.createElement("input");
    stopMultiBox.type = "checkbox";
    stopMultiBox.checked = stopMultiThumb;
    stopMultiBox.addEventListener("change", () => {
      stopMultiThumb = stopMultiBox.checked;
      GM_setValue(STOP_MULTI_KEY, stopMultiThumb);
    });
    multiLbl.append(stopMultiBox, document.createTextNode("stop multi-thumb >"));

    maxCardThumbsBox = makeNumInput(maxCardThumbs, "Max allowed thumbnail images inside single card (1-20)", "34px", (inp) => {
      maxCardThumbs = clampInt(inp.value, 1, 1, 20);
      inp.value = String(maxCardThumbs);
      GM_setValue(MAX_CARD_THUMBS_KEY, maxCardThumbs);
    });

    const resLbl = document.createElement("span");
    resLbl.textContent = "min img WxH:";
    minThumbWBox = makeNumInput(minThumbW, "Minimum thumbnail width (px)", "44px", (inp) => {
      minThumbW = clampInt(inp.value, 110, 40, 2000);
      inp.value = String(minThumbW);
      GM_setValue(MIN_THUMB_W_KEY, minThumbW);
      attachWatchLaterButtons();
    });
    const xSpan = document.createElement("span");
    xSpan.textContent = "x";
    minThumbHBox = makeNumInput(minThumbH, "Minimum thumbnail height (px)", "40px", (inp) => {
      minThumbH = clampInt(inp.value, 60, 30, 2000);
      inp.value = String(minThumbH);
      GM_setValue(MIN_THUMB_H_KEY, minThumbH);
      attachWatchLaterButtons();
    });

    tuneRow.append(stepsLbl, maxStepsBox, multiLbl, maxCardThumbsBox, resLbl, minThumbWBox, xSpan, minThumbHBox);

    const searchRow = document.createElement("div");
    searchRow.style.display = "flex";
    searchRow.style.alignItems = "center";
    searchRow.style.gap = "6px";
    searchRow.style.flexWrap = "wrap";
    searchRow.style.marginBottom = "6px";

    searchBox = document.createElement("input");
    searchBox.type = "search";
    searchBox.placeholder = "Search title, uploader, url";
    searchBox.style.flex = "1";
    searchBox.style.minWidth = "140px";
    searchBox.addEventListener("input", () => {
      showAllRows = false;
      pageIndex = 0;
      renderPanel();
    });

    rangeBox = document.createElement("input");
    rangeBox.type = "text";
    rangeBox.placeholder = "202601 202612";
    rangeBox.style.width = "110px";
    rangeBox.addEventListener("input", () => {
      showAllRows = false;
      pageIndex = 0;
      renderPanel();
    });

    hitCountEl = document.createElement("span");
    hitCountEl.textContent = "hits 0";

    const prevBtn = styleBtn(document.createElement("button"));
    prevBtn.type = "button";
    prevBtn.textContent = "prev";
    prevBtn.addEventListener("click", () => {
      if (pageIndex > 0) {
        pageIndex--;
        renderPanel();
      }
    });

    const nextBtn = styleBtn(document.createElement("button"));
    nextBtn.type = "button";
    nextBtn.textContent = "next";
    nextBtn.addEventListener("click", () => {
      if (pageIndex + 1 < pageCount()) {
        pageIndex++;
        renderPanel();
      }
    });

    pageLabel = document.createElement("span");
    pageLabel.textContent = "1 / 1";

    goBox = document.createElement("input");
    goBox.type = "text";
    goBox.placeholder = "#";
    goBox.style.width = "42px";

    const goBtn = styleBtn(document.createElement("button"));
    goBtn.type = "button";
    goBtn.textContent = "go";
    goBtn.addEventListener("click", () => {
      const n = Number.parseInt(goBox.value, 10);
      if (!Number.isInteger(n) || n < 1 || !collected.length) return;
      pageIndex = Math.ceil(Math.min(n, collected.length) / PAGE) - 1;
      renderPanel();
    });

    const showAllBtn = styleBtn(document.createElement("button"));
    showAllBtn.type = "button";
    showAllBtn.textContent = "show all";
    showAllBtn.title = "Clear search/date filters and display every saved WL entry";
    showAllBtn.addEventListener("click", () => {
      if (searchBox) searchBox.value = "";
      if (rangeBox) rangeBox.value = "";
      showAllRows = true;
      pageIndex = 0;
      renderPanel();
    });

    const pagedBtn = styleBtn(document.createElement("button"));
    pagedBtn.type = "button";
    pagedBtn.textContent = "paged view";
    pagedBtn.title = "Return to 10 entries per page";
    pagedBtn.addEventListener("click", () => {
      showAllRows = false;
      pageIndex = 0;
      renderPanel();
    });

    searchRow.append(searchBox, rangeBox, hitCountEl, prevBtn, nextBtn, pageLabel, goBox, goBtn, showAllBtn, pagedBtn);

    rulesBox = document.createElement("textarea");
    rulesBox.rows = 3;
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
      saveRawRuleLines(lines);
      attachWatchLaterButtons();
      if (expanded) renderPanel();
    });

    bodyEl = document.createElement("div");
    bodyEl.style.display = "none";
    bodyEl.style.maxHeight = "65vh";
    bodyEl.style.overflow = "auto";
    bodyEl.style.background = "#fff";

    listEl = document.createElement("div");
    bodyEl.appendChild(listEl);

    fixed.append(actions, tuneRow, searchRow, rulesBox);
    panel.append(bar, fixed, bodyEl);
    document.documentElement.appendChild(panel);

    minBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      expanded = !expanded;
      bodyEl.style.display = expanded ? "" : "none";
      minBtn.textContent = expanded ? "–" : "+";
      if (expanded) renderPanel();
    });
  }

  function armSecretToggle() {
    const secret = "zzcc";
    let keyBuffer = "";
    let toggleBtn = null;

    function isTyping(el) {
      if (!el) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable;
    }

    function showToggle() {
      if (toggleBtn) return;
      toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.id = "wl-toggle-btn";
      toggleBtn.textContent = "WL";
      Object.assign(toggleBtn.style, {
        position: "fixed",
        left: "8px",
        top: "8px",
        zIndex: "2147483647",
        background: "#c0392b",
        color: "#fff",
        border: "1px solid #888",
        borderRadius: "6px",
        padding: "5px 10px",
        font: "bold 12px/1.2 Consolas, monospace",
        cursor: "pointer"
      });
      toggleBtn.addEventListener("click", () => {
        ensureUi();
        panel.style.display = panel.style.display === "none" ? "" : "none";
        if (panel.style.display !== "none" && expanded) renderPanel();
      });
      document.documentElement.appendChild(toggleBtn);
      ensureUi();
      panel.style.display = "";
      if (expanded) renderPanel();
    }

    function hideToggle() {
      if (toggleBtn) toggleBtn.remove();
      toggleBtn = null;
      if (panel) panel.style.display = "none";
    }

    document.addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (!e.key || e.key.length !== 1) return;
      keyBuffer = (keyBuffer + e.key.toLowerCase()).slice(-secret.length);
      if (keyBuffer !== secret) return;
      keyBuffer = "";
      if (toggleBtn) hideToggle();
      else showToggle();
    }, true);
  }

  ensureUi();
  armSecretToggle();
  attachWatchLaterButtons();

  setInterval(() => {
    ensureUi();
    attachWatchLaterButtons();
  }, 1200);
})();