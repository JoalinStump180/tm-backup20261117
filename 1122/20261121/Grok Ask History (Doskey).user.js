// ==UserScript==
// @name         Grok Ask History (Doskey)
// @namespace    grok-ask-doskey
// @version      1.0.0
// @description  Transparent, collapsible, draggable ask window with per-chat IndexedDB history, copy, and up/down recall (doskey-style) for grok.com
// @author       you
// @match        https://grok.com/*
// @match        *://*/*
// @match        https://www.grok.com/*
// @match        https://grok.x.ai/*
// @match        https://x.com/i/grok*
// @match        https://x.com/grok*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const DB_NAME = 'grok-ask-doskey';
  const DB_VERSION = 1;
  const STORE = 'asks';
  const PANEL_ID = 'gad-panel';
  const POS_KEY = 'gad-panel-pos';

  /* ---------- IndexedDB ---------- */

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const os = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
          os.createIndex('chatId', 'chatId', { unique: false });
          os.createIndex('chatTs', ['chatId', 'ts'], { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function addAsk(chatId, text) {
    const t = (text || '').trim();
    if (!t || !chatId) return null;
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const rec = { chatId, text: t, ts: Date.now() };
      const req = store.add(rec);
      req.onsuccess = () => resolve({ ...rec, id: req.result });
      req.onerror = () => reject(req.error);
    });
  }

  async function loadAsks(chatId) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const idx = tx.objectStore(STORE).index('chatId');
      const req = idx.getAll(IDBKeyRange.only(chatId));
      req.onsuccess = () => {
        const rows = (req.result || []).sort((a, b) => a.ts - b.ts || a.id - b.id);
        resolve(rows);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function clearAsks(chatId) {
    const rows = await loadAsks(chatId);
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      rows.forEach((r) => store.delete(r.id));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /* ---------- Chat identity ---------- */

  function chatIdFromUrl() {
    const u = location.href;
    const patterns = [
      /grok\.com\/c\/([A-Za-z0-9_-]+)/,
      /grok\.com\/chat\/([A-Za-z0-9_-]+)/,
      /conversation[=/]([0-9]+)/,
      /\/share\/[^/]*_([A-Za-z0-9-]+)/,
    ];
    for (const p of patterns) {
      const m = u.match(p);
      if (m) return m[1];
    }
    // New empty chat — use a stable-enough session bucket until URL gets an id
    let sid = sessionStorage.getItem('gad-anon-chat');
    if (!sid) {
      sid = 'new-' + Date.now();
      sessionStorage.setItem('gad-anon-chat', sid);
    }
    return sid;
  }

  function migrateAnonToReal(realId) {
    const anon = sessionStorage.getItem('gad-anon-chat');
    if (!anon || !realId || anon === realId) return Promise.resolve();
    return loadAsks(anon).then(async (rows) => {
      for (const r of rows) {
        await addAsk(realId, r.text);
      }
      await clearAsks(anon);
      sessionStorage.removeItem('gad-anon-chat');
    });
  }

  /* ---------- Composer helpers ---------- */

  function findComposer() {
    const sels = [
      'div[contenteditable="true"].tiptap.ProseMirror',
      'div[contenteditable="true"].ProseMirror',
      'textarea[aria-label*="message" i]',
      'textarea[placeholder*="Ask" i]',
      'form textarea',
      'textarea',
    ];
    for (const s of sels) {
      const el = document.querySelector(s);
      if (el && el.offsetParent !== null) return el;
    }
    return null;
  }

  function getComposerText(el) {
    if (!el) return '';
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return el.value;
    return (el.innerText || el.textContent || '').replace(/\u00a0/g, ' ');
  }

  function setComposerText(el, text) {
    if (!el) return;
    el.focus();
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
      const proto = el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, text);
      else el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    // ProseMirror / contenteditable
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    document.execCommand('insertText', false, text);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
  }

  function findSendButton() {
    return (
      document.querySelector('button[aria-label="Submit"]') ||
      document.querySelector('button[data-testid="chat-submit"]') ||
      document.querySelector('form button[type="submit"]')
    );
  }

  /* ---------- UI ---------- */

  const css = `
#${PANEL_ID} {
  position: fixed;
  z-index: 2147483646;
  right: 18px;
  bottom: 88px;
  width: 340px;
  max-width: calc(100vw - 24px);
  font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif;
  color: #e8e8e8;
  background: rgba(18, 18, 22, 0.55);
  border: 1px solid rgba(255,255,255,0.18);
  border-radius: 12px;
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  box-shadow: 0 8px 32px rgba(0,0,0,0.35);
  user-select: none;
}
#${PANEL_ID}.gad-collapsed { width: auto; }
#${PANEL_ID} .gad-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  cursor: move;
  border-bottom: 1px solid rgba(255,255,255,0.08);
}
#${PANEL_ID}.gad-collapsed .gad-head { border-bottom: none; }
#${PANEL_ID} .gad-title {
  flex: 1;
  font-size: 12px;
  letter-spacing: 0.04em;
  opacity: 0.85;
  font-weight: 600;
}
#${PANEL_ID} .gad-iconbtn {
  appearance: none;
  border: 0;
  background: rgba(255,255,255,0.08);
  color: inherit;
  width: 26px;
  height: 22px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 12px;
  line-height: 1;
}
#${PANEL_ID} .gad-iconbtn:hover { background: rgba(255,255,255,0.16); }
#${PANEL_ID} .gad-body { padding: 8px; }
#${PANEL_ID}.gad-collapsed .gad-body { display: none; }
#${PANEL_ID} textarea {
  width: 100%;
  min-height: 88px;
  max-height: 220px;
  resize: vertical;
  box-sizing: border-box;
  background: rgba(0,0,0,0.28);
  color: #f3f3f3;
  border: 1px solid rgba(255,255,255,0.12);
  border-radius: 8px;
  padding: 8px;
  font: 13px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  user-select: text;
}
#${PANEL_ID} .gad-bar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  margin-top: 6px;
}
#${PANEL_ID} .gad-count {
  font-size: 11px;
  opacity: 0.8;
  min-width: 52px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
#${PANEL_ID} .gad-copy {
  appearance: none;
  border: 0;
  background: rgba(120, 180, 255, 0.22);
  color: #dcecff;
  padding: 4px 10px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
}
#${PANEL_ID} .gad-copy:hover { background: rgba(120, 180, 255, 0.35); }
#${PANEL_ID} .gad-hint {
  font-size: 10px;
  opacity: 0.55;
  margin-top: 4px;
}
`;

  function injectStyle() {
    if (document.getElementById('gad-style')) return;
    const s = document.createElement('style');
    s.id = 'gad-style';
    s.textContent = css;
    document.documentElement.appendChild(s);
  }

  function restorePos(panel) {
    try {
      const raw = localStorage.getItem(POS_KEY);
      if (!raw) return;
      const { left, top } = JSON.parse(raw);
      if (typeof left === 'number' && typeof top === 'number') {
        panel.style.left = left + 'px';
        panel.style.top = top + 'px';
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
      }
    } catch (_) {}
  }

  function savePos(panel) {
    const r = panel.getBoundingClientRect();
    localStorage.setItem(POS_KEY, JSON.stringify({ left: r.left, top: r.top }));
  }

  function makeDraggable(handle, panel) {
    let ox = 0, oy = 0, dragging = false;
    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('button')) return;
      dragging = true;
      const r = panel.getBoundingClientRect();
      ox = e.clientX - r.left;
      oy = e.clientY - r.top;
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      panel.style.left = Math.max(0, e.clientX - ox) + 'px';
      panel.style.top = Math.max(0, e.clientY - oy) + 'px';
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      savePos(panel);
    });
  }

  /* ---------- App state ---------- */

  const state = {
    chatId: chatIdFromUrl(),
    history: [],
    index: 0, // 0 = empty/new draft; 1..n = history items (1 = oldest)
    draft: '',
  };

  function currentText() {
    if (state.index === 0) return state.draft;
    const item = state.history[state.index - 1];
    return item ? item.text : '';
  }

  function countLabel() {
    const n = state.history.length;
    if (!n) return '0 / 0';
    if (state.index === 0) return `new / ${n}`;
    return `${state.index} / ${n}`;
  }

  async function refreshHistory() {
    state.history = await loadAsks(state.chatId);
    if (state.index > state.history.length) state.index = state.history.length;
    render();
  }

  function render() {
    const ta = document.getElementById('gad-ta');
    const count = document.getElementById('gad-count');
    if (ta && document.activeElement !== ta) ta.value = currentText();
    else if (ta && state.index !== 0) ta.value = currentText();
    if (count) count.textContent = countLabel();
  }

  function go(delta) {
    const n = state.history.length;
    if (!n) return;
    if (state.index === 0) state.draft = document.getElementById('gad-ta')?.value || '';
    let i = state.index + delta;
    if (i < 0) i = n;
    if (i > n) i = 0;
    state.index = i;
    const ta = document.getElementById('gad-ta');
    if (ta) ta.value = currentText();
    render();
  }

  async function copyCurrent() {
    const text = document.getElementById('gad-ta')?.value || currentText();
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.getElementById('gad-ta');
      if (ta) {
        ta.select();
        document.execCommand('copy');
      }
    }
    const btn = document.getElementById('gad-copy');
    if (btn) {
      const old = btn.textContent;
      btn.textContent = 'copied';
      setTimeout(() => { btn.textContent = old; }, 800);
    }
    const composer = findComposer();
    if (composer && text) setComposerText(composer, text);
  }

  function buildPanel() {
    if (document.getElementById(PANEL_ID)) return document.getElementById(PANEL_ID);
    injectStyle();
    const panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.innerHTML = `
      <div class="gad-head" id="gad-head">
        <span class="gad-title">ASK HISTORY</span>
        <button class="gad-iconbtn" id="gad-clear" title="Clear this chat's saved asks">×</button>
        <button class="gad-iconbtn" id="gad-toggle" title="Collapse">–</button>
      </div>
      <div class="gad-body">
        <textarea id="gad-ta" spellcheck="false" placeholder="Your asks for this chat will appear here. ↑ ↓ cycle. Copy pastes into the Grok box."></textarea>
        <div class="gad-bar">
          <button class="gad-iconbtn" id="gad-up" title="Older">▲</button>
          <button class="gad-iconbtn" id="gad-dn" title="Newer">▼</button>
          <span class="gad-count" id="gad-count">0 / 0</span>
          <button class="gad-copy" id="gad-copy" title="Copy + fill Grok input (doskey recall)">copy</button>
        </div>
        <div class="gad-hint">IndexedDB · per conversation · Alt+↑ / Alt+↓ also cycle</div>
      </div>
    `;
    document.body.appendChild(panel);
    restorePos(panel);
    makeDraggable(document.getElementById('gad-head'), panel);

    document.getElementById('gad-toggle').addEventListener('click', () => {
      panel.classList.toggle('gad-collapsed');
      document.getElementById('gad-toggle').textContent =
        panel.classList.contains('gad-collapsed') ? '+' : '–';
    });
    document.getElementById('gad-up').addEventListener('click', () => go(-1));
    document.getElementById('gad-dn').addEventListener('click', () => go(1));
    document.getElementById('gad-copy').addEventListener('click', copyCurrent);
    document.getElementById('gad-clear').addEventListener('click', async () => {
      if (!confirm('Clear saved asks for this chat only?')) return;
      await clearAsks(state.chatId);
      state.history = [];
      state.index = 0;
      state.draft = '';
      render();
    });
    document.getElementById('gad-ta').addEventListener('input', (e) => {
      if (state.index === 0) state.draft = e.target.value;
    });
    return panel;
  }

  /* ---------- Capture asks ---------- */

  let lastCaptured = { text: '', at: 0 };

  function maybeCapture(text) {
    const t = (text || '').trim();
    if (!t) return;
    const now = Date.now();
    if (t === lastCaptured.text && now - lastCaptured.at < 1500) return;
    lastCaptured = { text: t, at: now };
    addAsk(state.chatId, t).then(() => {
      state.draft = '';
      state.index = 0;
      refreshHistory();
    });
  }

  function hookComposer() {
    const el = findComposer();
    if (!el || el.dataset.gadHooked) return el;
    el.dataset.gadHooked = '1';

    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        const t = getComposerText(el);
        // defer so we don't fight Grok's own submit
        setTimeout(() => maybeCapture(t), 0);
      }
    });
    return el;
  }

  function hookSend() {
    const btn = findSendButton();
    if (!btn || btn.dataset.gadHooked) return;
    btn.dataset.gadHooked = '1';
    btn.addEventListener('click', () => {
      const t = getComposerText(findComposer());
      setTimeout(() => maybeCapture(t), 0);
    }, true);
  }

  function scrapeUserBubbles() {
    const sels = [
      '[data-testid="user-message"]',
      'div[id^="response-"].items-end',
    ];
    const texts = [];
    for (const s of sels) {
      document.querySelectorAll(s).forEach((n) => {
        const t = (n.innerText || '').trim();
        if (t) texts.push(t);
      });
      if (texts.length) break;
    }
    return texts;
  }

  async function hydrateFromDomIfEmpty() {
    if (state.history.length) return;
    const bubbles = scrapeUserBubbles();
    if (!bubbles.length) return;
    for (const t of bubbles) await addAsk(state.chatId, t);
    await refreshHistory();
  }

  /* ---------- URL / SPA ---------- */

  async function onLocation() {
    const id = chatIdFromUrl();
    const urlIdMatch = location.href.match(/\/c\/([A-Za-z0-9_-]+)/);
    if (urlIdMatch && state.chatId.startsWith('new-')) {
      await migrateAnonToReal(urlIdMatch[1]);
      state.chatId = urlIdMatch[1];
    } else if (id !== state.chatId) {
      state.chatId = id;
      state.index = 0;
      state.draft = '';
    }
    await refreshHistory();
    await hydrateFromDomIfEmpty();
  }

  let lastHref = location.href;
  setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      onLocation();
    }
    hookComposer();
    hookSend();
  }, 700);

  document.addEventListener('keydown', (e) => {
    if (!(e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey)) return;
    if (e.key === 'ArrowUp') { e.preventDefault(); go(-1); }
    if (e.key === 'ArrowDown') { e.preventDefault(); go(1); }
  });

  buildPanel();
  onLocation();
})();
