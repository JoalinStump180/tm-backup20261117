
// ==UserScript==
// @name         YouTube Keyword SoftBan (Early CSS + Dynamic Observer)
// @namespace    local
// @version      1.0.0
// @description  Hide YouTube comments matching keywords, including dynamically loaded and recycled comments.
// @match        https://www.youtube.com/*
// @match        https://youtube.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(() => {
    'use strict';

    const patterns = [
        /Sakiko/i,
        /some annoying phrase/i,
        /specific_user_signature/i
    ];

    //let SELECTOR = 'ytd-comment-view-model';   ---this will only hide him , but not reply to him , 'ytd-comment-thread-renderer' will also hide reply to him.
   let SELECTOR = 'ytd-comment-thread-renderer';
    
    
    const SELECTORS = [
    'ytd-comment-thread-renderer',       // YouTube
    '.comment-item',                // Example site 2
    '.comment-container'            // Example site 3
];

 SELECTOR = SELECTORS.join(',');
    
    const HIDDEN_CLASS = 'yt-softban-hidden';
    const STYLE_ID = 'yt-softban-style';

    // 1. Install CSS as early as possible.
    function injectStyle() {
        if (document.getElementById(STYLE_ID)) return;

        const style = document.createElement('style');
        style.id = STYLE_ID;
        //${SELECTOR}.${HIDDEN_CLASS} {
        style.textContent = `

            ${SELECTORS.map(s => `${s}.${HIDDEN_CLASS}`).join(',')} {
                display: none !important;
            }
        `;

        (document.head || document.documentElement)
            .appendChild(style);
    }

    // 2. Inspect the current comment text.
    function inspect(comment) {
        if (!(comment instanceof Element)) return;

        const text = comment.textContent || '';

        const matched = patterns.some(pattern => pattern.test(text));

        if (matched) {
            if (!comment.classList.contains(HIDDEN_CLASS)) {
                comment.classList.add(HIDDEN_CLASS);

                console.log(
                    '[SoftBan] Hidden:',
                    text.trim().slice(0, 100)
                );
            }
        } else {
            // Important: YouTube may recycle existing DOM elements.
            comment.classList.remove(HIDDEN_CLASS);
        }
    }

    // 3. Scan an inserted subtree.
    function scan(root) {
        if (!(root instanceof Element)) return;

        if (root.matches(SELECTOR)) {
            inspect(root);
        }

        root.querySelectorAll(SELECTOR).forEach(inspect);
    }

    // 4. Observe YouTube's dynamic comment rendering.
    function startObserver() {
        if (!document.documentElement) return;

        const observer = new MutationObserver(records => {
            for (const record of records) {

                if (record.type === 'childList') {

                    // Inspect the comment whose contents changed.
                    const target = record.target instanceof Element
                        ? record.target
                        : record.target.parentElement;

                    const parentComment = target?.closest(SELECTOR);

                    if (parentComment) {
                        inspect(parentComment);
                    }

                    // Inspect newly inserted comments.
                    for (const node of record.addedNodes) {
                        scan(node);
                    }
                }

                else if (record.type === 'characterData') {

                    const parentComment =
                        record.target.parentElement?.closest(SELECTOR);

                    if (parentComment) {
                        inspect(parentComment);
                    }
                }
            }
        });

        observer.observe(document.documentElement, {
            childList: true,
            subtree: true,
            characterData: true
        });

        // Initial scan.
        document.querySelectorAll(SELECTOR).forEach(inspect);
    }

    // 5. Boot.
    injectStyle();

    if (document.documentElement) {
        startObserver();
    } else {
        document.addEventListener('DOMContentLoaded', startObserver, {
            once: true
        });
    }

    // Handle YouTube SPA navigation.
    window.addEventListener('yt-navigate-finish', () => {
        injectStyle();
        document.querySelectorAll(SELECTOR).forEach(inspect);
    });

})();
