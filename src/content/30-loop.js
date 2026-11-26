function getSavedLoop(id) {
    try {
        return localStorage.getItem(VIDEO_KEY_PREFIX + id) === 'true';
    } catch {
        return false;
    }
}

// only videos with loop on get saved, and the list has a max size
function saveLoop() {
    if (!state.enabled || state.ignoringLoopChange || !state.video || !state.videoId || isAdShowing()) return;
    if (state.wasAdShowing || Date.now() < state.suppressLoopSaveUntil) return;
    // on mobile the same <video> is reused, and youtube can reset loop after the url changes
    // but before we notice. don't save that reset under the old video's id
    if (getVideoId() !== state.videoId) return;
    // loop turning off right after a switch is youtube resetting it, not the user, so never save it
    if (!state.video.loop && Date.now() - state.switchedAt < LOOP_SWITCH_WINDOW_MS) return;
    try {
        const key = VIDEO_KEY_PREFIX + state.videoId;
        let index = JSON.parse(localStorage.getItem(LOOP_INDEX_KEY) || '[]').filter((id) => id !== state.videoId);

        if (state.video.loop) {
            localStorage.setItem(key, 'true');
            index.push(state.videoId);
        } else {
            localStorage.removeItem(key);
        }

        while (index.length > MAX_SAVED_LOOPS) {
            localStorage.removeItem(VIDEO_KEY_PREFIX + index.shift());
        }

        localStorage.setItem(LOOP_INDEX_KEY, JSON.stringify(index));
    } catch { }
}

function updateButton() {
    const btn = getButton();
    const active = Boolean(state.enabled && state.video && state.video.loop && !isAdShowing());

    if (!btn) return;

    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));

    if (isMobile) {
        btn.style.color = active ? '#3ea6ff' : '#ffffff';
    }
}

function setLoop(val, shouldSave) {
    if (!state.video) return;

    state.ignoringLoopChange = !shouldSave;
    state.video.loop = val;

    if (shouldSave) saveLoop();
    updateButton();

    if (!shouldSave) {
        state.suppressLoopSaveUntil = Date.now() + 250;
        requestAnimationFrame(() => {
            state.ignoringLoopChange = false;
        });
    }
}

function toggleLoop() {
    // get the video element again in case youtube swapped it
    const vid = getVideo();
    if (vid) {
        watchVideo(vid);
    } else {
        state.video = null;
        state.videoId = '';
        if (isMobile) bgPlay.detachVideoListeners();
    }

    if (!state.enabled || !state.video || isAdShowing()) return;

    state.switchedAt = 0; // the user did this, so save it even right after a switch
    setLoop(!state.video.loop, true);
}

