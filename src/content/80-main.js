function start() {
    if (state.started) return;

    state.started = true;
    state.enabled = true;
    if (isMobile) {
        bgPlay.init();
    }
    document.addEventListener('keydown', handleKeydown, true);
    window.addEventListener('yt-navigate-finish', handleNavigation);
    window.addEventListener('yt-page-data-updated', handleNavigation);
    window.addEventListener('state-navigateend', handleNavigation); // m.youtube.com

    observeDom();
    run();
}

function stop() {
    state.enabled = false;
    state.started = false;
    state.scheduled = false;
    if (state.runTimer) {
        clearTimeout(state.runTimer);
        state.runTimer = null;
    }
    // don't stop background play here, turning off the loop button only removes the button

    document.removeEventListener('keydown', handleKeydown, true);
    window.removeEventListener('yt-navigate-finish', handleNavigation);
    window.removeEventListener('yt-page-data-updated', handleNavigation);
    window.removeEventListener('state-navigateend', handleNavigation);
    removeMobileInputHandlers();

    disconnectDomObservers();
    if (state.videoObserver) state.videoObserver.disconnect();
    state.videoObserver = null;

    // don't reset the volume boost here, turning off the loop button only removes the button

    getButton()?.remove();
    resetCache();
}

function handleNavigation() {
    if (state.videoObserver) {
        state.videoObserver.disconnect();
        state.videoObserver = null;
    }

    resetCache();
    observeDom();
    scheduleRun();
}

function setEnabled(val) {
    if (val) start();
    else stop();
}

function handleMessage(msg, sender, sendRes) {
    if (!msg) return false;

    const extraResult = extras.handle(msg);
    if (extraResult) {
        extraResult.then(sendRes);
        return true;
    }

    if (msg.action === 'toggleExtension') {
        setEnabled(Boolean(msg.enabled));
        sendRes({ ok: true });
        return false;
    }

    if (msg.action === 'toggleBgPlay') {
        bgPlay.setEnabled(Boolean(msg.enabled));
        sendRes({ ok: true });
        return false;
    }

    if (msg.action === 'toggleResume') {
        resume.setEnabled(Boolean(msg.enabled));
        sendRes({ ok: true });
        return false;
    }

    if (msg.action === 'updateVolume') {
        state.volumeLevel = parseInt(msg.volume, 10);
        applyVolumeBoost();
        if (msg.remember) extras.rememberVolume(true);
        sendRes({ ok: true });
        return false;
    }

    return false;
}

function handleStorageChange(changes, area) {
    if (area !== 'local') return;
    videoStore.onStorageChange(changes);
    if (changes[ENABLED_KEY]) {
        setEnabled(Boolean(changes[ENABLED_KEY].newValue));
    }
    if (changes[BG_PLAY_KEY]) {
        bgPlay.setEnabled(changes[BG_PLAY_KEY].newValue !== false);
    }
    if (changes[RESUME_KEY]) {
        resume.setEnabled(changes[RESUME_KEY].newValue !== false);
    }
    if (changes[VOLUME_KEY]) {
        const vol = parseInt(changes[VOLUME_KEY].newValue, 10);
        state.globalVolume = vol >= 100 && vol <= 350 ? vol : 100;
        if (!extras.volumeRemembered) {
            state.volumeLevel = state.globalVolume;
            applyVolumeBoost();
        }
    }
    if (changes[SPEED_KEY]) {
        const r = Number(changes[SPEED_KEY].newValue);
        if (r >= 0.25 && r <= 4 && r !== state.speed) {
            extras.setSpeed(r, false);
        }
    }
}

api.runtime.onMessage.addListener(handleMessage);
api.storage.onChanged.addListener(handleStorageChange);

videoStore.init();

loadSettings().then((data) => {
    state.enabled = Boolean(data[ENABLED_KEY]);
    state.bgPlayEnabled = data[BG_PLAY_KEY] !== false;
    // a remembered volume for this video may already be applied, keep it
    if (!extras.volumeRemembered) state.volumeLevel = state.globalVolume;
    const savedSpeed = Number(data[SPEED_KEY]);
    if (savedSpeed >= 0.25 && savedSpeed <= 4) state.speed = savedSpeed;
    // the speed was unknown while the first navigation bound the video, apply it now
    state.speedReady = true;
    extras.applySavedSpeed();

    if (isMobile) bgPlay.init();
    else bgPlay.syncState();

    resume.setEnabled(data[RESUME_KEY] !== false);

    if (state.enabled) {
        if (document.body) start();
        else window.addEventListener('DOMContentLoaded', start, { once: true });
    }
});
