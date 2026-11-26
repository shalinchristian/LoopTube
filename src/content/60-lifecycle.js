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

function observeDom() {
    const target = getPlayer() || document.body;
    if (!target || target === state.observedTarget) return;

    if (state.domObserver) state.domObserver.disconnect();
    if (state.adObserver) state.adObserver.disconnect();

    state.observedTarget = target;

    state.domObserver = new MutationObserver(scheduleRun);
    state.domObserver.observe(target, { childList: true, subtree: true });

    if (target === state.player) {
        state.adObserver = new MutationObserver(scheduleRun);
        state.adObserver.observe(target, { attributes: true, attributeFilter: ['class', 'style'] });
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
    state.observedTarget = null;

    if (state.fullscreenHandler) {
        document.removeEventListener('fullscreenchange', state.fullscreenHandler);
        document.removeEventListener('webkitfullscreenchange', state.fullscreenHandler);
        state.fullscreenHandler = null;
    }
}
