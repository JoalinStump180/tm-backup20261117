
// ==UserScript==
// @name         String Group Collector
// @namespace    local.string.group.collector
// @version      1.0.0
// @description  Alt+Right-click to collect nearby text into editable groups
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// ==/UserScript==

(() => {
    'use strict';

    const STORE_KEY = 'sgc_groups_v1';

    let groups = GM_getValue(STORE_KEY, {});
    let capturedText = '';

    const save = () => GM_setValue(STORE_KEY, groups);

    // --------------------------------------------------
    // Capture text nearest to mouse pointer
    // --------------------------------------------------

    function getClosestString(x, y) {
        let range = null;

        if (document.caretPositionFromPoint) {
            const pos = document.caretPositionFromPoint(x, y);

            if (pos) {
                range = document.createRange();
                range.setStart(pos.offsetNode, pos.offset);
                range.collapse(true);
            }
        } else if (document.caretRangeFromPoint) {
            range = document.caretRangeFromPoint(x, y);
        }

        if (range && range.startContainer.nodeType === 3) {
            const node = range.startContainer;
            const text = node.textContent || '';
            const offset = range.startOffset;

            // Prefer word segmentation, including CJK languages.
            if (typeof Intl.Segmenter === 'function') {
                const segmenter = new Intl.Segmenter(
                    undefined,
                    { granularity: 'word' }
                );

                for (const seg of segmenter.segment(text)) {
                    if (
                        offset >= seg.index &&
                        offset <= seg.index + seg.segment.length &&
                        seg.segment.trim()
                    ) {
                        return seg.segment.trim();
                    }
                }
            }

            // Fallback: whitespace-delimited token.
            const left = text.slice(0, offset);
            const right = text.slice(offset);

            const a = left.match(/\S+$/);
            const b = right.match(/^\S+/);

            const word = (a?.[0] || '') + (b?.[0] || '');

            if (word.trim()) return word.trim();

            return text.trim();
        }

        // Fallback: nearest element's text.
        const el = document.elementFromPoint(x, y);

        return el?.textContent?.trim().slice(0, 500) || '';
    }

    // --------------------------------------------------
    // UI helpers
    // --------------------------------------------------

    const STYLE_ID = 'sgc-style';

    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
        #sgc-menu, #sgc-explorer {
            position: fixed;
            z-index: 2147483647;
            background: #fff;
            color: #222;
            border: 1px solid #888;
            border-radius: 7px;
            box-shadow: 0 4px 18px #0005;
            font: 13px Arial, sans-serif;
        }

        #sgc-menu {
            min-width: 165px;
            padding: 4px;
        }

        #sgc-menu button {
            display: block;
            width: 100%;
            padding: 9px;
            border: 0;
            background: transparent;
            color: #222;
            text-align: left;
            cursor: pointer;
        }

        #sgc-menu button:hover {
            background: #e8efff;
        }

        #sgc-explorer {
            right: 20px;
            top: 60px;
            width: 440px;
            max-width: calc(100vw - 30px);
            max-height: 75vh;
            display: flex;
            flex-direction: column;
            overflow: hidden;
        }

        #sgc-explorer header {
            padding: 10px;
            background: #eee;
            display: flex;
            justify-content: space-between;
            align-items: center;
            font-weight: bold;
        }

        #sgc-explorer header button {
            cursor: pointer;
        }

        #sgc-list {
            padding: 9px;
            overflow: auto;
        }

        .sgc-group {
            border: 1px solid #ccc;
            border-radius: 5px;
            padding: 8px;
            margin-bottom: 10px;
        }

        .sgc-group input,
        .sgc-group textarea {
            box-sizing: border-box;
            width: 100%;
            padding: 6px;
            margin: 3px 0 7px;
            border: 1px solid #aaa;
            border-radius: 3px;
            font: 13px monospace;
        }

        .sgc-group textarea {
            min-height: 75px;
            resize: vertical;
        }

        .sgc-group button {
            cursor: pointer;
        }

        .sgc-status {
            color: #666;
            font-size: 11px;
        }
    `;

    document.documentElement.appendChild(style);

    function removeMenu() {
        document.getElementById('sgc-menu')?.remove();
    }

    // --------------------------------------------------
    // Context menu
    // --------------------------------------------------

    function showMenu(x, y) {
        removeMenu();

        const menu = document.createElement('div');
        menu.id = 'sgc-menu';

        function addItem(label, callback) {
            const btn = document.createElement('button');
            btn.textContent = label;

            btn.onclick = () => {
                removeMenu();
                callback();
            };

            menu.appendChild(btn);
        }

        addItem('Append to group', appendToGroup);
        addItem('Explore groups', showExplorer);

        document.body.appendChild(menu);

        menu.style.left = Math.min(x, innerWidth - menu.offsetWidth - 5) + 'px';
        menu.style.top = Math.min(y, innerHeight - menu.offsetHeight - 5) + 'px';
    }

    // --------------------------------------------------
    // Append captured text to a group
    // --------------------------------------------------

    function appendToGroup() {
        const name = prompt(
            'Enter group name:',
            ''
        );

        if (name === null || !name.trim()) return;

        const key = name.trim();

        if (!groups[key]) {
            groups[key] = [];
        }

        groups[key].push(capturedText);

        save();

        console.log('[SGC] Added:', capturedText, '->', key);
    }

    // --------------------------------------------------
    // Group explorer
    // --------------------------------------------------

    function showExplorer() {
        document.getElementById('sgc-explorer')?.remove();

        const panel = document.createElement('div');
        panel.id = 'sgc-explorer';

        const header = document.createElement('header');
        header.textContent = 'String Group Explorer';

        const close = document.createElement('button');
        close.textContent = '✕';
        close.onclick = () => panel.remove();

        header.appendChild(close);
        panel.appendChild(header);

        const list = document.createElement('div');
        list.id = 'sgc-list';

        panel.appendChild(list);

        document.body.appendChild(panel);

        renderGroups(list);
    }

    function renderGroups(container) {
        container.replaceChildren();

        const names = Object.keys(groups);

        if (!names.length) {
            container.textContent = 'No groups yet.';
            return;
        }

        names.forEach(originalName => {
            const group = document.createElement('div');
            group.className = 'sgc-group';

            // Editable group name
            const nameInput = document.createElement('input');
            nameInput.value = originalName;
            nameInput.title = 'Group name';

            // Editable group strings
            const stringsInput = document.createElement('textarea');
            stringsInput.value = groups[originalName].join('\n');
            stringsInput.title = 'One string per line';

            const status = document.createElement('div');
            status.className = 'sgc-status';
            status.textContent = groups[originalName].length + ' strings';

            // Save current group edits
            function saveGroup() {
                const newName = nameInput.value.trim();

                if (!newName) return;

                const strings = stringsInput.value
                    .split('\n')
                    .filter(s => s.trim() !== '');

                if (newName !== originalName && groups[newName]) {
                    status.textContent = 'Name already exists!';
                    return;
                }

                if (newName !== originalName) {
                    delete groups[originalName];
                }

                groups[newName] = strings;

                save();

                status.textContent = strings.length + ' strings · Saved';
            }

            nameInput.addEventListener('change', saveGroup);
            stringsInput.addEventListener('change', saveGroup);

            group.appendChild(nameInput);
            group.appendChild(stringsInput);
            group.appendChild(status);

            container.appendChild(group);
        });
    }

    // --------------------------------------------------
    // Alt + Right-click handler
    // --------------------------------------------------

    document.addEventListener('contextmenu', event => {
        if (!event.altKey) return;

        event.preventDefault();
        event.stopPropagation();

        capturedText = getClosestString(event.clientX, event.clientY);

        if (!capturedText) return;

        showMenu(event.clientX, event.clientY);

        console.log('[SGC] Captured:', capturedText);

    }, true);

    // Close menu on outside click
    document.addEventListener('click', event => {
        if (!event.target.closest('#sgc-menu')) {
            removeMenu();
        }
    }, true);

})();
