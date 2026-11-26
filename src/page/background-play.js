// runs inside youtube's own page (manifest "world": "MAIN"), mobile youtube only.
// when background play is on it tells youtube the page is visible and focused, so it
// doesn't pause, suspend or lower quality when the screen locks or you switch tabs.
// the content script sets data-bg-play.
//
// what youtube's mobile player checks (found in its base.js):
// - isBackground() reads document.visibilityState on timeupdate/playing/visibilitychange,
//   and if it's not "visible" it pauses ("bgmobile suspend")
// - getVisibilityState() also counts a page without document.hasFocus() as background
// - the 360p background quality limit and some retry code use the same isBackground()
// - it listens for visibilitychange on document, and m.youtube also listens for window blur
// - the dropped frames quality drop only happens when isBackground() is true, so with the
//   page reported as visible youtube doesn't lower the quality when hidden
(() => {
    const isActive = () => document.documentElement.dataset.bgPlay === 'true';
    // only a page level blur means the user left. blur on a search or comment box still goes to youtube
    const isPageTarget = (t) => t === window || t === document;

    const origHidden = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
    const reallyHidden = () => Boolean(origHidden && origHidden.get && origHidden.get.call(document));

    const props = [
        { prop: 'hidden', activeVal: false },
        { prop: 'webkitHidden', activeVal: false },
        { prop: 'visibilityState', activeVal: 'visible' },
        { prop: 'webkitVisibilityState', activeVal: 'visible' }
    ];

    props.forEach(({ prop, activeVal }) => {
        const orig = Object.getOwnPropertyDescriptor(Document.prototype, prop);
        if (!orig) return;

        Object.defineProperty(document, prop, {
            configurable: true,
            enumerable: true,
            get() {
                if (isActive()) return activeVal;
                return orig.get ? orig.get.call(this) : orig.value;
            }
        });
    });

    const origHasFocus = Document.prototype.hasFocus;
    if (typeof origHasFocus === 'function') {
        Object.defineProperty(document, 'hasFocus', {
            configurable: true,
            writable: true,
            value: function hasFocus() {
                // Only fake focus while the page is actually hidden/backgrounded
                return (isActive() && reallyHidden()) ? true : origHasFocus.call(this);
            }
        });
    }

    let missedResize = false;

    const flushMissedResize = () => {
        if (!reallyHidden() && missedResize) {
            missedResize = false;
            setTimeout(() => window.dispatchEvent(new Event('resize')), 0);
        }
    };

    const stopEvt = (e) => {
        if (!e.isTrusted || !isPageTarget(e.target)) return;
        if (isActive()) {
            e.stopImmediatePropagation();
            if (e.type === 'blur') return;
            // the page never sees the real change, and neither would looptube's own content
            // script (same event). so send a separate signal so it can pause its menu timers
            document.dispatchEvent(new CustomEvent('looptube-visibility', { detail: { hidden: reallyHidden() } }));
        }
        // Flush even if background play was turned off while the screen was off.
        if (e.type !== 'blur') flushMissedResize();
    };

    // turning the screen off can resize the viewport (screen surface removed, or a portrait
    // lock screen over a landscape video). youtube reacts to a resize by redoing the player
    // layout and picking a new quality, which switches streams mid video. so while the screen
    // is really off and background play is on, hold the resize until it's back on
    window.addEventListener('resize', (e) => {
        if (e.isTrusted && e.target === window && isActive() && reallyHidden()) {
            e.stopImmediatePropagation();
            missedResize = true;
        }
    }, true);

    // pagehide and freeze are left alone on purpose so closing firefox really stops playback
    // these are added at document_start before any youtube script, so they run first
    ['visibilitychange', 'webkitvisibilitychange', 'blur'].forEach((evt) => {
        window.addEventListener(evt, stopEvt, true);
        document.addEventListener(evt, stopEvt, true);
    });

    // Honor pause/stop from Android's media notification. Screen lock and app switch do not
    // dispatch these actions, so background play keeps working. Wrap setActionHandler so
    // YouTube cannot silently replace the handlers after this script runs.
    const mediaSession = navigator.mediaSession;
    if (mediaSession && typeof mediaSession.setActionHandler === 'function') {
        const origSet = mediaSession.setActionHandler.bind(mediaSession);
        const pauseVideos = () => {
            document.querySelectorAll('video').forEach((v) => {
                try { if (!v.paused) v.pause(); } catch (_) { /* ignore */ }
            });
        };
        const wrap = (action, handler) => {
            if (action === 'pause' || action === 'stop') {
                origSet(action, (details) => {
                    try { if (typeof handler === 'function') handler(details); } catch (_) { /* ignore */ }
                    pauseVideos();
                });
                return;
            }
            origSet(action, handler);
        };
        try {
            Object.defineProperty(mediaSession, 'setActionHandler', {
                configurable: true,
                writable: true,
                value: function setActionHandler(action, handler) { wrap(action, handler); }
            });
        } catch (_) {
            mediaSession.setActionHandler = function setActionHandler(action, handler) { wrap(action, handler); };
        }
        try {
            wrap('pause', null);
            wrap('stop', null);
        } catch (_) { /* some browsers reject unknown actions */ }
    }
})();
