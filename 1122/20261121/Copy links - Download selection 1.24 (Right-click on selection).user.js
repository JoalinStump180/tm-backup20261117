// ==UserScript==
// @name         Copy links / Download selection 1.24  (Right-click on selection)
// @namespace    local.copy-links-in-selection
// @version      1.24
// @description  v1.24: GitHub code HTML exports preserve code layout and support original/dark/light themes.
// @match        *://*/*
// @run-at       document-end
// @grant        none
// ==/UserScript==

(function () {
  "use strict";

  const MENU_ID = "__copy_links_menu__";
  const BAR_ID = "__copy_links_bar__";

  let lastSelectionText = "";
  let lastRanges = [];

  function captureSelection() {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      const txt = String(sel);
      if (txt.trim().length > 0) {
        lastSelectionText = txt;
        lastRanges = [];
        for (let i = 0; i < sel.rangeCount; i++) {
          lastRanges.push(sel.getRangeAt(i).cloneRange());
        }
      }
    }
  }

  document.addEventListener("selectionchange", captureSelection, true);
  document.addEventListener("mouseup", captureSelection, true);
  document.addEventListener("keyup", captureSelection, true);

  function getLiveSelectionText() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return "";
    return String(sel);
  }

  function selectionFragmentFromLiveSelection() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;

    const frag = document.createDocumentFragment();
    let hasContent = false;

    for (let i = 0; i < sel.rangeCount; i++) {
      const range = sel.getRangeAt(i);
      if (!range.collapsed) {
        frag.appendChild(range.cloneContents());
        hasContent = true;
      }
    }

    if (hasContent) return frag;

    // Fallback using live text only when the range itself is collapsed
    const text = String(sel);
    if (text) {
      frag.appendChild(document.createTextNode(text));
      return frag;
    }

    return null;
  }

  function findGithubCodeBlock(node) {
    const el = node && node.nodeType === 1 ? node : node?.parentElement;
    if (!el) return null;
    return el.closest([
      '[data-testid="code-view"]',
      '[class*="react-code-lines"]',
      '[class*="blob-wrapper"]',
      'table.js-file-line-container',
      'div.highlight',
      'pre'
    ].join(","));
  }

  function detectCodeLang(blockEl) {
    if (!blockEl) return "";
    const candidates = [
      blockEl.getAttribute("data-language"),
      blockEl.getAttribute("lang"),
      blockEl.querySelector?.("[data-language]")?.getAttribute?.("data-language"),
      blockEl.closest?.("[data-paste-markdown-skip]")?.querySelector?.("[data-language]")?.getAttribute?.("data-language"),
    ];
    for (const c of candidates) {
      if (c && typeof c === "string") {
        const clean = c.trim().toLowerCase().replace(/[^a-z0-9_+-]/g, "");
        if (clean) return clean;
      }
    }
    const cls = `${blockEl.className || ""} ${blockEl.parentElement?.className || ""}`;
    const m = cls.match(/\b(?:language-|lang-)([a-z0-9_+-]+)\b/i);
    return m ? m[1].toLowerCase() : "";
  }

  function extractGithubCodeText() {
    const sel = window.getSelection();
    const r = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    const lastR = lastRanges.length > 0 ? lastRanges[0] : null;
    const anchor = (r && r.startContainer) || (lastR && lastR.startContainer) || null;
    const block = findGithubCodeBlock(anchor);

    if (block) {
      // GitHub table-based code view: extract only code cells (.blob-code-inner)
      const codeCells = block.querySelectorAll?.(".blob-code-inner");
      if (codeCells && codeCells.length > 0) {
        return Array.from(codeCells)
          .map((cell) => cell.textContent.replace(/\r?\n$/, ""))
          .join("\n");
      }

      // GitHub React code view: prefer line text elements when present
      const lineEls = block.querySelectorAll?.('[data-testid="react-code-line"], .react-code-text, td.blob-code');
      if (lineEls && lineEls.length > 0) {
        return Array.from(lineEls)
          .map((line) => (line.querySelector?.(".blob-code-inner")?.textContent ?? line.textContent).replace(/\r?\n$/, ""))
          .join("\n");
      }

      const raw = block.innerText || block.textContent || "";
      if (raw.trim()) return raw.replace(/\r\n/g, "\n");
    }

    const liveFrag = selectionFragmentFromLiveSelection();
    if (liveFrag) {
      const holder = document.createElement("div");
      holder.appendChild(liveFrag);
      return (holder.textContent || getLiveSelectionText() || "").replace(/\r\n/g, "\n");
    }

    return (getLiveSelectionText() || lastSelectionText || "").replace(/\r\n/g, "\n");
  }

  function findUserBubble(node) {
    const el = node && node.nodeType === 1 ? node : node?.parentElement;
    if (!el) return null;
    return el.closest(
      'user-query, .query-text, [class*="user-query"], [class*="query-content"], [data-test-id*="user"], [class*="prompt"]'
    );
  }

  function hasRealSelection() {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      if (!sel.isCollapsed) return true;
      if (String(sel).trim().length > 0) return true;
      const r = sel.getRangeAt(0);
      if (findGithubCodeBlock(r.startContainer)) return true;
    }
    return lastRanges.length > 0 && lastSelectionText.trim().length > 0;
  }

  function getEffectiveSelection() {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed && String(sel).trim().length > 0) {
      const text = String(sel);
      const ranges = Array.from({ length: sel.rangeCount }, (_, i) => sel.getRangeAt(i));
      return {
        text,
        ranges,
        toString() {
          if (this.text) return this.text;
          return this.ranges.map((r) => r.toString()).join("");
        },
      };
    }

    const validRanges = lastRanges.filter((r) => {
      try {
        return r.startContainer && r.startContainer.isConnected && r.endContainer && r.endContainer.isConnected;
      } catch {
        return false;
      }
    });

    const fallbackText =
      lastSelectionText || validRanges.map((r) => r.toString()).join("");

    return {
      text: fallbackText,
      ranges: validRanges,
      toString() {
        if (this.text) return this.text;
        return this.ranges.map((r) => r.toString()).join("");
      },
    };
  }

  function absUrl(href) {
    try {
      return new URL(href, location.href).href;
    } catch {
      return "";
    }
  }

  function closestLink(node) {
    while (node && node !== document && node !== document.documentElement) {
      if (node.nodeType === 1 && node.tagName === "A" && node.hasAttribute("href")) {
        return node;
      }
      node = node.parentNode || node.parentElement;
    }
    return null;
  }

  function linksInSelection() {
    const { ranges } = getEffectiveSelection();
    const urls = [];
    const seen = new Set();

    function add(href) {
      const u = absUrl(href);
      if (!u || seen.has(u)) return;
      seen.add(u);
      urls.push(u);
    }

    if (!ranges.length) return urls;

    for (const range of ranges) {
      try {
        const frag = range.cloneContents();
        frag.querySelectorAll("a[href]").forEach((a) => add(a.getAttribute("href")));
      } catch {}
      add(closestLink(range.startContainer)?.getAttribute?.("href"));
      add(closestLink(range.endContainer)?.getAttribute?.("href"));
      add(closestLink(range.commonAncestorContainer)?.getAttribute?.("href"));
    }
    return urls;
  }

  const STYLE_PROPS = [
    "color", "background-color", "font-family", "font-size", "font-weight",
    "font-style", "text-decoration", "line-height", "letter-spacing",
    "text-align", "border", "border-radius"
  ];

  function getInlineCss(el) {
    const cs = window.getComputedStyle(el);
    const rules = [];
    for (const prop of STYLE_PROPS) {
      const val = cs.getPropertyValue(prop);
      if (prop === "background-color" && (val === "rgba(0, 0, 0, 0)" || val === "transparent")) {
        continue;
      }
      if (val) rules.push(`${prop}:${val}`);
    }
    return rules.join(";");
  }

  function selectionFragment(withStyles = false, includeFullBubbles = true) {
    const eff = getEffectiveSelection();
    const { ranges, text } = eff;

    if (!ranges.length) {
      if (text && text.trim()) {
        const frag = document.createDocumentFragment();
        frag.appendChild(document.createTextNode(text));
        return frag;
      }
      return null;
    }

    const tagged = [];
    const rangeEntries = [];
    const seenBubbles = new Set();

    for (const range of ranges) {
      const startBubble = includeFullBubbles ? findUserBubble(range.startContainer) : null;
      const endBubble = includeFullBubbles ? findUserBubble(range.endContainer) : null;
      const bubble = startBubble || endBubble || null;

      if (withStyles) {
        const root = range.commonAncestorContainer.nodeType === 1
          ? range.commonAncestorContainer
          : range.commonAncestorContainer.parentElement;
        if (root) {
          const candidates = [root, ...root.querySelectorAll("*")];
          for (const el of candidates) {
            try {
              if (range.intersectsNode(el) && !el.hasAttribute("data-saved-style")) {
                el.setAttribute("data-saved-style", getInlineCss(el));
                tagged.push(el);
              }
            } catch {}
          }
        }
      }

      if (bubble) {
        if (!seenBubbles.has(bubble)) {
          seenBubbles.add(bubble);
          rangeEntries.push({ type: "bubble", bubble });
        }
      } else {
        rangeEntries.push({ type: "range", range });
      }
    }

    const frag = document.createDocumentFragment();
    let hasContent = false;

    for (const entry of rangeEntries) {
      if (entry.type === "bubble") {
        frag.appendChild(entry.bubble.cloneNode(true));
        hasContent = true;
      } else {
        try {
          if (!entry.range.collapsed) {
            frag.appendChild(entry.range.cloneContents());
            hasContent = true;
          }
        } catch {}
      }
    }

    for (const el of tagged) {
      el.removeAttribute("data-saved-style");
    }

    if (hasContent) return frag;

    if (text && text.trim()) {
      frag.appendChild(document.createTextNode(text));
      return frag;
    }

    return null;
  }

  function fragmentToHtml(frag) {
    if (!frag) return "";
    const div = document.createElement("div");
    div.appendChild(frag.cloneNode(true));

    div.querySelectorAll("[data-saved-style]").forEach((el) => {
      const saved = el.getAttribute("data-saved-style");
      const existing = el.getAttribute("style") || "";
      el.setAttribute("style", existing ? `${saved};${existing}` : saved);
      el.removeAttribute("data-saved-style");
    });

    const layoutProps = [
      "display", "position", "top", "right", "bottom", "left", "inset",
      "width", "min-width", "max-width", "height", "min-height", "max-height",
      "flex", "flex-basis", "flex-grow", "flex-shrink", "flex-flow", "flex-direction",
      "align-items", "align-self", "justify-content", "justify-self",
      "order", "grid", "grid-area", "grid-template-columns", "grid-template-rows",
      "grid-column", "grid-row", "gap", "column-gap", "row-gap",
      "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
      "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
      "overflow", "overflow-x", "overflow-y", "transform", "translate",
      "z-index", "contain", "float", "box-sizing", "white-space"
    ];
    div.querySelectorAll("[style]").forEach((el) => {
      layoutProps.forEach((prop) => el.style.removeProperty(prop));
      if (!el.getAttribute("style") || !el.getAttribute("style").trim()) {
        el.removeAttribute("style");
      }
    });

    div.querySelectorAll("a[href]").forEach((a) => {
      const abs = absUrl(a.getAttribute("href"));
      if (abs) a.setAttribute("href", abs);
    });
    div.querySelectorAll("img[src]").forEach((img) => {
      const abs = absUrl(img.getAttribute("src"));
      if (abs) img.setAttribute("src", abs);
    });
    return div.innerHTML;
  }

  function fragmentToMarkdown(frag) {
    if (!frag) return "";
    const div = document.createElement("div");
    div.appendChild(frag.cloneNode(true));

    function walk(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        return (node.nodeValue || "")
          .replace(/[ \t]+/g, " ")
          .replace(/\r\n/g, "\n")
          .replace(/\r/g, "\n");
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return "";

      const tag = node.tagName;
      const children = Array.from(node.childNodes).map(walk).join("");

      if (tag === "BR") return "\n";
      if (tag === "P" || tag === "DIV" || tag === "ARTICLE" || tag === "SECTION") {
        const trimmed = children.replace(/^\s+|\s+$/g, "");
        return trimmed ? trimmed + "\n\n" : "";
      }
      if (/^H[1-6]$/.test(tag)) {
        const level = Number(tag[1]);
        return "#".repeat(level) + " " + children.trim() + "\n\n";
      }
      if (tag === "STRONG" || tag === "B") return "**" + children.trim() + "**";
      if (tag === "EM" || tag === "I") return "*" + children.trim() + "*";
      if (tag === "CODE") return "`" + children.trim() + "`";
      if (tag === "PRE") return "```\n" + children.replace(/^\s+|\s+$/g, "") + "\n```\n\n";
      if (tag === "A") {
        const href = absUrl(node.getAttribute("href")) || node.getAttribute("href") || "";
        const text = children.trim() || href;
        return href ? `[${text}](${href})` : text;
      }
      if (tag === "IMG") {
        const src = absUrl(node.getAttribute("src")) || node.getAttribute("src") || "";
        const alt = node.getAttribute("alt") || "";
        return src ? `![${alt}](${src})` : "";
      }
      if (tag === "LI") return "- " + children.trim() + "\n";
      if (tag === "UL" || tag === "OL") return children + "\n";
      if (tag === "BLOCKQUOTE") {
        return children.trim().split("\n").map((line) => "> " + line).join("\n") + "\n\n";
      }
      return children;
    }

    return walk(div).replace(/\n{3,}/g, "\n\n").trim() + "\n";
  }

  function ensureBar() {
    let bar = document.getElementById(BAR_ID);
    if (bar) return bar;
    bar = document.createElement("div");
    bar.id = BAR_ID;
    bar.style.cssText = [
      "position:fixed", "top:8px", "left:50%", "transform:translateX(-50%)",
      "z-index:2147483647", "max-width:min(90vw,720px)", "padding:8px 14px",
      "border-radius:10px", "background:rgba(12,12,12,.75)", "color:#f3f3f3",
      "font:12px/1.35 Segoe UI,system-ui,sans-serif", "pointer-events:none",
      "box-shadow:0 4px 18px rgba(0,0,0,.28)"
    ].join(";");
    document.documentElement.appendChild(bar);
    return bar;
  }

  function toast(main, detail) {
    const bar = ensureBar();
    bar.innerHTML =
      `<div style="font-weight:700;font-size:13px">${escapeHtml(main)}</div>` +
      (detail ? `<div style="opacity:.8;margin-top:2px;overflow-wrap:anywhere">${escapeHtml(detail)}</div>` : "");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { if (bar.parentNode) bar.remove(); }, 3500);
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function filenameBase() {
    const title = (document.title || "page")
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
      .replace(/[. ]+$/g, "")
      .trim()
      .slice(0, 80) || "page";
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const stamp =
      now.getFullYear() +
      pad(now.getMonth() + 1) +
      pad(now.getDate()) +
      "-" +
      pad(now.getHours()) +
      pad(now.getMinutes()) +
      pad(now.getSeconds());
    return `${title} - ${stamp}`;
  }

  function downloadBlob(content, mime, ext) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filenameBase() + ext;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1500);
    toast(`downloaded ${ext}`, a.download);
  }

  async function copyText(text) {
    if (!text) return false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;left:-9999px;top:0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  function buildExportHtmlDocument(bodyHtml, codeTheme = "original") {
    const themeClass = codeTheme === "dark"
      ? "gemini-code-theme-dark"
      : codeTheme === "light"
        ? "gemini-code-theme-light"
        : "gemini-code-theme-original";

    return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(document.title || "selection")}</title>
<style>
  :root{--export-max-width:1100px}
  *{box-sizing:border-box}
  html,body{max-width:100%;overflow-x:clip}
  html{width:100%;min-width:0}
  body{font:14px/1.55 system-ui,sans-serif;margin:0 auto;padding:24px;color:#202124;background:#fff;width:100%;max-width:var(--export-max-width);min-width:0}
  img,video,canvas,svg{max-width:100%;height:auto}
  p,li,div,span,code,pre{max-width:100%;overflow-wrap:anywhere;word-break:break-word}
  button[aria-label*="more" i],
  button[aria-label*="options" i],
  button[aria-label*="menu" i],
  button[aria-label*="thumbs" i],
  button[aria-label*="like" i],
  button[aria-label*="dislike" i],
  button[aria-label*="feedback" i],
  [role="button"][aria-label*="more" i],
  [role="button"][aria-label*="options" i],
  [class*="more-options"], [class*="thumbs-up"], [class*="thumbs-down"],
  svg[aria-label*="more" i], svg[aria-label*="thumbs" i] {
    display: none !important;
  }
  button, [role="button"], svg, .icon {
    max-width: 1.2em !important;
    max-height: 1.2em !important;
    width: 1.2em !important;
    height: 1.2em !important;
    vertical-align: middle;
  }
  div, section, article, main, aside, header, footer, nav { display: block; }
  aside, nav, [role="navigation"], [class*="sidebar"], [class*="sidenav"],
  [class*="chat"], [class*="title"], [class*="conversation"],
  .sidebar a, nav a, aside a, [role="navigation"] a {
    min-width: 0;
    max-width: 100%;
    white-space: normal;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  pre,code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
  pre{max-width:100%;overflow-x:auto;white-space:pre-wrap;overflow-wrap:anywhere;padding:12px}
  :not(pre)>code{white-space:pre-wrap;overflow-wrap:anywhere}
  body.gemini-code-theme-original pre,
  body.gemini-code-theme-original code {
    background:#f4f6f8;
    color:#1f2328;
  }
  body.gemini-code-theme-dark pre,
  body.gemini-code-theme-dark code {
    background:#1e1e1e;
    color:#d4d4d4;
  }
  body.gemini-code-theme-light pre,
  body.gemini-code-theme-light code {
    background:#f6f8fa;
    color:#1f2328;
  }
  /* GitHub code exports: retain captured layout, but apply the chosen palette. */
  body.gemini-code-theme-dark .github-code-export,
  body.gemini-code-theme-dark .github-code-export-inner {
    background:#1e1e1e !important;
    color:#d4d4d4 !important;
  }
  body.gemini-code-theme-dark .github-code-export * {
    color:inherit !important;
    background-color:transparent !important;
  }
  body.gemini-code-theme-light .github-code-export,
  body.gemini-code-theme-light .github-code-export-inner {
    background:#f6f8fa !important;
    color:#1f2328 !important;
  }
  body.gemini-code-theme-light .github-code-export * {
    color:inherit !important;
    background-color:transparent !important;
  }
  .github-code-export { max-width:100%; overflow-x:auto; }
  .github-code-export pre { white-space:pre; overflow-x:auto; }
  table{display:block;max-width:100%;overflow-x:auto;border-collapse:collapse}
  blockquote{margin:0 0 1em 1em;padding-left:1em;border-left:3px solid #ddd;color:#444}
  *, *::before, *::after {
    border-radius: 0 !important;
  }
</style>
</head>
<body class="${themeClass}">
${bodyHtml}
</body>
</html>`;
  }

  function doDumpGithubCodeMd() {
    const code = extractGithubCodeText();
    if (!code || !code.trim()) {
      toast("no GitHub code block found", "select or place cursor inside a GitHub code block first");
      return;
    }
    const sel = window.getSelection();
    const r = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    const block = findGithubCodeBlock(r?.startContainer || lastRanges[0]?.startContainer);
    const lang = detectCodeLang(block);
    const fence = code.includes("```") ? "````" : "```";
    const md = `${fence}${lang}\n${code.replace(/\n+$/, "")}\n${fence}\n`;
    downloadBlob(md, "text/markdown;charset=utf-8", ".md");
  }

function extractGithubCodeHtml(codeTheme = "original") {
    const sel = window.getSelection();
    const r = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    const lastR = lastRanges.length > 0 ? lastRanges[0] : null;
    const anchor = (r && r.startContainer) || (lastR && lastR.startContainer) || null;
    const block = findGithubCodeBlock(anchor);

    if (!block) {
      const code = extractGithubCodeText();
      if (!code || !code.trim()) return "";
      return `<pre class="github-code-export"><code>${escapeHtml(code)}</code></pre>`;
    }

    const clone = block.cloneNode(true);

    // Remove GitHub's interactive chrome, but retain the code-line structure.
    clone.querySelectorAll(
      '.blob-num, [data-testid="line-number"], [class*="line-number"], button, [role="button"], svg'
    ).forEach((n) => n.remove());

    // GitHub's stylesheet is not included in the downloaded document.
    // Inline the computed layout and typography needed to reproduce the code.
    // For dark/light themes, leave colors to the standalone export CSS.
    const layoutProps = [
      "display", "box-sizing", "width", "min-width", "max-width",
      "height", "min-height", "max-height",
      "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
      "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
      "border", "border-width", "border-style", "border-collapse",
      "font-family", "font-size", "font-weight", "font-style", "line-height",
      "letter-spacing", "text-align", "vertical-align", "white-space",
      "word-break", "overflow-wrap", "overflow", "overflow-x", "overflow-y",
      "tab-size", "flex", "flex-direction", "flex-wrap", "flex-basis",
      "flex-grow", "flex-shrink", "align-items", "align-self",
      "justify-content", "gap", "column-gap", "row-gap",
      "grid-template-columns", "grid-column", "grid-row"
    ];

    const liveNodes = [block, ...block.querySelectorAll("*")];
    const cloneNodes = [clone, ...clone.querySelectorAll("*")];
    const count = Math.min(liveNodes.length, cloneNodes.length);

    for (let i = 0; i < count; i++) {
      const cs = window.getComputedStyle(liveNodes[i]);
      const styleParts = [];
      for (const prop of layoutProps) {
        const value = cs.getPropertyValue(prop);
        if (value) styleParts.push(`${prop}:${value}`);
      }

      if (codeTheme === "original") {
        if (cs.color) styleParts.push(`color:${cs.color}`);
        const bg = cs.backgroundColor;
        if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") {
          styleParts.push(`background-color:${bg}`);
        }
      }

      if (styleParts.length) {
        const prev = cloneNodes[i].getAttribute("style") || "";
        cloneNodes[i].setAttribute("style", prev ? `${styleParts.join(";")};${prev}` : styleParts.join(";"));
      }
    }

    clone.classList.add("github-code-export");
    clone.querySelectorAll("pre, code").forEach((el) => el.classList.add("github-code-export-inner"));
    clone.querySelectorAll("a[href]").forEach((a) => {
      const abs = absUrl(a.getAttribute("href"));
      if (abs) a.setAttribute("href", abs);
    });

    const holder = document.createElement("div");
    holder.appendChild(clone);
    return holder.innerHTML;
  }

  function doDumpGithubCodeHtml(codeTheme = "original") {
    const bodyHtml = extractGithubCodeHtml(codeTheme);
    if (!bodyHtml || !bodyHtml.trim()) {
      toast("no GitHub code block found", "select or place cursor inside a GitHub code block first");
      return;
    }
    const html = buildExportHtmlDocument(bodyHtml, codeTheme);
    downloadBlob(html, "text/html;charset=utf-8", ".html");
  }

  async function doCopyLiveSelTextForGithubCode() {
    const text = getLiveSelectionText();
    if (!text || !text.trim()) {
      toast("no live selection text", "select code in the GitHub code view first");
      return;
    }
    const ok = await copyText(text);
    toast(
      ok ? "copied LiveSelText for github code" : "copy failed",
      text.replace(/\s+/g, " ").trim().slice(0, 80)
    );
  }

  async function doCopyLiveSelectionFragment() {
    const frag = selectionFragmentFromLiveSelection();
    if (!frag) {
      toast("no live selection fragment", "select content first");
      return;
    }
    const holder = document.createElement("div");
    holder.appendChild(frag);
    const html = holder.innerHTML;
    const plainText = getLiveSelectionText() || holder.textContent || "";

    if (navigator.clipboard && typeof ClipboardItem !== "undefined" && html) {
      try {
        const item = new ClipboardItem({
          "text/plain": new Blob([plainText], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        });
        await navigator.clipboard.write([item]);
        toast("copied live selection fragment", plainText.replace(/\s+/g, " ").trim().slice(0, 80));
        return;
      } catch {}
    }

    const ok = await copyText(plainText);
    toast(ok ? "copied live selection fragment" : "copy failed", plainText.replace(/\s+/g, " ").trim().slice(0, 80));
  }

  async function doCopyLinks() {
    const urls = linksInSelection();
    if (!urls.length) {
      toast("no links in selection", "highlight text that contains <a> links, then try again");
      return;
    }
    const ok = await copyText(urls.join("\n"));
    toast(
      ok ? `copied ${urls.length} link${urls.length === 1 ? "" : "s"}` : "copy failed",
      urls.slice(0, 6).join("  ·  ") + (urls.length > 6 ? " …" : "")
    );
  }

  function doDownloadHtml(codeTheme = "original") {
    const frag = selectionFragment(true, true);
    if (!frag) {
      toast("nothing selected", "highlight some content first");
      return;
    }
    const body = fragmentToHtml(frag);
    const html = buildExportHtmlDocument(body, codeTheme);
    downloadBlob(html, "text/html;charset=utf-8", ".html");
  }

  function doDownloadMd() {
    const frag = selectionFragment(false, true);
    if (!frag) {
      toast("nothing selected", "highlight some content first");
      return;
    }
    const md = fragmentToMarkdown(frag);
    downloadBlob(md, "text/markdown;charset=utf-8", ".md");
  }

  async function doCopyMd() {
    const frag = selectionFragment(false, true);
    if (!frag) {
      toast("nothing selected", "highlight some content first");
      return;
    }
    const md = fragmentToMarkdown(frag);
    const ok = await copyText(md);
    toast(ok ? "copied Markdown" : "copy failed", md.slice(0, 80).replace(/\n/g, " "));
  }

  async function doCopyPlainText() {
    const eff = getEffectiveSelection();
    const text = eff.toString();
    if (!text || !text.trim()) {
      toast("nothing selected", "highlight some content first");
      return;
    }
    const ok = await copyText(text);
    toast(ok ? "copied plain text" : "copy failed", text.slice(0, 80).replace(/\n/g, " "));
  }

  function hideMenu() {
    document.getElementById(MENU_ID)?.remove();
  }

  function showMenu(x, y) {
    hideMenu();
    const urls = linksInSelection();
    const hasSel = hasRealSelection();
    const hasLiveSel = Boolean(getLiveSelectionText().trim() || (window.getSelection()?.rangeCount > 0));
    const canDumpGithubCode = hasLiveSel || hasSel;

    const menu = document.createElement("div");
    menu.id = MENU_ID;
    menu.style.cssText = [
      "position:fixed",
      `left:${Math.min(x, Math.max(8, window.innerWidth - 290))}px`,
      `top:${Math.min(y, Math.max(8, window.innerHeight - 420))}px`,
      "z-index:2147483647", "min-width:260px", "background:#fff", "color:#111",
      "border:1px solid #d0d0d0", "border-radius:8px", "box-shadow:0 8px 24px rgba(0,0,0,.18)",
      "font:13px/1.4 Segoe UI,system-ui,sans-serif", "overflow:hidden"
    ].join(";");

    const items = [
      { label: "LiveSelText for github code", enabled: hasLiveSel, action: doCopyLiveSelTextForGithubCode },
      { label: "Dump GitHub code block to .md", enabled: canDumpGithubCode, action: doDumpGithubCodeMd },
      { label: "Dump GitHub code to HTML", enabled: canDumpGithubCode, action: () => doDumpGithubCodeHtml("original") },
      { label: "Dump GitHub code HTML — original colors", enabled: canDumpGithubCode, action: () => doDumpGithubCodeHtml("original") },
      { label: "Dump GitHub code HTML — dark code blocks", enabled: canDumpGithubCode, action: () => doDumpGithubCodeHtml("dark") },
      { label: "Dump GitHub code HTML — light code blocks", enabled: canDumpGithubCode, action: () => doDumpGithubCodeHtml("light") },
      { label: "Copy live selection fragment (HTML + text)", enabled: hasLiveSel, action: doCopyLiveSelectionFragment },
      { label: "Copy plain text", enabled: hasSel, action: doCopyPlainText },
      {
        label: urls.length ? `Copy ${urls.length} link${urls.length === 1 ? "" : "s"} in selection` : "Copy links in selection (none found)",
        enabled: urls.length > 0,
        action: doCopyLinks,
      },
      { label: "Download selection as HTML", enabled: hasSel, action: () => doDownloadHtml("original") },
      { label: "Download HTML — original code colors", enabled: hasSel, action: () => doDownloadHtml("original") },
      { label: "Download HTML — dark code blocks", enabled: hasSel, action: () => doDownloadHtml("dark") },
      { label: "Download HTML — light code blocks", enabled: hasSel, action: () => doDownloadHtml("light") },
      { label: "Download selection as Markdown", enabled: hasSel, action: doDownloadMd },
      { label: "Copy Markdown to clipboard", enabled: hasSel, action: doCopyMd },
    ];

    for (const it of items) {
      const item = document.createElement("div");
      item.textContent = it.label;
      item.style.cssText =
        "padding:9px 12px;cursor:" +
        (it.enabled ? "pointer" : "default") +
        ";" +
        (it.enabled ? "" : "opacity:.45;");
      if (it.enabled) {
        item.onmouseenter = () => { item.style.background = "#f0f4ff"; };
        item.onmouseleave = () => { item.style.background = "transparent"; };
        item.onmousedown = (e) => { e.preventDefault(); e.stopPropagation(); };
        item.onclick = async (e) => {
          e.preventDefault();
          e.stopPropagation();
          hideMenu();
          await it.action();
        };
      }
      menu.appendChild(item);
    }

    document.documentElement.appendChild(menu);
  }

  document.addEventListener("contextmenu", (e) => {
    if (!e.ctrlKey) return;

    captureSelection();

    if (!hasRealSelection() && !getLiveSelectionText().trim()) {
      hideMenu();
      return;
    }

    e.preventDefault();
    e.stopPropagation();
    showMenu(e.clientX + 4, e.clientY + 4);
  }, true);

  document.addEventListener("click", hideMenu, true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideMenu();
  });
  window.addEventListener("scroll", hideMenu, true);

  console.log("%c[CopyLinks] v1.23 loaded", "color:#0a0");
})();