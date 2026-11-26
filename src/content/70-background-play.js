const bgPlay = {
    inited: false,
    closing: false,
    eventsBound: false,
    attachedVideo: null,
    videoPlayHandler: null,

    init() {
        this.syncState();
        if (this.inited) return;
        this.inited = true;

        this.bindEvents();

        // like Brave, background play only works for a locked screen or switching apps.
        // if firefox closes the page (quit, tab closed, app swiped away) pagehide/freeze
        // fire and playback stops instead of coming back
        this.boundPageClose = () => this.handlePageClose();
        this.boundPageShow = () => this.handlePageShow();
        window.addEventListener('pagehide', this.boundPageClose, true);
        document.addEventListener('freeze', this.boundPageClose, true);
        window.addEventListener('pageshow', this.boundPageShow, true);
    },

    setEnabled(val) {
        state.bgPlayEnabled = val !== false;
        this.syncState();
        if (!isMobile) return;
        if (state.bgPlayEnabled) {
            this.init();
            const vid = this.attachedVideo || state.video || getVideo();
            if (vid) this.attachVideoListeners(vid);
            if (typeof resumeVolumePipeline === 'function') resumeVolumePipeline();
        } else {
            this.stop();
        }
    },

    handlePageClose() {
        this.closing = true;
        const video = this.attachedVideo || state.video || getVideo();
        if (video && !video.paused) video.pause();
        if (typeof suspendVolumePipeline === 'function') suspendVolumePipeline();
    },

    handlePageShow() {
        this.closing = false;
        if (state.bgPlayEnabled && typeof resumeVolumePipeline === 'function') resumeVolumePipeline();
    },

    syncState() {
        // pass the enabled state to the page script through dataset
        document.documentElement.dataset.bgPlay = String(state.bgPlayEnabled);
    },
    realHidden(e) {
        if (e && e.type === 'looptube-visibility' && e.detail && typeof e.detail.hidden === 'boolean') {
            return e.detail.hidden;
        }
        return document.hidden;
    },
    attachVideoListeners(video) {
        if (!video || this.attachedVideo === video) return;

        this.detachVideoListeners();

        this.videoPlayHandler = () => {
            this.closing = false;
            if (typeof resumeVolumePipeline === 'function') resumeVolumePipeline();
        };

        video.addEventListener('play', this.videoPlayHandler);
        this.attachedVideo = video;
    },
    detachVideoListeners() {
        if (this.attachedVideo && this.videoPlayHandler) {
            this.attachedVideo.removeEventListener('play', this.videoPlayHandler);
        }

        this.attachedVideo = null;
        this.videoPlayHandler = null;
    },
    handleEvent(e) {
        // don't touch blur on elements (search box, comments), only page level events while playing
        if (e.target !== window && e.target !== document) return;
        const video = this.attachedVideo || state.video || getVideo();
        if (!video || video.paused) return;
        if (state.bgPlayEnabled && e.isTrusted) {
            e.stopImmediatePropagation();
            e.stopPropagation();
        }
    },

    bindEvents() {
        if (this.eventsBound) return;
        const evts = ['visibilitychange', 'webkitvisibilitychange', 'blur'];

        // bind once so we can remove the same functions later
        this.boundHandleEvent = this.handleEvent.bind(this);
        this.boundVisibilitySync = (e) => {
            if (!this.realHidden(e) && state.bgPlayEnabled && typeof resumeVolumePipeline === 'function') {
                resumeVolumePipeline();
            }
        };

        evts.forEach(evt => {
            document.addEventListener(evt, this.boundVisibilitySync, true);
            window.addEventListener(evt, this.boundVisibilitySync, true);
            document.addEventListener(evt, this.boundHandleEvent, true);
            window.addEventListener(evt, this.boundHandleEvent, true);
        });
        document.addEventListener('looptube-visibility', this.boundVisibilitySync, true);

        this.eventsBound = true;
    },
    unbindEvents() {
        if (!this.eventsBound || !this.boundHandleEvent) return;

        const evts = ['visibilitychange', 'webkitvisibilitychange', 'blur'];

        evts.forEach(evt => {
            if (this.boundVisibilitySync) {
                document.removeEventListener(evt, this.boundVisibilitySync, true);
                window.removeEventListener(evt, this.boundVisibilitySync, true);
            }
            document.removeEventListener(evt, this.boundHandleEvent, true);
            window.removeEventListener(evt, this.boundHandleEvent, true);
        });
        if (this.boundVisibilitySync) {
            document.removeEventListener('looptube-visibility', this.boundVisibilitySync, true);
        }

        this.boundVisibilitySync = null;
        this.boundHandleEvent = null;
        this.eventsBound = false;
    },

    stop() {
        document.documentElement.dataset.bgPlay = 'false';
        this.detachVideoListeners();
        this.unbindEvents();
        if (this.boundPageClose) {
            window.removeEventListener('pagehide', this.boundPageClose, true);
            document.removeEventListener('freeze', this.boundPageClose, true);
            this.boundPageClose = null;
        }
        if (this.boundPageShow) {
            window.removeEventListener('pageshow', this.boundPageShow, true);
            this.boundPageShow = null;
        }
        this.closing = false;
        this.inited = false;
    }
};
