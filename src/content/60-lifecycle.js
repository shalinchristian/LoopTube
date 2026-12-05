function handleAds() {
    const adShowing = isAdShowing();

    if (adShowing && !state.sawAdSaved) {
        state.sawAdSaved = true;
        api.storage.local.set({ [SAW_AD_KEY]: true });
    }

    if (adShowing && state.video && state.video.loop) {
        setLoop(false, false);
    }

    if (state.wasAdShowing && !adShowing && state.video) {
        setLoop(getSavedLoop(state.videoId), false);
        if (typeof extras !== 'undefined' && extras.applySavedSpeed) extras.applySavedSpeed();
        if (typeof extras !== 'undefined' && extras.sleepMinutes === -1 && extras.rearmSleepEnd) extras.rearmSleepEnd();
    }

    state.wasAdShowing = adShowing;
}

function buttonIsInPlace() {
    const btn = getButton();
    if (!btn || !btn.isConnected || !btn._isLoopTubeBtn) return false;
    if (isMobile) {
        const player = document.querySelector('.html5-video-player') || document.querySelector('ytm-mobile-video-player-ui')?.parentElement;
        return Boolean(player && btn.parentNode === player);
    }
    const controls = getControls();
    return Boolean(controls && btn.parentNode === controls);
}

function run() {
    state.scheduled = false;
    if (state.runTimer) {
        clearTimeout(state.runTimer);
        state.runTimer = null;
    }
    if (!state.enabled) return;

    observeDom();
    const currentId = isVideoPage() ? getVideoId() : '';
    if (state.video && state.video.isConnected && state.videoId === currentId && getVideo() === state.video && buttonIsInPlace()) {
        handleAds();
        return;
    }
    refreshVideo();
    ensureButton();
    handleAds();
    // the video or button may be new, so watch their containers
    observeDom();
}

function scheduleRun() {
    if (!state.enabled || state.scheduled) return;

    state.scheduled = true;
    // requestAnimationFrame can get skipped (hidden tabs, mobile youtube page changes).
    // then `scheduled` stays true and the button never comes back, so a timeout covers that
    const fire = () => {
        if (state.runTimer) {
            clearTimeout(state.runTimer);
            state.runTimer = null;
        }
        if (state.scheduled) run();
    };
    requestAnimationFrame(fire);
    state.runTimer = setTimeout(fire, 250);
}

// the nodes whose direct children we watch. no subtree: youtube changes the player's
// insides all the time (progress bar, captions, tooltips) and none of that matters here.
// what matters is a node we rely on being removed or replaced:
// - the player itself (its parent's children change)
// - the <video> (its container's children change)
// - our button (the node it sits in: the player on mobile, the right controls on desktop)
// - the right controls (the bar that holds them)
function domWatchTargets(player) {
    const targets = [player, player.parentNode];
    const vid = state.video && state.video.isConnected ? state.video : null;
    if (vid) targets.push(vid.parentNode);
    const btn = getButton();
    if (btn && btn.isConnected) targets.push(btn.parentNode);
    if (!isMobile) {
        const controls = getControls();
        if (controls) targets.push(controls, controls.parentNode);
    }
    const out = [];
    for (const t of targets) {
        if (t && t.nodeType === 1 && t.isConnected && !out.includes(t)) out.push(t);
    }
    return out;
}

function sameTargets(a, b) {
    return a.length === b.length && a.every((t, i) => t === b[i]);
}

function disconnectDomObservers() {
    if (state.domObserver) state.domObserver.disconnect();
    if (state.adObserver) state.adObserver.disconnect();
    state.domObserver = null;
    state.adObserver = null;
    state.observedTargets = [];
}

function observeDom() {
    const player = getPlayer();

    if (!player) {
        // no player yet (home page to video, or the player is still loading). instead of
        // watching the whole page, check again in a bit while on a video page
        disconnectDomObservers();
        clearTimeout(state.playerPollTimer);
        state.playerPollTimer = null;
        if (state.enabled && isVideoPage()) state.playerPollTimer = setTimeout(scheduleRun, 750);
        return;
    }
    clearTimeout(state.playerPollTimer);
    state.playerPollTimer = null;

    // the <video> or the controls can be built inside a node we don't watch (they used to be
    // caught by a subtree observer). until both are there, check again in a bit
    if (state.enabled && isVideoPage() && (!state.video || !state.video.isConnected || (!isMobile && !getControls()))) {
        state.playerPollTimer = setTimeout(scheduleRun, 750);
    }

    const targets = domWatchTargets(player);
    if (state.domObserver && sameTargets(targets, state.observedTargets)) return;

    const playerChanged = state.observedTargets[0] !== player || !state.adObserver;
    if (state.domObserver) state.domObserver.disconnect();
    state.domObserver = new MutationObserver(scheduleRun);
    for (const t of targets) state.domObserver.observe(t, { childList: true });
    state.observedTargets = targets;

    if (playerChanged) {
        if (state.adObserver) state.adObserver.disconnect();
        state.adObserver = new MutationObserver(scheduleRun);
        state.adObserver.observe(player, { attributes: true, attributeFilter: ['class', 'style'] });
    }
}

function isTyping(e) {
    const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
    return e.target && (e.target.isContentEditable || tag === 'input' || tag === 'textarea' || tag === 'select');
}

function handleKeydown(e) {
    if (isTyping(e) || e.ctrlKey || e.altKey || e.metaKey) return;

    // plain L is youtube's "forward 10 seconds", so we use Shift+L
    if (e.shiftKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        e.stopPropagation();
        toggleLoop();
    }
}

function resetCache() {
    if (isMobile) bgPlay.detachVideoListeners();

    state.player = null;
    state.video = null;
    state.controls = null;
    state.videoId = '';
    state.wasAdShowing = false;
    clearTimeout(state.retryTimeout);
    if (state.runTimer) {
        clearTimeout(state.runTimer);
        state.runTimer = null;
    }
    state.scheduled = false;

    if (state.adObserver) {
        state.adObserver.disconnect();
        state.adObserver = null;
    }
    // without this observeDom() sees the same player and doesn't re-attach the ad observer,
    // so the loop wasn't restored when an ad ended after navigating
    state.observedTargets = [];
    clearTimeout(state.playerPollTimer);
    state.playerPollTimer = null;

    if (state.fullscreenHandler) {
        document.removeEventListener('fullscreenchange', state.fullscreenHandler);
        document.removeEventListener('webkitfullscreenchange', state.fullscreenHandler);
        state.fullscreenHandler = null;
    }
}
