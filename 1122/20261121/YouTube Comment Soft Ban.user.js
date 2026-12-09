// ==UserScript==
// @name         YouTube Comment Soft Ban
// @match        https://www.youtube.com/*
// @run-at       document-start
// ==/UserScript==

(() => {
    'use strict';

    const patterns = [
        /Sakiko/i,
        /some annoying phrase/i,
        /specific_user_signature/i
    ];

    const selector = 'ytd-comment-view-model';

    function inspect(comment) {
        if (comment.dataset.softBanned) return;

        const text = comment.textContent || '';

        if (!patterns.some(p => p.test(text))) return;

        comment.dataset.softBanned = '1';

        // Hide the matching comment
        myalert(-1,'detect him');
        comment.style.display = 'none';

        // Remove image sources where possible
        if (0) comment.querySelectorAll('img').forEach(img => {
            img.removeAttribute('src');
            img.removeAttribute('srcset');
        });

        console.log('[SoftBan]', text.slice(0, 100));
    }

    function scan(root) {
        if (root.nodeType !== 1) return;

        if (root.matches?.(selector)) {
            inspect(root);
        }

        root.querySelectorAll?.(selector).forEach(inspect);
    }

    const observer = new MutationObserver(records => {
        for (const record of records) {
            record.addedNodes.forEach(scan);

            // Also inspect comments whose text changes later
            if (record.type === 'characterData') {
                scan(record.target.parentElement?.closest(selector));
            }
        }
    });

    observer.observe(document, {
        childList: true,
        subtree: true,
        characterData: true
    });

    document.querySelectorAll(selector).forEach(inspect);
       setInterval(() => {
    //document.querySelectorAll(selector).forEach(inspect);
}, 3000);
})();