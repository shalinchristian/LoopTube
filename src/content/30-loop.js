// false until the record for this video has been read, so a restore never uses
// another video's value
function getSavedLoop(id) {
    const rec = videoStore.peek(id);
    return Boolean(rec && rec.loop);
}

// only videos with loop on get saved. the record is shared with A-B, volume and resume,
// and the store keeps the last MAX_SAVED_LOOPS videos
function saveLoop() {
    if (!state.enabled || state.ignoringLoopChange || !state.video || !state.videoId || isAdShowing()) return;
    if (state.wasAdShowing || Date.now() < state.suppressLoopSaveUntil) return;
    // on mobile the same <video> is reused, and youtube can reset loop after the url changes
    // but before we notice. don't save that reset under the old video's id
    if (getVideoId() !== state.videoId) return;
    // loop turning off right after a switch is youtube resetting it, not the user, so never save it
    if (!state.video.loop && Date.now() - state.switchedAt < LOOP_SWITCH_WINDOW_MS) return;
    // before this video's record is read, only a change the user made (toggleLoop sets
    // switchedAt to 0) is saved. anything else is youtube carrying over the last video's loop
    if (!videoStore.isLoaded(state.videoId) && state.switchedAt !== 0) return;
    videoStore.update(state.videoId, { loop: state.video.loop ? true : null });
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

    // a restore (not the user) must not turn loop back on while the End of video sleep
    // timer is waiting for `ended`. the saved preference is left as it is
    if (val && !shouldSave && typeof extras !== 'undefined' && extras.sleepMinutes === -1) val = false;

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
    const turnOn = !state.video.loop;
    // loop on means `ended` never fires, so the user's tap wins over End of video
    if (turnOn && typeof extras !== 'undefined' && extras.sleepMinutes === -1) extras.cancelEndSleep();
    setLoop(turnOn, true);
}

