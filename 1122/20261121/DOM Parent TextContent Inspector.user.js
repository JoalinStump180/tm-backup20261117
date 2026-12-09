
// ==UserScript==
// @name         DOM Parent TextContent Inspector
// @namespace    local.dom.inspector
// @version      0.2
// @description  Inspect parent textContent with Ctrl+7 pause toggle
// @match        *://*/*
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    const MAX_LEVELS = 8;
    const MAX_TEXT = 3000;

    let paused = false;
    let scheduled = false;
    let mouseX = 0;
    let mouseY = 0;

    const balloon = document.createElement('div');

    Object.assign(balloon.style, {
        position: 'fixed',
        zIndex: '2147483647',
        display: 'none',
        width: '520px',
        maxHeight: '65vh',
        overflow: 'auto',
        padding: '10px',
        background: '#171717',
        color: '#eeeeee',
        border: '1px solid #888',
        borderRadius: '7px',
        boxShadow: '0 4px 15px #0009',
        font: '12px/1.45 Consolas, monospace',
        whiteSpace: 'pre-wrap',
        overflowWrap: 'anywhere',
        pointerEvents: 'auto'
    });

    document.documentElement.appendChild(balloon);

    function dumpParentTextContent(el) {
        const result = [];
        let current = el;

        for (let i = 0; current && i < MAX_LEVELS; i++) {
            const rect = current.getBoundingClientRect();

            const tag = current.tagName;
            const id = current.id ? '#' + current.id : '';

            const classes = typeof current.className === 'string'
                ? '.' + current.className.trim().replace(/\s+/g, '.')
                : '';

            const text = (current.textContent || '')
                .trim()
                .slice(0, MAX_TEXT);

            result.push(
                `========== LEVEL ${i} ==========\n` +
                `TAG: ${tag}${id}${classes}\n` +
                `SIZE: ${rect.width.toFixed(0)} x ${rect.height.toFixed(0)}\n` +
                `TEXTCONTENT:\n${text}`
            );

            current = current.parentElement;
        }

        return result.join('\n\n');
    }

    function updateBalloon() {
        if (paused) return;

        const el = document.elementFromPoint(mouseX, mouseY);

        if (!el || el === balloon || balloon.contains(el)) return;

        balloon.textContent =
            dumpParentTextContent(el) +
            '\n\n========== CTRL + 7: PAUSE / RESUME ==========';

        balloon.style.display = 'block';

        const left = Math.min(
            mouseX + 18,
            window.innerWidth - balloon.offsetWidth - 10
        );

        const top = Math.min(
            mouseY + 18,
            window.innerHeight - balloon.offsetHeight - 10
        );

        balloon.style.left = Math.max(5, left) + 'px';
        balloon.style.top = Math.max(5, top) + 'px';
    }

    document.addEventListener('mousemove', function (e) {
        mouseX = e.clientX;
        mouseY = e.clientY;

        if (paused || scheduled) return;

        scheduled = true;

        requestAnimationFrame(() => {
            scheduled = false;
            updateBalloon();
        });
    }, true);

    document.addEventListener('keydown', function (e) {
        if (!e.ctrlKey || e.altKey || e.shiftKey || e.key !== '7') return;

        e.preventDefault();
        e.stopPropagation();

        paused = !paused;

        if (paused) {
            balloon.style.border = '2px solid #22c55e';
            balloon.textContent += '\n\n[ PAUSED — Ctrl+7 to resume ]';
        } else {
            balloon.style.border = '1px solid #888';
            updateBalloon();
        }
    }, true);

})();
