// extra tools: A-B loop, speed, sleep timer and per-video volume.
// they work from the popup and don't need the loop button
// remembered A-B ranges and volumes are saved in the per-video record (05-video-store.js)
const extras = {
    abStart: null,
    abEnd: null,
    abVideo: null,
    abHandlers: null,
    abTimer: null,
    abRemembered: false,
    sleepTimer: null,
    sleepEndsAt: 0,
    sleepMinutes: 0,
    sleepVideo: null,
    sleepEndHandler: null,
    sleepClearedLoop: false,
    volumeVideoId: '',
    volumeRemembered: false,
    speedVideo: null,
    speedHandlers: null,
    ignoringRateChange: false,
    waitingForVideo: false,

    video() {
        return state.video || getVideo();
    },

    currentVideoId() {
        if (typeof isVideoPage === 'function' && !isVideoPage()) return '';
        const id = getVideoId();
        if (!id || id === 'unknown' || id.charAt(0) === '/') return '';
        return id;
    },

    setAB(point) {
        const vid = this.video();
        if (!vid) return;
        if (point === 'a') this.abStart = vid.currentTime;
        if (point === 'b') this.abEnd = vid.currentTime;
        if (point === 'clear') { this.abStart = null; this.abEnd = null; }
        if (this.abStart !== null && this.abEnd !== null && this.abEnd < this.abStart) {
            [this.abStart, this.abEnd] = [this.abEnd, this.abStart];
        }
        this.bindAB(vid);
        if (this.abRemembered) {
            if (this.abStart !== null && this.abEnd !== null) this.saveABMemory(true);
            else this.saveABMemory(false);
        }
    },

    clearABTimer() {
        if (this.abTimer) {
            clearTimeout(this.abTimer);
            this.abTimer = null;
        }
    },

    scheduleAB(vid) {
        this.clearABTimer();
        if (!vid || !vid.isConnected || vid.paused || this.abStart === null || this.abEnd === null) return;
        if (isAdShowing()) return;
        const remainingSec = this.abEnd - vid.currentTime;
        if (remainingSec <= 0.05) {
            this.loopBackAB(vid);
            return;
        }
        this.armABTimer(vid, remainingSec / this.abRate(vid));
    },

    abRate(vid) {
        return Math.max(0.25, vid.playbackRate || 1);
    },

    armABTimer(vid, sec) {
        this.clearABTimer();
        this.abTimer = setTimeout(() => this.onABTimer(vid), Math.max(10, sec * 1000));
    },

    onABTimer(vid) {
        this.abTimer = null;
        if (!vid || !vid.isConnected || vid.paused || isAdShowing()) return;
        if (this.abStart === null || this.abEnd === null) return;
        if (vid.currentTime >= this.abEnd - 0.05) {
            this.loopBackAB(vid);
            return;
        }
        // fired early (timers aren't exact). no seek happened, so currentTime is right
        this.scheduleAB(vid);
    },

    // jump back to A and arm the next timer right away. currentTime can still read the old
    // position until the seek is applied, so the timer uses the known length A to B.
    // if the seek lands late, 'seeked' schedules again from the real position
    loopBackAB(vid) {
        vid.currentTime = this.abStart;
        this.armABTimer(vid, (this.abEnd - this.abStart) / this.abRate(vid));
    },

    bindAB(vid) {
        this.clearABTimer();
        if (this.abVideo && this.abHandlers) {
            for (const [evt, fn] of Object.entries(this.abHandlers)) {
                this.abVideo.removeEventListener(evt, fn);
            }
        }
        this.abVideo = null;
        this.abHandlers = null;

        if (!vid || this.abStart === null || this.abEnd === null || this.abEnd - this.abStart < 0.5) return;

        const checkAndSchedule = () => {
            if (isAdShowing()) {
                this.clearABTimer();
                return;
            }
            if (vid.currentTime >= this.abEnd || vid.currentTime < this.abStart - 1) {
                if (vid.paused) vid.currentTime = this.abStart;
                else this.loopBackAB(vid);
                return;
            }
            this.scheduleAB(vid);
        };

        this.abHandlers = {
            play: () => this.scheduleAB(vid),
            pause: () => this.clearABTimer(),
            seeked: checkAndSchedule,
            ratechange: () => this.scheduleAB(vid),
            // timeupdate is only a safety net for throttled background timers
            timeupdate: () => {
                if (isAdShowing()) {
                    this.clearABTimer();
                    return;
                }
                // our own seek back to A is still going, currentTime is the old position
                if (vid.seeking) return;
                if (vid.currentTime >= this.abEnd || vid.currentTime < this.abStart - 1) {
                    this.loopBackAB(vid);
                    return;
                }
                if (!this.abTimer && !vid.paused) this.scheduleAB(vid);
            }
        };

        for (const [evt, fn] of Object.entries(this.abHandlers)) {
            vid.addEventListener(evt, fn);
        }
        this.abVideo = vid;
        this.scheduleAB(vid);
    },

    resetAB() {
        this.abStart = null;
        this.abEnd = null;
        this.abRemembered = false;
        this.bindAB(null);
    },

    async saveABMemory(on) {
        const id = this.currentVideoId();
        if (!id) return;
        const keep = Boolean(on) && this.abStart !== null && this.abEnd !== null;
        this.abRemembered = keep;
        await videoStore.update(id, { ab: keep ? [this.abStart, this.abEnd] : null });
    },

    restoreABMemory(rec, vid) {
        if (!rec || !Array.isArray(rec.ab)) return;
        this.abStart = rec.ab[0];
        this.abEnd = rec.ab[1];
        this.abRemembered = true;
        if (vid) this.bindAB(vid);
    },

    applySavedSpeed() {
        const vid = this.speedVideo || this.video();
        if (!vid || !state.speedReady || isAdShowing() || this.ignoringRateChange) return;
        if (vid.playbackRate !== state.speed) {
            this.ignoringRateChange = true;
            vid.playbackRate = state.speed;
            queueMicrotask(() => { this.ignoringRateChange = false; });
        }
    },

    bindSpeed(vid) {
        if (!vid || this.speedVideo === vid) return;
        if (this.speedVideo && this.speedHandlers) {
            for (const [evt, fn] of Object.entries(this.speedHandlers)) {
                this.speedVideo.removeEventListener(evt, fn);
            }
        }

        const onRateChange = () => {
            if (!state.speedReady || isAdShowing() || this.ignoringRateChange) return;
            const r = vid.playbackRate;
            if (r >= 0.25 && r <= 4 && r !== state.speed) {
                state.speed = r;
                api.storage.local.set({ [SPEED_KEY]: r });
            }
        };

        this.speedHandlers = {
            loadedmetadata: () => this.applySavedSpeed(),
            ratechange: onRateChange
        };
        for (const [evt, fn] of Object.entries(this.speedHandlers)) {
            vid.addEventListener(evt, fn);
        }
        this.speedVideo = vid;
        this.applySavedSpeed();
    },

    setSpeed(rate, persist) {
        const r = Number(rate);
        if (!(r >= 0.25 && r <= 4)) return;
        const changed = r !== state.speed;
        state.speed = r;
        if (persist !== false && changed) api.storage.local.set({ [SPEED_KEY]: r });
        const vid = this.video();
        if (vid) {
            this.ignoringRateChange = true;
            vid.playbackRate = r;
            queueMicrotask(() => { this.ignoringRateChange = false; });
        }
    },

    clearSleepListeners(restoreLoop) {
        if (this.sleepTimer) {
            clearTimeout(this.sleepTimer);
            this.sleepTimer = null;
        }
        if (this.sleepVideo && this.sleepEndHandler) {
            this.sleepVideo.removeEventListener('ended', this.sleepEndHandler);
        }
        this.sleepVideo = null;
        this.sleepEndHandler = null;
        // the loop restore below must not see an active End of video timer. every caller
        // sets the timer fields again right after
        this.sleepMinutes = 0;
        // during an ad loop stays off, handleAds() puts the saved loop back when the ad ends
        if (restoreLoop !== false && this.sleepClearedLoop && typeof setLoop === 'function' && !isAdShowing()) {
            const id = this.currentVideoId() || state.videoId;
            if (id && getSavedLoop(id)) setLoop(true, false);
        }
        this.sleepClearedLoop = false;
    },

    rearmSleepEnd() {
        if (this.sleepMinutes !== -1) return;
        const vid = this.video();
        if (!vid) return;
        if (this.sleepVideo && this.sleepEndHandler) {
            this.sleepVideo.removeEventListener('ended', this.sleepEndHandler);
        }
        this.sleepVideo = vid;
        vid.addEventListener('ended', this.sleepEndHandler);
    },

    // the user turned loop on: it follows their tap, End of video is cancelled
    cancelEndSleep() {
        if (this.sleepMinutes !== -1) return;
        this.clearSleepListeners(false);
        this.sleepEndsAt = 0;
        this.sleepMinutes = 0;
    },

    setSleep(minutes) {
        const m = Number(minutes);
        // re-arming End of video keeps loop off, anything else gives the saved loop back
        this.clearSleepListeners(m === -1 ? false : undefined);
        this.sleepEndsAt = 0;
        this.sleepMinutes = 0;
        if (!m || (m < 0 && m !== -1)) return;

        this.sleepMinutes = m;

        if (m === -1) {
            this.sleepEndsAt = -1;
            // loop is held off from now on, even if an ad already turned it off. cancelling
            // gives back the saved loop (if there is one)
            this.sleepClearedLoop = true;
            const vid = this.video();
            if (!vid) return;
            if (vid.loop && typeof setLoop === 'function') setLoop(false, false);
            this.sleepEndHandler = () => {
                if (isAdShowing()) return;
                const current = this.video();
                if (current) current.pause();
                this.clearSleepListeners(false);
                this.sleepEndsAt = 0;
                this.sleepMinutes = 0;
            };
            vid.addEventListener('ended', this.sleepEndHandler);
            this.sleepVideo = vid;
            return;
        }

        this.sleepEndsAt = Date.now() + m * 60000;
        this.sleepTimer = setTimeout(() => {
            const vid = this.video();
            if (vid) vid.pause();
            this.clearSleepListeners(false);
            this.sleepEndsAt = 0;
            this.sleepMinutes = 0;
        }, m * 60000);
    },

    async rememberVolume(on) {
        const id = this.currentVideoId();
        if (!id) return;
        this.volumeRemembered = Boolean(on);
        await videoStore.update(id, { volume: on ? state.volumeLevel : null });
    },

    // on navigation: bind speed/A-B/sleep, then use this video's saved volume or the normal level
    async applyVideoState() {
        const vid = this.video();
        if (vid) {
            if (isMobile) bgPlay.attachVideoListeners(vid);
            this.bindSpeed(vid);
            if (this.abStart !== null && this.abEnd !== null && this.abVideo !== vid) {
                this.bindAB(vid);
            }
            if (this.sleepMinutes === -1 && this.sleepVideo !== vid) {
                this.setSleep(-1);
            }
        }

        const id = this.currentVideoId();
        if (id === this.volumeVideoId) return;

        // a new video (or no video): drop the last video's A-B range and remembered volume
        // right away, then wait for this video's record before restoring anything
        this.volumeVideoId = id;
        this.resetAB();
        if (this.volumeRemembered) {
            this.volumeRemembered = false;
            state.volumeLevel = state.globalVolume;
            applyVolumeBoost();
        }
        if (!id) return;

        const [rec] = await Promise.all([videoStore.load(id), loadSettings()]);
        if (this.currentVideoId() !== id || this.volumeVideoId !== id) return;
        this.restoreABMemory(rec, this.video());
        this.volumeRemembered = Boolean(rec && rec.volume !== undefined);
        state.volumeLevel = this.volumeRemembered ? rec.volume : state.globalVolume;
        applyVolumeBoost();
    },

    // one pending listener at most. media events don't bubble, so it listens in the capture phase
    waitForVideo() {
        if (this.waitingForVideo) return;
        this.waitingForVideo = true;
        const done = (e) => {
            if (e && e.target && e.target.tagName !== 'VIDEO') return;
            document.removeEventListener('loadstart', done, true);
            document.removeEventListener('loadedmetadata', done, true);
            this.waitingForVideo = false;
            this.applyVideoState();
            if (!this.video() && this.currentVideoId()) this.waitForVideo();
        };
        document.addEventListener('loadstart', done, true);
        document.addEventListener('loadedmetadata', done, true);
    },

    // Kept as an alias so any older caller still works.
    applyVideoVolume() {
        return this.applyVideoState();
    },

    async status() {
        const vid = this.video();
        const id = this.currentVideoId();
        const rec = id ? await videoStore.load(id) : null;
        if (id && id === this.volumeVideoId) this.volumeRemembered = Boolean(rec && rec.volume !== undefined);
        return {
            ok: true,
            hasVideo: Boolean(vid && id),
            speed: vid ? vid.playbackRate : state.speed,
            abStart: this.abStart,
            abEnd: this.abEnd,
            abRemembered: this.abRemembered,
            sleepEndsAt: this.sleepEndsAt,
            sleepMinutes: this.sleepMinutes,
            volume: state.volumeLevel,
            volumeRemembered: this.volumeRemembered
        };
    },

    handle(msg) {
        switch (msg.action) {
            case 'setAB': this.setAB(msg.point); break;
            case 'rememberAB': return this.saveABMemory(Boolean(msg.on)).then(() => this.status());
            case 'setSpeed': this.setSpeed(msg.rate); break;
            case 'setSleep': this.setSleep(msg.minutes); break;
            case 'rememberVolume': return this.rememberVolume(Boolean(msg.on)).then(() => this.status());
            case 'getStatus': break;
            default: return null;
        }
        return this.status();
    }
};

// runs on every youtube navigation, loop button on or off
function onExtrasNavigation() {
    extras.applyVideoState();
    // no <video> yet (it mounts a bit later): bind as soon as one loads, even with the loop button off
    if (!extras.video() && extras.currentVideoId()) extras.waitForVideo();
    // with the loop button off watchVideo() isn't running, so attach the boost to new videos here
    if (!state.enabled) setTimeout(applyVolumeBoost, 500);
}

window.addEventListener('yt-navigate-finish', onExtrasNavigation);
window.addEventListener('state-navigateend', onExtrasNavigation);
window.addEventListener('yt-page-data-updated', onExtrasNavigation);
onExtrasNavigation();
