// ==UserScript==
// @name         AI Chat Timestamp + DOSKEY History (Decoupled Layer + Persistent TS + Inline)
// @namespace    https://grok.local/userscripts
// @version      1.6.1
// @description  Decoupled left-side timestamp overlays + Persistent Timestamp Storage + Inline message prefix + DOSKEY prompt history for Gemini, ChatGPT, and Grok.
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

  const ENABLE_TS_DEFAULT = true;
  const ENABLE_DOSKEY_DEFAULT = false;
  const ENABLE_VIEWPORT_LAYER_DEFAULT = false;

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
  let ENABLE_VIEWPORT_LAYER = !!gmGet('enableViewportLayer', ENABLE_VIEWPORT_LAYER_DEFAULT);

  // Persistent Timestamp Store Engine
  const TS_STORAGE_KEY = 'ai_chat_persistent_timestamps';
  function getStoredTimestamps() {
    try {
      return JSON.parse(gmGet(TS_STORAGE_KEY, '{}')) || {};
    } catch (_) {
      return {};
    }
  }
  function saveStoredTimestamps(store) {
    gmSet(TS_STORAGE_KEY, JSON.stringify(store));
  }

  function getMessageTimestamp(cid, text) {
    if (!text) return Date.now();
    const key = `${cid}:${text.slice(0, 100)}`;
    const store = getStoredTimestamps();

    if (store[key]) {
      return store[key];
    } else {
      const now = Date.now();
      store[key] = now;
      saveStoredTimestamps(store);
      return now;
    }
  }

  const host = location.hostname;
  const platform =
    host.includes('gemini') ? 'gemini' :
    host.includes('grok') || host === 'x.com' ? 'grok' :
    (host.includes('chatgpt') || host.includes('openai')) ? 'chatgpt' :
    null;

  // CSS for Independent Layer
  const style = document.createElement('style');
  style.textContent = `
    #ai-ts-viewport-layer {
      position: fixed !important;
      top: 0 !important;
      left: 0 !important;
      width: 100vw !important;
      height: 100vh !important;
      pointer-events: none !important;
      z-index: 2147483640 !important;
      overflow: hidden !important;
    }
    .ai-ts-fly-badge {
      position: absolute !important;
      font: 11px/1.2 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace !important;
      color: #e8e8e8 !important;
      background: rgba(0, 0, 0, 0.55) !important;
      backdrop-filter: blur(4px) !important;
      padding: 2px 6px !important;
      border-radius: 4px !important;
      white-space: nowrap !important;
      pointer-events: none !important;
      transition: transform 0.04s ease-out, opacity 0.15s ease !important;
      will-change: transform, opacity !important;
      box-shadow: 0 2px 4px rgba(0,0,0,0.2) !important;
    }
  `;
  style.id = 'ai-ts-viewport-style';

  function ensureViewportStyle() {
    if (!document.getElementById(style.id)) {
      (document.head || document.documentElement).appendChild(style);
    }
  }

  function getViewportLayer() {
    ensureViewportStyle();
    let layer = document.getElementById('ai-ts-viewport-layer');
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'ai-ts-viewport-layer';
      (document.body || document.documentElement).appendChild(layer);
    }
    return layer;
  }

  function pad(n) { return String(n).padStart(2, '0'); }

  function formatStamp(d) {
    let dateObj = d instanceof Date ? d : new Date(Number(d) || d);
    if (isNaN(dateObj.getTime())) dateObj = new Date();
    return `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())} ${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}:${pad(dateObj.getSeconds())}`;
  }

  // New compact inline formatter (YYYYMMDD HH:MM:SS)
  function formatInlineStamp(d) {
    const dateObj = d instanceof Date ? d : new Date(Number(d) || d);
    if (isNaN(dateObj.getTime())) return formatInlineStamp(new Date());
    return (
      `${dateObj.getFullYear()}` +
      `${pad(dateObj.getMonth() + 1)}` +
      `${pad(dateObj.getDate())} ` +
      `${pad(dateObj.getHours())}:` +
      `${pad(dateObj.getMinutes())}:` +
      `${pad(dateObj.getSeconds())}`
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
    if (platform === "chatgpt") {
      found.push(...queryAllDeep('[data-message-author-role="user"]'));
      found.push(...queryAllDeep(".user-message-bubble-color"));
      found.push(...queryAllDeep("[data-user-message-bubble]"));
    } else if (platform === "gemini") {
      found.push(...queryAllDeep("user-query"));
      found.push(...queryAllDeep(".query-text"));
      found.push(...queryAllDeep(".user-query-container"));
    } else {
      found.push(...queryAllDeep('[data-message-author-role="user"]'));
      found.push(...queryAllDeep("[data-testid='user-message']"));
      found.push(...queryAllDeep("mat-card.from-user-message-card-content"));
    }
    const seen = new Set();
    return found.filter((el) => {
      if (!el || seen.has(el) || !(el instanceof HTMLElement)) return false;
      seen.add(el);
      return true;
    });
  }

  // Updated messageText: clone + strip our own prefix so storage key stays pure
  function messageText(el) {
    if (!el) return '';
    const clone = el.cloneNode(true);
    clone.querySelectorAll('[data-ai-ts-prefix]')
      .forEach(node => node.remove());
    return (clone.innerText || clone.textContent || '')
      .replace(/\u00a0/g, ' ')
      .trim();
  }

  // Idempotent in-place prefix inserter
  function addInlineTimestamp(el, ts) {
    if (!el || !ENABLE_TS) return;
    if (el.querySelector(':scope > [data-ai-ts-prefix]')) return;

    const prefix = document.createElement('span');
    prefix.dataset.aiTsPrefix = '1';
    prefix.textContent = formatInlineStamp(ts) + '  ';
    prefix.style.cssText = `
      color: #888;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.85em;
      user-select: text;
      margin-right: 0.25em;
    `;
    el.insertBefore(prefix, el.firstChild);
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

  const activeBadges = new Map();

  function updateFlyingBadges() {
    if (!ENABLE_TS) {
      const layer = document.getElementById('ai-ts-viewport-layer');
      if (layer) layer.remove();
      activeBadges.clear();
      // Still clean any leftover inline prefixes if timestamps are fully disabled
      queryUserMessages().forEach(el => {
        el.querySelectorAll('[data-ai-ts-prefix]').forEach(n => n.remove());
      });
      return;
    }

    const layer = ENABLE_VIEWPORT_LAYER ? getViewportLayer() : null;
    const elements = queryUserMessages();
    const currentElements = new Set(elements);
    const cid = getConversationId();

    for (const [el, data] of activeBadges.entries()) {
      if (!currentElements.has(el) || !el.isConnected) {
        data.badge?.remove();
        activeBadges.delete(el);
      }
    }

    elements.forEach((el) => {
      const rect = el.getBoundingClientRect();

      if (
        rect.width === 0 ||
        rect.height === 0 ||
        rect.bottom < 0 ||
        rect.top > window.innerHeight
      ) {
        if (activeBadges.has(el)) {
          const badge = activeBadges.get(el).badge;
          if (badge) badge.style.opacity = '0';
        }
        // Still ensure inline prefix exists even if off-screen
        if (activeBadges.has(el)) {
          addInlineTimestamp(el, activeBadges.get(el).time);
        }
        return;
      }

      let data = activeBadges.get(el);

      if (!data) {
        const text = messageText(el);
        const ts = getMessageTimestamp(cid, text);

        if (typeof myalert === 'function') {
          myalert(-1, '\n[ASK]', formatStamp(ts), text.slice(0, 50));
        }

        data = { badge: null, text, time: ts };
        activeBadges.set(el, data);
      }

      // Always ensure the inline prefix is present (idempotent + rerender-proof)
      addInlineTimestamp(el, data.time);

      if (ENABLE_VIEWPORT_LAYER) {
        if (!data.badge) {
          data.badge = document.createElement('div');
          data.badge.className = 'ai-ts-fly-badge';
          data.badge.textContent = formatStamp(data.time);
          layer.appendChild(data.badge);
        }

        const x = Math.max(10, rect.left - 130);
        const y = rect.top + 2;

        data.badge.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
        data.badge.style.opacity = '1';
      } else if (data.badge) {
        data.badge.remove();
        data.badge = null;
      }
    });

    if (!ENABLE_VIEWPORT_LAYER) {
      const existingLayer = document.getElementById('ai-ts-viewport-layer');
      if (existingLayer) existingLayer.remove();
    }
  }

  function setViewportLayerEnabled(enabled) {
    ENABLE_VIEWPORT_LAYER = !!enabled;
    gmSet('enableViewportLayer', ENABLE_VIEWPORT_LAYER);

    if (!ENABLE_VIEWPORT_LAYER) {
      const layer = document.getElementById('ai-ts-viewport-layer');
      if (layer) layer.remove();
      for (const data of activeBadges.values()) {
        data.badge?.remove();
        data.badge = null;
      }
    }
    updateFlyingBadges();
  }

  // Menu commands
  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Enable timestamp viewport layer', () => setViewportLayerEnabled(true));
    GM_registerMenuCommand('Disable timestamp viewport layer', () => setViewportLayerEnabled(false));
    GM_registerMenuCommand('Toggle timestamps on/off', () => {
      ENABLE_TS = !ENABLE_TS;
      gmSet('enableTs', ENABLE_TS);
      updateFlyingBadges();
    });
  }

  // Main loop
  const observer = new MutationObserver(() => {
    updateFlyingBadges();
  });
  observer.observe(document.body || document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true
  });

  // Initial + periodic safety net
  updateFlyingBadges();
  setInterval(updateFlyingBadges, 500);

  // Optional: listen for storage changes from other tabs
  if (typeof GM_addValueChangeListener === 'function') {
    GM_addValueChangeListener('enableViewportLayer', (_k, _old, newVal) => {
      setViewportLayerEnabled(!!newVal);
    });
    GM_addValueChangeListener('enableTs', (_k, _old, newVal) => {
      ENABLE_TS = !!newVal;
      updateFlyingBadges();
    });
  }

  console.log('[AI Chat TS] v1.6.1 loaded – inline timestamps active');
})();