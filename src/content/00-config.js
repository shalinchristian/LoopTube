const api = globalThis.browser || chrome;
const usingBrowserApi = typeof globalThis.browser !== 'undefined';

const BUTTON_ID = 'looptube-btn';
const ENABLED_KEY = 'looptubeEnabled';
const BG_PLAY_KEY = 'looptubeBgPlay';
const SPEED_KEY = 'looptubeSpeed';
const RESUME_KEY = 'looptubeResume';
const MOBILE_ACTIVATION_DEDUPE_MS = 350;
const isMobile = location.hostname.includes('m.youtube.com');
const VOLUME_KEY = 'looptubeVolume';
// every per-video setting (loop, A-B, volume, resume time) lives in one record per video
// in browser.storage.local, and all of them share one list of the last 200 videos
const VIDEO_RECORD_PREFIX = 'looptube:v:';
const VIDEO_INDEX_KEY = 'looptube:videoIndex';
const MIGRATION_KEY = 'looptube:migrated148';
// where 1.4.7 and older kept them. only read once, by the migration
const LEGACY_LOOP_PREFIX = 'looptube:video:';
const LEGACY_LOOP_INDEX_KEY = 'looptube:index';
const LEGACY_AB_PREFIX = 'looptube:ab:';
const LEGACY_AB_INDEX_KEY = 'looptube:ab:index';
const LEGACY_VOLUME_PREFIX = 'looptube:volume:';
const MAX_SAVED_LOOPS = 200;
const LOOP_SWITCH_WINDOW_MS = 1500;
const LOOP_RESTORE_EVENTS = ['loadstart', 'loadedmetadata', 'loadeddata', 'playing'];
const SAW_AD_KEY = 'adSeen'; // only suggest uBlock Origin to people who actually get ads
const state = {
    enabled: true,
    bgPlayEnabled: true, // persisted setting; stays on even if the loop button is off
    resumeEnabled: true,
    volumeLevel: 100,
    globalVolume: 100, // the normal level, used when a video has no remembered volume
    speed: 1,
    speedReady: false, // true once the saved speed is read, so the default 1 is never applied or saved
    player: null,
    video: null,
    controls: null,
    videoId: '',
    wasAdShowing: false,
    sawAdSaved: false,
    ignoringLoopChange: false,
    suppressLoopSaveUntil: 0,
    switchedAt: 0,
    loopRestoreVideo: null,
    loopRestoreHandler: null,
    scheduled: false,
    runTimer: null,
    started: false,
    observedTargets: [],
    domObserver: null,
    playerPollTimer: null,
    videoObserver: null,
    adObserver: null,
    retryTimeout: null,
    fullscreenHandler: null,
    mobileInputHandlersInstalled: false,
    lastMobileActivation: 0
};

function storageGet(defaults) {
    if (usingBrowserApi) {
        return api.storage.local.get(defaults);
    }
    return new Promise((res) => {
        api.storage.local.get(defaults, res);
    });
}

// the saved settings, read once. the normal volume is kept in state.globalVolume
let settingsRead = null;
function loadSettings() {
    if (!settingsRead) {
        settingsRead = storageGet({ [ENABLED_KEY]: true, [BG_PLAY_KEY]: true, [VOLUME_KEY]: 100, [SPEED_KEY]: 1, [RESUME_KEY]: true })
            .then((data) => {
                const vol = parseInt(data[VOLUME_KEY], 10);
                state.globalVolume = vol >= 100 && vol <= 350 ? vol : 100;
                return data;
            });
    }
    return settingsRead;
}
