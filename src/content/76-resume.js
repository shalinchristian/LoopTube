// resume playback: on by default, only an off switch in the popup. remembers where you
// stopped in each video (in the shared per-video record) and jumps back there next time.
// no interval: it saves on pause, when the page is really hidden, and at most every 5s
// while playing
const RESUME_SAVE_EVERY_MS = 5000;
const RESUME_MIN_DURATION = 60; // shorter videos aren't worth resuming
const RESUME_END_MARGIN = 15; // the last 15s count as finished
const RESUME_MIN_POSITION = 5; // nothing to resume in the first seconds
const RESUME_ALREADY_PLAYING = 2; // youtube (or the user) already moved it, leave it
const RESUME_RELOAD_WINDOW_MS = 5000;
// right after a switch the reused mobile <video> can still report the last video
// (youtube pauses it as it switches), so nothing is saved in the first moment
const RESUME_SETTLE_MS = 1500;

const resume = {
    started: false, // set once the saved setting has been read
    video: null,
    handlers: null,
    docHandler: null,
    id: '', // the video id we're tracking
    href: '',
    idChangedAt: 0,
    loadedId: '', // its record has been read
    checkedId: '', // its restore check finished, saving is allowed from here
    checkedAt: 0,
    reloadRetried: false,
    lastSaveAt: 0,
    lastSavedAt: -1, // position last written, to skip writes that change nothing
    knownSrc: '', // the source we last finished a check on, the previous video's
    sourceSeen: false, // a load started after the id changed, so the new source is in the element

    setEnabled(on) {
        state.resumeEnabled = on !== false;
        this.started = true;
        if (state.resumeEnabled) {
            this.sync();
        } else {
            this.detach();
            this.reset('');
        }
    },

    isShorts() {
        return location.pathname.startsWith('/shorts/');
    },

    // a link to a time (?t=, &t=, #t=, start=) always wins over a saved position
    hasTimeInUrl() {
        try {
            const url = new URL(location.href);
            if (url.searchParams.has('t') || url.searchParams.has('start')) return true;
            return /(^#|[#&?])(t|start)=/.test(url.hash);
        } catch {
            return false;
        }
    },

    reset(id) {
        this.id = id;
        this.href = location.href;
        this.idChangedAt = Date.now();
        this.loadedId = '';
        this.checkedId = '';
        this.checkedAt = 0;
        this.reloadRetried = false;
        this.lastSaveAt = 0;
        this.lastSavedAt = -1;
        this.sourceSeen = false;
    },

    // called on navigation and when the loop button code picks up a video
    sync() {
        if (!this.started || !state.resumeEnabled) return;
        const vid = extras.video();
        if (vid !== this.video) this.attach(vid);
        const id = extras.currentVideoId();
        if (id !== this.id) this.onIdChange(id);
        else this.href = location.href;
    },

    onIdChange(id) {
        this.reset(id);
        if (!id) return;
        videoStore.load(id).then(() => {
            if (this.id !== id || !state.resumeEnabled) return;
            this.loadedId = id;
            // on mobile the same <video> is reused and may not fire loadedmetadata again,
            // so the id change itself is a restore path. tryRestore waits if there's no metadata yet
            this.tryRestore();
        });
    },

    attach(vid) {
        this.detachVideo();
        if (!vid) return;
        this.handlers = {
            loadedmetadata: () => { this.sourceSeen = true; this.tryRestore(); },
            loadstart: () => this.onLoadStart(),
            pause: () => this.save(),
            ended: () => this.onEnded(),
            timeupdate: () => this.onTimeUpdate()
        };
        for (const [evt, fn] of Object.entries(this.handlers)) vid.addEventListener(evt, fn);
        this.video = vid;
        if (!this.docHandler) {
            this.docHandler = (e) => {
                // with background play on, document.hidden is faked, the page script
                // sends 'looptube-visibility' with the real value
                if (bgPlay.realHidden(e)) this.save();
            };
            document.addEventListener('visibilitychange', this.docHandler, true);
            document.addEventListener('looptube-visibility', this.docHandler, true);
        }
    },

    detachVideo() {
        if (this.video && this.handlers) {
            for (const [evt, fn] of Object.entries(this.handlers)) this.video.removeEventListener(evt, fn);
        }
        this.video = null;
        this.handlers = null;
    },

    detach() {
        this.detachVideo();
        if (this.docHandler) {
            document.removeEventListener('visibilitychange', this.docHandler, true);
            document.removeEventListener('looptube-visibility', this.docHandler, true);
            this.docHandler = null;
        }
    },

    // the check is done for this id, from now on its position can be saved
    finishCheck() {
        if (this.video && this.video.currentSrc) this.knownSrc = this.video.currentSrc;
        this.checkedId = this.id;
        this.checkedAt = Date.now();
        this.lastSaveAt = Date.now();
    },

    // a reused mobile <video> keeps the last video's duration and readyState until the new
    // stream loads, so nothing is judged or saved before the new source is in the element:
    // a load started after the id changed, or the source differs from the last checked one.
    // if currentSrc is still the last checked source, the new video has not loaded — do not
    // fall back on the settle timer (a slow storage read can resolve after 1.5s).
    // fallback only when we have no source to compare (empty currentSrc).
    sourceConfirmed(vid) {
        if (this.sourceSeen) return true;
        if (vid.currentSrc && vid.currentSrc !== this.knownSrc) return true;
        if (vid.currentSrc && vid.currentSrc === this.knownSrc) return false;
        return Date.now() - this.idChangedAt >= RESUME_SETTLE_MS;
    },

    tryRestore() {
        const id = this.id;
        const vid = this.video;
        if (!id || !vid || this.loadedId !== id || this.checkedId === id) return;
        if (!state.resumeEnabled) return;
        // still the old source: loadstart / loadedmetadata / timeupdate come back here
        if (!this.sourceConfirmed(vid)) return;
        // no metadata yet: duration is unknown, loadedmetadata (or timeupdate) comes back here
        if (vid.readyState < 1) return;
        // an ad is playing first: wait for the video itself
        if (isAdShowing()) return;
        if (extras.currentVideoId() !== id) return;

        const rec = videoStore.peek(id);
        const at = rec && rec.resumeAt;
        const dur = vid.duration;
        if (!at || this.isShorts() || this.hasTimeInUrl()) return this.finishCheck();
        if (!Number.isFinite(dur) || dur < RESUME_MIN_DURATION) return this.finishCheck();
        if (at >= dur - RESUME_END_MARGIN) {
            // watched to the end last time, start over
            this.finishCheck();
            videoStore.update(id, { resumeAt: null });
            return;
        }
        if (vid.currentTime > RESUME_ALREADY_PLAYING) return this.finishCheck();
        vid.currentTime = at;
        this.lastSavedAt = at;
        this.finishCheck();
    },

    // right after an id change on mobile the reused <video> can still hold the last video.
    // if a new source starts loading just after we checked, check once more on its metadata
    onLoadStart() {
        this.sourceSeen = true;
        if (!this.id) return;
        // check not finished yet: the settle fallback may have been skipped while
        // currentSrc was still the old source, so retry now that a load has started
        if (this.checkedId !== this.id) {
            this.tryRestore();
            return;
        }
        if (this.reloadRetried) return;
        if (Date.now() - this.checkedAt > RESUME_RELOAD_WINDOW_MS) return;
        this.reloadRetried = true;
        this.checkedId = '';
    },

    onTimeUpdate() {
        if (this.href !== location.href) {
            this.sync();
            return;
        }
        if (this.checkedId !== this.id) {
            // still waiting (no metadata, or an ad) and nothing is saved meanwhile
            this.tryRestore();
            return;
        }
        if (Date.now() - this.lastSaveAt < RESUME_SAVE_EVERY_MS) return;
        this.save();
    },

    // shared checks: the right video, its restore check done, a real video playing
    canSave() {
        const vid = this.video;
        if (!state.resumeEnabled || !vid || !this.id || this.checkedId !== this.id) return false;
        if (extras.currentVideoId() !== this.id || this.isShorts() || isAdShowing()) return false;
        if (Date.now() - this.idChangedAt < RESUME_SETTLE_MS) return false;
        const dur = vid.duration;
        return Number.isFinite(dur) && dur >= RESUME_MIN_DURATION;
    },

    save() {
        if (!this.canSave()) return;
        this.lastSaveAt = Date.now();
        const vid = this.video;
        const pos = vid.currentTime;
        if (pos >= vid.duration - RESUME_END_MARGIN) {
            this.clear();
            return;
        }
        // near the start there's nothing to resume. not cleared either: a reused <video>
        // starting the next video must not wipe this one's saved spot
        if (pos < RESUME_MIN_POSITION) return;
        const at = Math.floor(pos);
        if (at === this.lastSavedAt) return;
        this.lastSavedAt = at;
        videoStore.update(this.id, { resumeAt: at });
    },

    clear() {
        const rec = videoStore.peek(this.id);
        this.lastSavedAt = -1;
        if (rec && rec.resumeAt !== undefined) videoStore.update(this.id, { resumeAt: null });
    },

    onEnded() {
        if (!this.id || extras.currentVideoId() !== this.id || isAdShowing()) return;
        this.clear();
    }
};

// its own navigation hooks (extras' run before this file is loaded). sync() does nothing
// until 80-main has read the setting
const resumeOnNav = () => resume.sync();
window.addEventListener('yt-navigate-finish', resumeOnNav);
window.addEventListener('state-navigateend', resumeOnNav);
window.addEventListener('yt-page-data-updated', resumeOnNav);
