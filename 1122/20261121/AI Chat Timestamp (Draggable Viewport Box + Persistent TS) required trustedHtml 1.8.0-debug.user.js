// ==UserScript==
// @name         AI Chat Timestamp (Draggable Viewport Box + Persistent TS) required trustedHtml 1.8.0-debug
// @namespace    https://grok.local/userscripts
// @version      1.8.0-debug
// @description  Non-invasive draggable viewport box showing timestamps of currently visible user bubbles + persistent storage for Gemini, ChatGPT, and Grok.
// @author       Grok
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @match        https://gemini.google.com/*
// @match        https://grok.com/*
// @match        https://x.com/i/grok*
// @match        https://x.com/grok*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_addValueChangeListener
// ==/UserScript==

(function () {
  'use strict';

  const DEBUG_NEW_BUBBLE = true;
  const seenLoggedBubbleKeys = new Set();
  let lastScanSummary = '';

  function logNewBubble(info) {
    if (!DEBUG_NEW_BUBBLE) return;
    console.log(
      `[AI-TS NEW BUBBLE] cid=${info.cid} | ts=${info.stamp} | stored=${info.wasStored} | rect=(${info.rect.left},${info.rect.top},${info.rect.width}x${info.rect.height}) | tag=${info.tag}.${info.cls}`,
      '\n  text:', info.fullText
    );
  }

  const ENABLE_TS_DEFAULT = true;
  const ENABLE_BOX_DEFAULT = true;

  function gmGet(k, d) {
    try { if (typeof GM_getValue === 'function') return GM_getValue(k, d); } catch (_) {}
    try {
      const raw = localStorage.getItem('ai-chat-flags');
      if (raw) { const o = JSON.parse(raw); if (k in o) return o[k]; }
    } catch (_) {}
    return d;
  }

  function gmSet(k, v) {
    try { if (typeof GM_setValue === 'function') GM_setValue(k, v); } catch (_) {}
    try {
      const o = JSON.parse(localStorage.getItem('ai-chat-flags') || '{}');
      o[k] = v;
      localStorage.setItem('ai-chat-flags', JSON.stringify(o));
    } catch (_) {}
  }

  let ENABLE_TS = !!gmGet('enableTs', ENABLE_TS_DEFAULT);
  let ENABLE_BOX = !!gmGet('enableDraggableBox', ENABLE_BOX_DEFAULT);
  
  ENABLE_TS = true;
  ENABLE_BOX = true;

  // Persistent Timestamp Store Engine (in-memory cached)
  const TS_STORAGE_KEY = 'ai_chat_persistent_timestamps';
  let tsStoreCache = null;
  function getStoredTimestamps() {
    if (tsStoreCache) return tsStoreCache;
    try {
      tsStoreCache = JSON.parse(gmGet(TS_STORAGE_KEY, '{}')) || {};
    } catch (_) {
      tsStoreCache = {};
    }
    return tsStoreCache;
  }

  function saveStoredTimestamps(store) {
    tsStoreCache = store;
    gmSet(TS_STORAGE_KEY, JSON.stringify(store));
  }

  function getMessageTimestamp(cid, text) {
    if (!text) return { ts: Date.now(), wasStored: false, key: '' };
    const key = `${cid}:${text.slice(0, 100)}`;
    const store = getStoredTimestamps();
    if (store[key]) return { ts: store[key], wasStored: true, key };

    const now = Date.now();
    store[key] = now;
    saveStoredTimestamps(store);
    return { ts: now, wasStored: false, key };
  }

  const host = location.hostname;
  const platform =
    host.includes('gemini') ? 'gemini' :
    host.includes('grok') || host === 'x.com' ? 'grok' :
    (host.includes('chatgpt') || host.includes('openai')) ? 'chatgpt' :
    null;

  // CSS for Draggable Viewport Box
  const STYLE_ID = 'ai-ts-box-style';
  const BOX_ID = 'ai-ts-draggable-box';
  const POS_STORAGE_KEY = 'ai_ts_box_pos';

  function ensureBoxStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #${BOX_ID} {
        position: fixed !important;
        z-index: 2147483645 !important;
        min-width: 240px !important;
        max-width: 360px !important;
        background: rgba(20, 22, 26, 0.88) !important;
        color: #eaecef !important;
        border: 1px solid rgba(255, 255, 255, 0.16) !important;
        border-radius: 8px !important;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4) !important;
        backdrop-filter: blur(6px) !important;
        font: 11.5px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace !important;
        user-select: text !important;
        overflow: hidden !important;
      }
      #${BOX_ID}-header {
        display: flex !important;
        align-items: center !important;
        justify-content: space-between !important;
        padding: 5px 8px !important;
        background: rgba(255, 255, 255, 0.08) !important;
        border-bottom: 1px solid rgba(255, 255, 255, 0.1) !important;
        cursor: move !important;
        user-select: none !important;
        font-weight: 600 !important;
        color: #9cdcfe !important;
      }
      #${BOX_ID}-body {
        padding: 6px 8px !important;
        max-height: 220px !important;
        overflow-y: auto !important;
        white-space: pre-wrap !important;
        word-break: break-word !important;
      }
      #${BOX_ID} .ai-ts-row {
        padding: 2px 0 !important;
        border-bottom: 1px dashed rgba(255, 255, 255, 0.08) !important;
      }
      #${BOX_ID} .ai-ts-row:last-child {
        border-bottom: none !important;
      }
      #${BOX_ID} .ai-ts-stamp {
        color: #4ec9b0 !important;
        margin-right: 6px !important;
      }
      #${BOX_ID} .ai-ts-snippet {
        color: #d4d4d4 !important;
      }
      #${BOX_ID} .ai-ts-empty {
        color: #888 !important;
        font-style: italic !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function makeDraggable(box, handle) {
    let dragging = false;
    let startX = 0, startY = 0, origLeft = 0, origTop = 0;

    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      handle.setPointerCapture(e.pointerId);
      const rect = box.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      box.style.right = 'auto';
      box.style.bottom = 'auto';
      box.style.left = `${origLeft}px`;
      box.style.top = `${origTop}px`;
      e.preventDefault();
    });

    handle.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const maxLeft = Math.max(0, window.innerWidth - box.offsetWidth);
      const maxTop = Math.max(0, window.innerHeight - box.offsetHeight);
      const nextLeft = Math.min(maxLeft, Math.max(0, origLeft + (e.clientX - startX)));
      const nextTop = Math.min(maxTop, Math.max(0, origTop + (e.clientY - startY)));
      box.style.left = `${Math.round(nextLeft)}px`;
      box.style.top = `${Math.round(nextTop)}px`;
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      try { handle.releasePointerCapture(e.pointerId); } catch (_) {}
      gmSet(POS_STORAGE_KEY, JSON.stringify({
        left: parseInt(box.style.left, 10) || 16,
        top: parseInt(box.style.top, 10) || 72
      }));
    };

    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
  }
function getDraggableBox() {
  ensureBoxStyle();
  let box = document.getElementById(BOX_ID);
  if (!box) {
    box = document.createElement('div');
    box.id = BOX_ID;

    let savedPos = null;
    try { savedPos = JSON.parse(gmGet(POS_STORAGE_KEY, 'null')); } catch (_) {}
    if (savedPos && typeof savedPos.left === 'number' && typeof savedPos.top === 'number') {
      box.style.left = `${Math.min(window.innerWidth - 100, Math.max(0, savedPos.left))}px`;
      box.style.top = `${Math.min(window.innerHeight - 40, Math.max(0, savedPos.top))}px`;
    } else {
      box.style.top = '72px';
      box.style.right = '18px';
    }

    const header = document.createElement('div');
    header.id = `${BOX_ID}-header`;
    header.innerHTML = `<span id="${BOX_ID}-title">Visible Ask TS (0)</span><span style="opacity:0.65;font-size:10px;">? drag</span>`;

    const body = document.createElement('div');
    body.id = `${BOX_ID}-body`;

    box.appendChild(header);
    box.appendChild(body);
    makeDraggable(box, header);
  }

  // Always ensure box is attached and unhidden
  box.style.display = 'block';
  box.style.visibility = 'visible';
  box.style.opacity = '1';
  box.style.zIndex = '2147483647';
  const targetParent = document.body || document.documentElement;
  if (targetParent && box.parentElement !== targetParent) {
    targetParent.appendChild(box);
  }
  return box;
}
  function getDraggableBox180() {
    ensureBoxStyle();
    let box = document.getElementById(BOX_ID);
    if (box) return box;

    box = document.createElement('div');
    box.id = BOX_ID;

    let savedPos = null;
    try { savedPos = JSON.parse(gmGet(POS_STORAGE_KEY, 'null')); } catch (_) {}
    if (savedPos && typeof savedPos.left === 'number' && typeof savedPos.top === 'number') {
      box.style.left = `${Math.min(window.innerWidth - 100, Math.max(0, savedPos.left))}px`;
      box.style.top = `${Math.min(window.innerHeight - 40, Math.max(0, savedPos.top))}px`;
    } else {
      box.style.top = '72px';
      box.style.right = '18px';
    }

    const header = document.createElement('div');
    header.id = `${BOX_ID}-header`;
    header.innerHTML = `<span id="${BOX_ID}-title">Visible Ask TS (0)</span><span style="opacity:0.65;font-size:10px;">? drag</span>`;

    const body = document.createElement('div');
    body.id = `${BOX_ID}-body`;

    box.appendChild(header);
    box.appendChild(body);
    (document.body || document.documentElement).appendChild(box);
    makeDraggable(box, header);
    return box;
  }

  function pad(n) { return String(n).padStart(2, '0'); }

  function formatStamp(d) {
    let dateObj = d instanceof Date ? d : new Date(Number(d) || d);
    if (isNaN(dateObj.getTime())) dateObj = new Date();
    return `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())} ${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}:${pad(dateObj.getSeconds())}`;
  }

  function isInViewport(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      rect.bottom >= 0 &&
      rect.top <= window.innerHeight
    );
  }

  function queryAllDeep(selector, root = document) {
    const out = [];
    const seen = new Set();
    const visit = (node) => {
      if (!node || seen.has(node)) return;
      seen.add(node);
      if (node.querySelectorAll) {
        try { node.querySelectorAll(selector).forEach((el) => out.push(el)); } catch (_) {}
      }
      const kids = node.querySelectorAll ? node.querySelectorAll('*') : [];
      for (const el of kids) {
        if (el.shadowRoot) visit(el.shadowRoot);
      }
      if (node.shadowRoot) visit(node.shadowRoot);
    };
    visit(root);
    return out;
  }

  function queryUserMessages() {
    const found = [];
    if (platform === 'chatgpt') {
      found.push(...queryAllDeep('[data-message-author-role="user"]'));
      found.push(...queryAllDeep('.user-message-bubble-color'));
      found.push(...queryAllDeep('[data-user-message-bubble]'));
    } else if (platform === 'gemini') {
      found.push(...queryAllDeep('.query-text'));
      found.push(...queryAllDeep('user-query'));
    } else {
      found.push(...queryAllDeep('[data-message-author-role="user"]'));
      found.push(...queryAllDeep("[data-testid='user-message']"));
      found.push(...queryAllDeep('mat-card.from-user-message-card-content'));
    }

    const unique = [...new Set(found)].filter((el) => el instanceof HTMLElement);
    return unique.filter((el) => !unique.some((other) => other !== el && el.contains(other)));
  }

  function messageText(el) {
    if (!el) return '';
    return (el.innerText || el.textContent || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function getConversationId() {
    const path = location.pathname || '';
    let m;
    if (platform === 'chatgpt') m = path.match(/\/c\/([^/?#]+)/i);
    else if (platform === 'gemini') m = path.match(/\/(?:app|chat)\/([^/?#]+)/i);
    else if (platform === 'grok') m = path.match(/\/(?:chat|c|conversation)\/([^/?#]+)/i);
    if (m && m[1] !== 'app') return m[1];

    const q = new URLSearchParams(location.search);
    for (const key of ['chat', 'cid', 'conversation', 'c']) {
      if (q.get(key)) return q.get(key);
    }
    return path || 'default';
  }

  const seenAlerts = new WeakSet();
  let lastRenderedSignature = '';

  function updateViewportBox() {
    if (!ENABLE_TS || !ENABLE_BOX) {
      const existing = document.getElementById(BOX_ID);
      if (existing) existing.remove();
      lastRenderedSignature = '';
      return;
    }

    const allElements = queryUserMessages();
    const visibleElements = allElements.filter(isInViewport);
    const cid = getConversationId();
    const rows = [];

    const summary = `platform=${platform} cid=${cid} matched=${allElements.length} visible=${visibleElements.length} innerH=${window.innerHeight}`;
    if (DEBUG_NEW_BUBBLE && summary !== lastScanSummary) {
      lastScanSummary = summary;
      console.log('[AI-TS SCAN]', summary);
    }

    visibleElements.forEach((el, idx) => {
      const text = messageText(el);
      if (!text) return;
      const { ts, wasStored, key } = getMessageTimestamp(cid, text);

      if (DEBUG_NEW_BUBBLE && !seenLoggedBubbleKeys.has(key)) {
        seenLoggedBubbleKeys.add(key);
        const r = el.getBoundingClientRect();
        logNewBubble({
          cid,
          stamp: formatStamp(ts),
          wasStored,
          rect: {
            left: Math.round(r.left),
            top: Math.round(r.top),
            width: Math.round(r.width),
            height: Math.round(r.height)
          },
          tag: el.tagName.toLowerCase(),
          cls: (el.className || '').toString().trim().replace(/\s+/g, '.') || 'none',
          fullText: text
        });
      }

      if (!seenAlerts.has(el)) {
        seenAlerts.add(el);
        if (typeof myalert === 'function') {
          myalert(-1, '\n[ASK]', formatStamp(ts), text.slice(0, 50));
        }
      }

      rows.push({
        idx: idx + 1,
        stamp: formatStamp(ts),
        snippet: text.slice(0, 42) + (text.length > 42 ? '��' : '')
      });
    });

    const sig = `${cid}|${rows.map(r => `${r.stamp}:${r.snippet}`).join('|')}`;
    if (sig === lastRenderedSignature && document.getElementById(BOX_ID)) return;
    lastRenderedSignature = sig;

    const box = getDraggableBox();
    const titleEl = document.getElementById(`${BOX_ID}-title`);
    const bodyEl = document.getElementById(`${BOX_ID}-body`);
    if (titleEl) titleEl.textContent = `Visible Ask TS (${rows.length})`;
    if (!bodyEl) return;

    bodyEl.textContent = '';
    if (rows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ai-ts-empty';
      empty.textContent = 'No user bubbles in viewport';
      bodyEl.appendChild(empty);
      return;
    }

    for (const r of rows) {
      const row = document.createElement('div');
      row.className = 'ai-ts-row';

      const stampSpan = document.createElement('span');
      stampSpan.className = 'ai-ts-stamp';
      stampSpan.textContent = `[${r.idx}] ${r.stamp}`;

      const textSpan = document.createElement('span');
      textSpan.className = 'ai-ts-snippet';
      textSpan.textContent = r.snippet;

      row.appendChild(stampSpan);
      row.appendChild(textSpan);
      bodyEl.appendChild(row);
    }
  }

  function setBoxEnabled(enabled) {
    ENABLE_BOX = !!enabled;
    gmSet('enableDraggableBox', ENABLE_BOX);
    updateViewportBox();
  }

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Toggle draggable TS box', () => setBoxEnabled(!ENABLE_BOX));
    GM_registerMenuCommand('Reset draggable TS box position', () => {
      gmSet(POS_STORAGE_KEY, 'null');
      const box = document.getElementById(BOX_ID);
      if (box) {
        box.style.left = 'auto';
        box.style.top = '72px';
        box.style.right = '18px';
      }
    });
    GM_registerMenuCommand('Toggle timestamps on/off', () => {
      ENABLE_TS = !ENABLE_TS;
      gmSet('enableTs', ENABLE_TS);
      updateViewportBox();
    });
  }

  let mutTimer = null;
  const observer = new MutationObserver((mutations) => {
    const box = document.getElementById(BOX_ID);
    if (box && mutations.every((m) => box.contains(m.target))) return;
    clearTimeout(mutTimer);
    mutTimer = setTimeout(updateViewportBox, 100);
  });
  observer.observe(document.body || document.documentElement, {
    childList: true,
    subtree: true
  });

  window.addEventListener('scroll', updateViewportBox, { passive: true, capture: true });
  window.addEventListener('resize', updateViewportBox, { passive: true });
getDraggableBox();
  updateViewportBox();
  setInterval(updateViewportBox, 1000);

  if (typeof GM_addValueChangeListener === 'function') {
    GM_addValueChangeListener('enableDraggableBox', (_k, _old, newVal) => setBoxEnabled(!!newVal));
    GM_addValueChangeListener('enableTs', (_k, _old, newVal) => {
      ENABLE_TS = !!newVal;
      updateViewportBox();
    });
  }

  console.log('[AI Chat TS] v1.8.0-debug loaded �C verbose logging on new bubble text');
})();