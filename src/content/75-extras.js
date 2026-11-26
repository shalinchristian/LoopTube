// extra tools: A-B loop, speed, sleep timer and per-video volume.
// they work from the popup and don't need the loop button
const VOLUME_MEMORY_PREFIX = 'looptube:volume:';
const AB_MEMORY_PREFIX = 'looptube:ab:';
const AB_INDEX_KEY = 'looptube:ab:index';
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
        const rate = Math.max(0.25, vid.playbackRate || 1);
        if (remainingSec <= 0.05) {
            vid.currentTime = this.abStart;
            return;
        }
        const delayMs = Math.max(10, (remainingSec / rate) * 1000);
        this.abTimer = setTimeout(() => {
            this.abTimer = null;
            if (!vid || !vid.isConnected || isAdShowing()) return;
            if (this.abStart !== null && this.abEnd !== null && vid.currentTime >= this.abEnd - 0.05) {
                vid.currentTime = this.abStart;
            }
            this.scheduleAB(vid);
        }, delayMs);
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
                vid.currentTime = this.abStart;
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
                if (vid.currentTime >= this.abEnd || vid.currentTime < this.abStart - 1) {
                    vid.currentTime = this.abStart;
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
        this.abRemembered = Boolean(on) && this.abStart !== null && this.abEnd !== null;
        const key = AB_MEMORY_PREFIX + id;
        try {
            let index = JSON.parse(localStorage.getItem(AB_INDEX_KEY) || '[]').filter((item) => item !== id);
            if (on && this.abStart !== null && this.abEnd !== null) {
                localStorage.setItem(key, JSON.stringify([this.abStart, this.abEnd]));
                index.push(id);
                while (index.length > MAX_SAVED_LOOPS) {
                    localStorage.removeItem(AB_MEMORY_PREFIX + index.shift());
                }
            } else {
                this.abRemembered = false;
                localStorage.removeItem(key);
            }
            localStorage.setItem(AB_INDEX_KEY, JSON.stringify(index));
        } catch (_) { /* quota or private mode */ }
    },

    restoreABMemory(id, vid) {
        try {
            const raw = localStorage.getItem(AB_MEMORY_PREFIX + id);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === 'number' && typeof parsed[1] === 'number') {
                this.abStart = parsed[0];
                this.abEnd = parsed[1];
                this.abRemembered = true;
                if (vid) this.bindAB(vid);
            }
        } catch (_) { /* ignore bad stored data */ }
    },

    applySavedSpeed() {
        const vid = this.speedVideo || this.video();
        if (!vid || isAdShowing() || this.ignoringRateChange) return;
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
            if (isAdShowing() || this.ignoringRateChange) return;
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
        if (restoreLoop !== false && this.sleepClearedLoop && typeof setLoop === 'function') {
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

    setSleep(minutes) {
        this.clearSleepListeners();
        this.sleepEndsAt = 0;
        this.sleepMinutes = 0;
        const m = Number(minutes);
        if (!m || (m < 0 && m !== -1)) return;

        this.sleepMinutes = m;

        if (m === -1) {
            this.sleepEndsAt = -1;
            const vid = this.video();
            if (!vid) return;
            if (vid.loop && typeof setLoop === 'function') {
                this.sleepClearedLoop = true;
                setLoop(false, false);
            }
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
        const key = VOLUME_MEMORY_PREFIX + id;
        if (on) {
            this.volumeRemembered = true;
            await api.storage.local.set({ [key]: state.volumeLevel });
        } else {
            this.volumeRemembered = false;
            await api.storage.local.remove(key);
        }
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
        if (!id) {
            if (this.volumeVideoId) {
                this.volumeVideoId = '';
                this.volumeRemembered = false;
                this.resetAB();
                const data = await storageGet({ [VOLUME_KEY]: 100 });
                if (this.currentVideoId()) return;
                state.volumeLevel = parseInt(data[VOLUME_KEY], 10);
                applyVolumeBoost();
            }
            return;
        }
        if (id === this.volumeVideoId) return;

        this.volumeVideoId = id;
        this.resetAB();
        this.restoreABMemory(id, vid);

        const key = VOLUME_MEMORY_PREFIX + id;
        const data = await storageGet({ [key]: null, [VOLUME_KEY]: 100 });
        if (this.currentVideoId() !== id) return;
        this.volumeRemembered = data[key] !== null && data[key] !== undefined;
        state.volumeLevel = parseInt(this.volumeRemembered ? data[key] : data[VOLUME_KEY], 10);
        applyVolumeBoost();
    },

    // Kept as an alias so any older caller still works.
    applyVideoVolume() {
        return this.applyVideoState();
    },

    async status() {
        const vid = this.video();
        const id = this.currentVideoId();
        const key = VOLUME_MEMORY_PREFIX + id;
        const data = id ? await storageGet({ [key]: null }) : {};
        this.volumeRemembered = Boolean(id && data[key] !== null && data[key] !== undefined);
        return {
            ok: true,
            hasVideo: Boolean(vid),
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
    // with the loop button off watchVideo() isn't running, so attach the boost to new videos here
    if (!state.enabled) setTimeout(applyVolumeBoost, 500);
}

window.addEventListener('yt-navigate-finish', onExtrasNavigation);
window.addEventListener('state-navigateend', onExtrasNavigation);
window.addEventListener('yt-page-data-updated', onExtrasNavigation);
onExtrasNavigation();
