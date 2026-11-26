const api = globalThis.browser || chrome;
const usingBrowserApi = typeof globalThis.browser !== 'undefined';

const BUTTON_ID = 'looptube-btn';
const ENABLED_KEY = 'looptubeEnabled';
const BG_PLAY_KEY = 'looptubeBgPlay';
const SPEED_KEY = 'looptubeSpeed';
const VIDEO_KEY_PREFIX = 'looptube:video:';
const MOBILE_ACTIVATION_DEDUPE_MS = 350;
const isMobile = location.hostname.includes('m.youtube.com');
const VOLUME_KEY = 'looptubeVolume';
const LOOP_INDEX_KEY = 'looptube:index';
const MAX_SAVED_LOOPS = 200;
const LOOP_SWITCH_WINDOW_MS = 1500;
const LOOP_RESTORE_EVENTS = ['loadstart', 'loadedmetadata', 'loadeddata', 'playing'];
const SAW_AD_KEY = 'adSeen'; // only suggest uBlock Origin to people who actually get ads
const state = {
    enabled: true,
    bgPlayEnabled: true, // persisted setting; stays on even if the loop button is off
    volumeLevel: 100,
    speed: 1,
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
    observedTarget: null,
    domObserver: null,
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
