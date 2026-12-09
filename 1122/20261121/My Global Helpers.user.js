
// ==UserScript==
// @name         My Global Helpers
// @namespace    http://tampermonkey.net/
// @version      1.0
// @description  Make my functions available in every tab's console
// @author       You
// @match        *://*/*
// @grant        none
// @run-at       document-start
// ==/UserScript==

(function() {
    'use strict';

    // Your functions
    function myFunc1(arg='default-jcx') {
        console.log('myFunc1 called with', arg);
        // ...
    }

    function myFunc2() {
        // ...
    }
function textdown(rulesInput) {
  // Robust parser for slot lists and ranges like "1-2,3-4" or "1,3,5-8"
  function parseSlots(rawSlotStr) {
    const allowed = new Set();
    if (!rawSlotStr) return null; // If no slot specified, allow all

    const parts = rawSlotStr.split(",");
    parts.forEach(part => {
      part = part.trim();
      if (part.includes("-")) {
        const [start, end] = part.split("-").map(Number);
        if (!isNaN(start) && !isNaN(end)) {
          for (let i = Math.min(start, end); i <= Math.max(start, end); i++) {
            allowed.add(i);
          }
        }
      } else {
        const num = Number(part);
        if (!isNaN(num)) allowed.add(num);
      }
    });
    return allowed;
  }

  // Enhanced helper to split "selector:slots" even when selectors contain special characters or attributes
  function parseField(raw) {
    const s = String(raw || "").trim();

    // Find the last colon that precedes a slot expression (e.g. matching digits, commas, hyphens at the end)
    const match = s.match(/^(.*?):([\d\s,\-]+)$/);
    if (match) {
      return {
        sel: match[1].trim(),
        slots: parseSlots(match[2])
      };
    }
    return { sel: s, slots: null };
  }

  // Helper to fetch all kinds of text from a node
  function getAllKindsOfText(node) {
    if (!node) return "";
    let texts = [];

    if (node.nodeType === Node.TEXT_NODE) {
      const val = (node.nodeValue || "").trim();
      if (val) texts.push(val);
      return texts.join(" / ");
    }

    if (node.nodeType === Node.ELEMENT_NODE) {
      const inner = (node.innerText || node.textContent || "").trim();
      if (inner) texts.push(inner);

      ["alt", "title", "aria-label", "placeholder", "value"].forEach(attr => {
        const attrVal = node.getAttribute && node.getAttribute(attr);
        if (attrVal && attrVal.trim()) {
          texts.push(`[${attr}: ${attrVal.trim()}]`);
        }
      });
    }

    return texts.join(" | ");
  }

  const cleanInput = rulesInput.replace(/end/gi, "\n");
  const ruleLines = cleanInput.split("\n").map(x => x.trim()).filter(Boolean);
  const out = [];

  ruleLines.forEach(line => {
    const parts = line.split(";").map(x => x.trim()).filter(Boolean);
    if (parts.length < 3) return;

    const scopeSel = parts[0];
    const bField = parseField(parts[1]);
    const cField = parseField(parts[2]);

    const scopes = document.querySelectorAll(scopeSel);

    scopes.forEach((scopeA) => {
      let bNodes = [];
      if (bField.sel === "#text") {
        const tw = document.createTreeWalker(scopeA, NodeFilter.SHOW_TEXT);
        while (tw.nextNode()) bNodes.push(tw.currentNode);
      } else {
        bNodes = [...scopeA.querySelectorAll(bField.sel)];
        if (scopeA.matches && scopeA.matches(bField.sel)) bNodes.unshift(scopeA);
      }

      // Filter B nodes using the parsed slot set (supports mixed ranges like 1-2,3-4)
      const selectedBs = bNodes.filter((_, idx) => {
        const slot = idx + 1;
        return bField.slots === null || bField.slots.has(slot);
      });

      selectedBs.forEach((el_b) => {
        const bActualSlot = bNodes.indexOf(el_b) + 1;
        const bText = getAllKindsOfText(el_b);

        const cCandidates = [];

        // 1. DOWNSTREAM FIRST
        if (cField.sel === "#text") {
          const tw = document.createTreeWalker(el_b, NodeFilter.SHOW_TEXT);
          while (tw.nextNode()) cCandidates.push(tw.currentNode);
        } else {
          if (el_b.matches && el_b.matches(cField.sel)) cCandidates.push(el_b);
          const descendants = [...el_b.querySelectorAll(cField.sel)];
          descendants.forEach(d => {
            if (!cCandidates.includes(d)) cCandidates.push(d);
          });
        }

        // 2. UPSTREAM SECOND
        let parent = el_b.parentElement;
        while (parent && scopeA.contains(parent)) {
          if (cField.sel === "#text") {
            const tw = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT);
            while (tw.nextNode()) {
              if (!cCandidates.includes(tw.currentNode)) cCandidates.push(tw.currentNode);
            }
          } else {
            if (parent.matches && parent.matches(cField.sel) && !cCandidates.includes(parent)) {
              cCandidates.push(parent);
            }
            const matchesInParent = [...parent.querySelectorAll(cField.sel)];
            matchesInParent.forEach(m => {
              if (!cCandidates.includes(m)) cCandidates.push(m);
            });
          }
          if (parent === scopeA) break;
          parent = parent.parentElement;
        }

        // Filter C nodes using the parsed slot set (supports mixed ranges like 1-2,5-6)
        const selectedCs = cCandidates.filter((_, idx) => {
          const slot = idx + 1;
          return cField.slots === null || cField.slots.has(slot);
        });

        selectedCs.forEach((el_c) => {
          const cActualSlot = cCandidates.indexOf(el_c) + 1;
          const cText = getAllKindsOfText(el_c);

          out.push({
            rule: line,
            b_slot: bActualSlot,
            b_text: bText.slice(0, 40),
            c_slot: cActualSlot,
            c_type: el_c.nodeType === Node.TEXT_NODE ? "#text" : el_c.tagName,
            c_text: cText
          });
        });
      });
    });
  });

  console.table(out);
  return out;
}

    function scanComments(textPattern, keyWildcard, format) {
  const textRe = textPattern ? new RegExp(textPattern, "i") : null;
  const star = keyWildcard == null || keyWildcard === "*" || keyWildcard === "";
  const keyRe = star ? null : new RegExp(String(keyWildcard).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\\\*/g, ".*"), "i");
  const mode = format || "tree";
  function keysOf(obj, depth, bag, seen) {
    if (!obj || depth > 4 || typeof obj !== "object" || seen.has(obj)) return;
    seen.add(obj);
    let names;
    try { names = Object.getOwnPropertyNames(obj); } catch { return; }
    for (const k of names) {
      if (k === "parentElement" || k === "parentNode" || k === "ownerDocument") continue;
      if (!keyRe || keyRe.test(k)) bag.push("  ".repeat(depth) + k);
      if (depth < 3 && obj[k] && typeof obj[k] === "object") {
        try { keysOf(obj[k], depth + 1, bag, seen); } catch {}
      }
    }
  }
  const threads = [...document.querySelectorAll("ytd-comment-thread-renderer")]
    .filter(t => !t.parentElement?.closest("ytd-comment-thread-renderer"));
  const hits = [];
  for (const thread of threads) {
    const nodes = [...thread.querySelectorAll("ytd-comment-view-model, ytd-comment-renderer")];
    const matched = nodes.filter(el => !textRe || textRe.test(el.innerText || ""));
    if (!matched.length) continue;
    const bag = [], seen = new Set();
    keysOf(thread.data || thread.__data || thread, 0, bag, seen);
    for (const el of matched) keysOf(el.data || el.__data || el, 0, bag, seen);
    hits.push({
      comments: matched.map(el => ({
        who: ((el.querySelector('a[href*="/@"]')?.getAttribute("href") || "").match(/\/@([^/?#]+)/) || [])[1] || "?",
        text: (el.querySelector("#content-text")?.innerText || "").trim().replace(/\s+/g, " ").slice(0, 60)
      })),
      keys: [...new Set(bag)]
    });
  }
  if (mode === "query") { console.log(hits); return hits; }
  const out = hits.map((h, i) =>
    "thread " + i + "\n" +
    h.comments.map((c, n) => (n ? "  └─ @" : "● @") + c.who + "  " + c.text).join("\n") +
    "\n  keys (" + h.keys.length + "):\n" +
    h.keys.map(k => "    " + k).join("\n")
  ).join("\n\n");
  console.log(out || "(no match)");
  return out || "(no match)";
}

    // scanComments(textPattern, keyWildcard, format)
// Locates any element whose own text matches textPattern.
// Several hits are numbered on separate lines.
// keyWildcard: "*parent*" contains, "*" or "" all keys.
// format: "tree" (default) or "query".
function scanComments2(textPattern, keyWildcard, format) {
  const textRe = textPattern ? new RegExp(textPattern, "i") : null;
  const star = keyWildcard == null || keyWildcard === "*" || keyWildcard === "";
  const keyRe = star ? null : new RegExp(
    String(keyWildcard).replace(/[.+?^${}()|[\]\\*]/g, "\\$&").replace(/\\\*/g, ".*"),
    "i"
  );
  const mode = format || "tree";

  function keysOf(obj, depth, bag, seen) {
    if (!obj || depth > 3 || typeof obj !== "object" || seen.has(obj)) return;
    seen.add(obj);
    let names;
    try { names = Object.getOwnPropertyNames(obj); } catch { return; }
    for (const k of names) {
      if (k === "parentElement" || k === "parentNode" || k === "ownerDocument") continue;
      if (!keyRe || keyRe.test(k)) bag.push("  ".repeat(depth) + k);
      if (depth < 2 && obj[k] && typeof obj[k] === "object") {
        try { keysOf(obj[k], depth + 1, bag, seen); } catch {}
      }
    }
  }

  const all = [...document.querySelectorAll("body *")];
  const raw = all.filter(el => {
    if (el.closest("#vul-debug-overlay")) return false;
    const own = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.nodeValue).join(" ");
    const blob = (own || el.innerText || "").replace(/\s+/g, " ").trim();
    if (!blob) return false;
    return textRe ? textRe.test(blob) : false;
  });
  const hits = raw.filter(el => !raw.some(other => other !== el && el.contains(other)));

  const rows = hits.map((el, i) => {
    const thread = el.closest("ytd-comment-thread-renderer");
    const host = thread || el.closest("ytd-comment-view-model, ytd-comment-renderer") || el;
    const bag = [], seen = new Set();
    keysOf(host.data || host.__data || host, 0, bag, seen);
    const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
    return {
      n: i + 1,
      tag: el.tagName.toLowerCase(),
      father: thread ? "ytd-comment-thread-renderer" : host.tagName.toLowerCase(),
      text,
      keys: [...new Set(bag)]
    };
  });

  if (mode === "query") { console.log(rows); return rows; }
  const out = rows.map(r =>
    r.n + ". <" + r.tag + ">  father=" + r.father + "\n" +
    "   " + r.text + "\n" +
    "   keys (" + r.keys.length + "):\n" +
    r.keys.map(k => "     " + k).join("\n")
  ).join("\n\n");
  console.log(out || "(no match)");
  return out || "(no match)";
}
    function findStrings1(str) {
        try {
            //textContent is more complete than innerText
            return (document.body?.textContent || "").toLowerCase().includes(str.toLowerCase()) ||
                window.location.href.toLowerCase().includes(str.toLowerCase());
        } catch {
            return window.location.href.toLowerCase().includes(str.toLowerCase());
        }
    }

function findStrings2(searchString, caseSensitive = false, quiet   = true) {
    if (!searchString) {
        console.warn('No search string provided.');
        return null;
    }
    const results = [];

    function getDomPath(node) {
        const path = [];
        let currentNode = node;
        while (currentNode && currentNode !== document) {
            let selector = currentNode.nodeName.toLowerCase();
            if (currentNode.parentNode) {
                const siblings = Array.from(currentNode.parentNode.childNodes)
                    .filter(n => n.nodeName === currentNode.nodeName && n.nodeType === currentNode.nodeType);
                if (siblings.length > 1) {
                    const index = siblings.indexOf(currentNode) + 1;
                    selector += `:nth-child(${index})`;
                }
            }
            if (currentNode.id) {
                selector += `#${currentNode.id}`;
            } else if (currentNode.className && typeof currentNode.className === 'string') {
                const classes = currentNode.className.trim().split(/\s+/).join('.');
                if (classes) selector += `.${classes}`;
            }
            path.unshift(selector);
            currentNode = currentNode.parentNode;
        }
        return path.join(' > ');
    }

    const checkIncludes = caseSensitive
        ? (text) => text.includes(searchString)
        : (text) => text.toLowerCase().includes(searchString.toLowerCase());

    function traverseDOM(node) {
        if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.ELEMENT_NODE) {
            const text = node.textContent;
            if (text && checkIncludes(text)) {
                const trimmed = text.trim();
                if (trimmed) {
                    const match = {
                        type: 'text',
                        content: trimmed,
                        fullContent: text,
                        domPath: getDomPath(node)
                    };
                    results.push(match);
                    if (!quiet) console.log(match);
                }
            }
        }
        if (node.attributes) {
            Array.from(node.attributes).forEach(attr => {
                if (attr.value && checkIncludes(attr.value)) {
                    const match = {
                        type: 'attribute',
                        attribute: attr.name,
                        content: attr.value,
                        domPath: `${getDomPath(node)}[@${attr.name}]`
                    };
                    results.push(match);
                   if (!quiet)  console.log(match);
                }
            });
        }
        node.childNodes.forEach(child => traverseDOM(child));
    }

    traverseDOM(document.body);
    return results.length ? results : null;   // hit → array; miss → null
}



function findStrings(searchString, caseSensitive = false) {
    if (!searchString) {
        console.warn('No search string provided.');
        return;
    }

    // Helper function to get the full DOM path of a node
    function getDomPath(node) {
        const path = [];
        let currentNode = node;

        while (currentNode && currentNode !== document) {
            let selector = currentNode.nodeName.toLowerCase();

            // Add index if node has siblings of the same type
            if (currentNode.parentNode) {
                const siblings = Array.from(currentNode.parentNode.childNodes)
                    .filter(n => n.nodeName === currentNode.nodeName && n.nodeType === currentNode.nodeType);
                if (siblings.length > 1) {
                    const index = siblings.indexOf(currentNode) + 1;
                    selector += `:nth-child(${index})`;
                }
            }

            // Add ID or classes if available
            if (currentNode.id) {
                selector += `#${currentNode.id}`;
            } else if (currentNode.className && typeof currentNode.className === 'string') {
                const classes = currentNode.className.trim().split(/\s+/).join('.');
                if (classes) {
                    selector += `.${classes}`;
                }
            }

            path.unshift(selector);
            currentNode = currentNode.parentNode;
        }

        return path.join(' > ');
    }

    // Check function based on case sensitivity
    const checkIncludes = caseSensitive
        ? (text) => text.includes(searchString)
        : (text) => text.toLowerCase().includes(searchString.toLowerCase());

    // Recursive function to traverse DOM
    function traverseDOM(node) {
        if ((node.nodeType === Node.TEXT_NODE)||(node.nodeType === Node.ELEMENT_NODE)) {
            const text = node.textContent;
            if (text && checkIncludes(text)) {
                // Optional: trim and show only relevant part
                const trimmed = text.trim();
                if (trimmed) {
                    console.log({
                        type: 'text',
                        content: trimmed,
                        fullContent: text, // original with whitespace
                        domPath: getDomPath(node)
                    });
                }
            }
        } // else if (node.nodeType === Node.ELEMENT_NODE) {
            // Skip <style> and <script> to avoid noise
            //if (node.nodeName === 'STYLE' || node.nodeName === 'SCRIPT') {
          //  if (node.nodeName === 'STYLE'  ) {
             //   return;
         //   }

            // Check attributes
            if (node.attributes) {
                Array.from(node.attributes).forEach(attr => {
                    if (attr.value && checkIncludes(attr.value)) {
                        console.log({
                            type: 'attribute',
                            attribute: attr.name,
                            content: attr.value,
                            domPath: `${getDomPath(node)}[@${attr.name}]`
                        });
                    }
                });
            }

            // Recurse into children
            node.childNodes.forEach(child => traverseDOM(child));
        }
    traverseDOM(document.body);
}




//const secretToggle = secretToggleEl(panel, {    secret: "zzvv"});
function secretToggleEl(el, options = {}) {
    if (!el) return null;
    const secret = String(options.secret || "zzvv").toLowerCase();
    const onShow = options.onShow || (() => {});
    const onHide = options.onHide || (() => {});
    let keyBuffer = "";

    function isTypingTarget(target) {
        if (!target || target === document || target === window) return false;
        const tag = (target.tagName || "").toLowerCase();
        return tag === "input" || tag === "textarea" ||
               target.isContentEditable || target.getAttribute?.("contenteditable") === "true";
    }

    function isVisible() {
        return el.style.display !== "none";
    }

    function show() {
        el.style.display = "";
        onShow(el);
    }

    function hide() {
        el.style.display = "none";
        onHide(el);
    }

    function toggle() {
        if (isVisible()) hide();
        else show();
    }

    function onKey(e) {
        if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
        if (!e.key || e.key.length !== 1) return;
        keyBuffer = (keyBuffer + e.key.toLowerCase()).slice(-secret.length);
        if (keyBuffer === secret) {
            keyBuffer = "";
            toggle();
        }
    }

    document.addEventListener("keydown", onKey, true);
    return { show, hide, toggle };
}


function formatTs(date = new Date()) {
  const pad = n => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
function getMyAlertHost() {
  let host = document.getElementById("myalert-host");
  if (host && host.isConnected) return host;

  host = document.createElement("div");
  host.id = "myalert-host";
  Object.assign(host.style, {
    position: "fixed",
    left: "12px",
    bottom: "12px",
    height: "calc(100vh - 24px)",
    display: "flex",
    flexDirection: "column-reverse",
    flexWrap: "wrap",
    alignContent: "flex-start",
    gap: "8px",
    zIndex: "2147483647",
    pointerEvents: "none" // clicks pass through empty gaps to the page
  });
  (document.body || document.documentElement).appendChild(host);
  return host;
}
function formatArgsText(args) {
  return args.map(item => {
    if (typeof item === "object" && item !== null) {
      try {
        return JSON.stringify(item);
      } catch (e) {
        return String(item);
      }
    }
    return String(item);
  }).join(" ");
}
const CONSOLE_STATE_KEY = `myalert_console_state_${location.host}`;

function loadConsoleState() {
  try {
    const raw = localStorage.getItem(CONSOLE_STATE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveConsoleState(patch) {
  try {
    const prev = loadConsoleState() || {};
    localStorage.setItem(CONSOLE_STATE_KEY, JSON.stringify({ ...prev, ...patch }));
  } catch {}
}

function makeDraggable(win, handle, onDragEnd) {
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;

  handle.style.cursor = "move";
  handle.style.userSelect = "none";

  handle.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || e.target.closest("button")) return;
    dragging = true;
    const rect = win.getBoundingClientRect();
    origLeft = rect.left;
    origTop = rect.top;
    startX = e.clientX;
    startY = e.clientY;
    e.preventDefault();
  });

  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const nextLeft = Math.max(0, Math.min(window.innerWidth - 60, origLeft + (e.clientX - startX)));
    const nextTop = Math.max(0, Math.min(window.innerHeight - 32, origTop + (e.clientY - startY)));
    win.style.left = `${nextLeft}px`;
    win.style.top = `${nextTop}px`;
  });

  window.addEventListener("mouseup", () => {
    if (!dragging) return;
    dragging = false;
    const rect = win.getBoundingClientRect();
    if (onDragEnd) onDragEnd({ left: `${Math.round(rect.left)}px`, top: `${Math.round(rect.top)}px` });
  });
}


function getOrCreateConsoleBox() {
  let win = document.getElementById("myalert-console");
  if (win && win.isConnected) {
    win.style.display = "flex";
    const logArea = win.querySelector(".myalert-console-log");
    if (logArea && logArea.style.display !== "none") {
      logArea.scrollTop = logArea.scrollHeight;
    }
    return win;
  }

  const saved = loadConsoleState() || {};
  const clampedLeft = saved.left
    ? `${Math.max(0, Math.min(window.innerWidth - 80, parseFloat(saved.left)))}px`
    : "12px";
  const clampedTop = saved.top
    ? `${Math.max(0, Math.min(window.innerHeight - 40, parseFloat(saved.top)))}px`
    : "30vh";

  win = document.createElement("div");
  win.id = "myalert-console";
  win.className = "myalert-console";
  win._lines = [];
  win._maxLines = 1000;
  win._savedHeight = saved.height || "30vh";

  Object.assign(win.style, {
       userSelect: "text",
    position: "fixed",
    left: clampedLeft,
    top: clampedTop,
    width: saved.width || "calc(50vw - 16px)",
    height: saved.height || "30vh",
    minWidth: "240px",
    minHeight: "32px",
    maxWidth: "calc(100vw - 12px)",
    maxHeight: "calc(100vh - 12px)",
    resize: "both",
    overflow: "hidden",
    zIndex: "2147483647",
    background: "#111",
    color: "#fff",
    border: "1px solid #444",
    borderRadius: "6px",
    boxShadow: "0 8px 24px rgba(0,0,0,.5)",
    display: "flex",
    flexDirection: "column",
    font: "12px/1.4 Consolas, monospace",
    boxSizing: "border-box"
  });

  const bar = document.createElement("div");
  Object.assign(bar.style, {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "4px 8px",
    background: "#222",
    borderBottom: "1px solid #333",
    flex: "0 0 auto"
  });

  const title = document.createElement("span");
  title.textContent = "console";
  title.style.color = "#aaa";

  const btns = document.createElement("div");
  btns.style.display = "flex";
  btns.style.gap = "6px";

  const btnStyle = {
    background: "#333",
    color: "#fff",
    border: "1px solid #555",
    borderRadius: "4px",
    padding: "0 6px",
    cursor: "pointer"
  };

  const minBtn = document.createElement("button");
  minBtn.type = "button";
  minBtn.className = "myalert-min-btn";
  minBtn.textContent = "−";
  Object.assign(minBtn.style, btnStyle);

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.textContent = "clear";
  Object.assign(clearBtn.style, btnStyle);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.textContent = "×";
  Object.assign(closeBtn.style, btnStyle);

  const logArea = document.createElement("div");
  logArea.className = "myalert-console-log";
  Object.assign(logArea.style, {
    flex: "1 1 auto",
    padding: "6px 8px",
    overflowY: "auto",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere"
  });

  minBtn.onclick = () => {
    const isCollapsed = logArea.style.display === "none";
    if (isCollapsed) {
      logArea.style.display = "";
      win.style.height = win._savedHeight || "30vh";
      win.style.resize = "both";
      minBtn.textContent = "−";
      logArea.scrollTop = logArea.scrollHeight;
    } else {
      win._savedHeight = `${Math.round(win.getBoundingClientRect().height)}px`;
      logArea.style.display = "none";
      win.style.height = "auto";
      win.style.resize = "none";
      minBtn.textContent = "+";
    }
  };

  clearBtn.onclick = () => {
    win._lines = [];
    logArea.replaceChildren();
  };

  closeBtn.onclick = () => {
    win.style.display = "none";
  };

  btns.append(minBtn, clearBtn, closeBtn);
  bar.append(title, btns);
  win.append(bar, logArea);
  makeDraggable(win, bar, (pos) => saveConsoleState(pos));

  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      if (!win.isConnected || logArea.style.display === "none") return;
      const rect = win.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const size = {
          width: `${Math.round(rect.width)}px`,
          height: `${Math.round(rect.height)}px`
        };
        win._savedHeight = size.height;
        saveConsoleState(size);
      }
    });
    ro.observe(win);
  }

  (document.body || document.documentElement).appendChild(win);
  return win;
}

function setDupBadge(entry) {
  if (!entry.dupBadge) {
    const badge = document.createElement("span");
    badge.className = "myalert-dup-count";
    Object.assign(badge.style, {
      display: "inline-block",
      marginRight: "6px",
      padding: "0 5px",
      borderRadius: "999px",
      background: "#374151",
      color: "#f3f4f6",
      fontSize: "11px",
      lineHeight: "1.3"
    });
    entry.dupBadge = badge;
    entry.row.prepend(badge);
  }
  entry.dupBadge.textContent = `×${entry.dupCount}`;
}

function appendConsoleEntry(win, count, ts, rawText) {
  const logArea = win.querySelector(".myalert-console-log");
  if (!logArea) return;

  const normalizedText = String(rawText);
  const lastEntry = win._lines[win._lines.length - 1];

  if (lastEntry && lastEntry.text === normalizedText) {
    lastEntry.dupCount += 1;
    setDupBadge(lastEntry);

    const tsEl = lastEntry.row.querySelector(".myalert-console-ts");
    if (tsEl) tsEl.textContent = `[${ts}] `;

    logArea.scrollTop = logArea.scrollHeight;
    return;
  }

  const incomingLines = normalizedText.split(/\r?\n/);
  const rowsCreated = [];

  incomingLines.forEach((lineText, idx) => {
    const row = document.createElement("div");
    row.className = "myalert-console-line";

    if (idx === 0) {
      const counterEl = document.createElement("span");
      counterEl.textContent = `#${count} `;
      counterEl.style.color = "#facc15";

      const tsEl = document.createElement("span");
      tsEl.className = "myalert-console-ts";
      tsEl.textContent = `[${ts}] `;
      tsEl.style.color = "#4ade80";

      row.append(counterEl, tsEl);
    }

    const msgEl = document.createElement("span");
    msgEl.textContent = lineText;
    row.append(msgEl);

    logArea.appendChild(row);
    rowsCreated.push(row);
  });

  win._lines.push({
    row: rowsCreated[0],
    extraRows: rowsCreated.slice(1),
    text: normalizedText,
    dupCount: 1,
    dupBadge: null
  });

  while (win._lines.length > win._maxLines) {
    const oldest = win._lines.shift();
    oldest?.row?.remove();
    oldest?.extraRows?.forEach(r => r.remove());
  }

  logArea.scrollTop = logArea.scrollHeight;
}





const MAX_BOXES = 15; // max boxes on a single page at once

    function cleanAlertText(text) {
  return String(text)
    .replace(/\r\n/g, "\n")
    .replace(/\n[ \t\u00A0\u200B\uFEFF]*\n+/g, "\n")
    .trim();
}
    //cleanAlertText2 will concat all english words !
    function cleanAlertText2(text) {
  return String(text)
    .split(/\r\n|[\n\r\u2028\u2029]/)
    .map(line => line.replace(/[\s\u00A0\u200B\uFEFF]+/g, "").trim())
    .filter(line => line.length > 0)
    .join("\n");
}



function myalert(seconds, ...args) {


globalThis.__myalertCount = (globalThis.__myalertCount || 0) + 1;
  const count = globalThis.__myalertCount;
  const ts = formatTs();
  //const text = formatArgsText(args);
    const text = cleanAlertText(formatArgsText(args));

  if (seconds === -1) {
    const win = getOrCreateConsoleBox();
    appendConsoleEntry(win, count, ts, text);
    return;
  }




  const MAX_LINES = 10;
  //const lines = String(text).split(/\r?\n/);

    let lines = String(text)
  .split(/\r?\n/)
  .filter(line => line.trim() !== "");

    const keptText = String(text)
  .split(/\r?\n/)
  .map(line => line.trim())
  .filter(Boolean)
  .join("\n");

  if (0)   keptText = lines.length > MAX_LINES     ? lines.slice(-MAX_LINES).join("\n")    : lines.join("\n");

  const box = document.createElement("div");
  box.className = "myalert";

  const counterEl = document.createElement("span");
  counterEl.textContent = `#${count} `;
  counterEl.style.color = "#facc15"; // yellow

  const tsEl = document.createElement("span");
  tsEl.textContent = `[${ts}] `;
  tsEl.style.color = "#4ade80"; // green

  const msgEl = document.createElement("span");
  msgEl.textContent = keptText;

  box.append(counterEl, tsEl, msgEl);

  Object.assign(box.style, {
    width: "280px",
    maxWidth: "min(600px, calc(100vw - 24px))",
    overflowWrap: "anywhere",
    whiteSpace: "pre-line",
    background: "#111",
    color: "#fff",
    padding: "6px 10px",
    borderRadius: "6px",
    boxSizing: "border-box",
    pointerEvents: "auto"
  });

  const host = getMyAlertHost();

  // Evict oldest boxes so total count stays within MAX_BOXES
  const existing = host.querySelectorAll(".myalert");
  const overflow = existing.length - MAX_BOXES + 1;
  for (let i = 0; i < overflow; i++) {
    const oldest = existing[i];
    if (oldest && oldest._timerId) clearTimeout(oldest._timerId);
    oldest?.remove();
  }

  host.appendChild(box);

  if (seconds === -1) {
    const ok = document.createElement("button");
    ok.textContent = "OK";
    ok.style.marginLeft = "8px";
    ok.onclick = () => box.remove();
    box.appendChild(ok);
  } else {
    box._timerId = setTimeout(() => box.remove(), seconds * 1000);
  }
}




    // Put them on the page global scope
    const funcs = {myalert, secretToggleEl, myFunc1, myFunc2,scanComments ,scanComments2 ,findStrings ,findStrings1,findStrings2, textdown};

    for (const [name, fn] of Object.entries(funcs)) {
        if (!globalThis[name]) {
            globalThis[name] = fn;
        }
    }

    // Safer alternative: put everything under one namespace
    globalThis.myTools = funcs;

    // Even safer (almost collision-proof)
    globalThis[Symbol.for('myTools')] = funcs;
})();