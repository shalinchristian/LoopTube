// volume boost using Web Audio. it's only set up once you go above 100%,
// so normal playback doesn't go through an AudioContext at all
let activePipeline = null;

// soft limit after the compressor. straight up to 0.85, then it curves towards 0.99,
// so the sound never goes past full volume and never clips. the input is halved first
// so the curve can handle peaks up to 2x
const CEILING_RANGE = 2;
let ceilingCurve = null;
function getCeilingCurve() {
    if (ceilingCurve) return ceilingCurve;
    const n = 8193, knee = 0.85, top = 0.99;
    ceilingCurve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const x = (i / (n - 1) * 2 - 1) * CEILING_RANGE, a = Math.abs(x);
        const y = a <= knee ? a : knee + (top - knee) * Math.tanh((a - knee) / (top - knee));
        ceilingCurve[i] = Math.sign(x) * y;
    }
    return ceilingCurve;
}

function buildPipeline(vid) {
    const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
    const ctx = new AudioContextClass();
    const source = ctx.createMediaElementSource(vid);
    const gainNode = ctx.createGain();
    const compressor = ctx.createDynamicsCompressor();
    const ceilingIn = ctx.createGain();
    const ceiling = ctx.createWaveShaper();
    ceiling.oversample = '2x';

    // gain first, then the compressor and the soft limit, so loud peaks get caught before clipping
    source.connect(gainNode);
    gainNode.connect(compressor);
    compressor.connect(ceilingIn);
    ceilingIn.connect(ceiling);
    ceiling.connect(ctx.destination);

    return { ctx, source, compressor, gainNode, ceilingIn, ceiling, video: vid };
}

// at 100% it's all neutral: gain 1, compressor does nothing, no limit
function setPipelineNeutral(p) {
    p.gainNode.gain.value = 1;
    p.compressor.threshold.value = 0;
    p.compressor.ratio.value = 1;
    p.compressor.knee.value = 0;
    p.ceilingIn.gain.value = 1;
    p.ceiling.curve = null;
}

// pipelines of old <video>s that are still in the page (shorts, miniplayer). they're
// suspended, not closed: a closed context can't be reopened, and createMediaElementSource
// can't be called a second time on that element if we come back to it
const parkedPipelines = new Set();

function parkPipeline(p) {
    setPipelineNeutral(p);
    if (p.ctx.state === 'running') p.ctx.suspend().catch(() => {});
    // the element's sound goes through this context now, so if youtube plays it again
    // before we pick it up, wake the context so it isn't silent
    if (!p.wake) {
        p.wake = () => {
            if (p.ctx.state === 'suspended') p.ctx.resume().catch(() => {});
        };
        p.video.addEventListener('play', p.wake);
    }
    parkedPipelines.add(p);
}

function unparkPipeline(p) {
    if (p.wake) {
        p.video.removeEventListener('play', p.wake);
        p.wake = null;
    }
    parkedPipelines.delete(p);
}

function closePipeline(p) {
    unparkPipeline(p);
    p.ctx.close().catch(() => {});
    if (p.video && p.video._audioPipeline === p) p.video._audioPipeline = null;
}

// youtube sometimes swaps the <video>. a removed one gets its context closed, one that's
// still in the page is parked. the same element on a new video id keeps its pipeline
function closeStalePipeline(vid) {
    for (const p of parkedPipelines) {
        if (p.video !== vid && !p.video.isConnected) closePipeline(p);
    }
    if (activePipeline && activePipeline.video !== vid) {
        if (activePipeline.video.isConnected) parkPipeline(activePipeline);
        else closePipeline(activePipeline);
        activePipeline = null;
    }
}

function applyVolumeBoost() {
    const vid = getVideo();
    if (!vid) return;

    closeStalePipeline(vid);

    const multiplier = state.volumeLevel / 100;

    // a media element can only be hooked into Web Audio once, so we keep the pipeline
    // and just set it back to normal when the boost is turned down
    if (!vid._audioPipeline) {
        if (multiplier <= 1) return;
        try {
            vid._audioPipeline = buildPipeline(vid);
        } catch (e) {
            console.error('LoopTube: volume boost failed to start:', e);
            return;
        }
    }

    const p = vid._audioPipeline;
    // coming back to a <video> we already hooked up: reuse its pipeline
    unparkPipeline(p);
    activePipeline = p;

    if (multiplier > 1) {
        p.gainNode.gain.value = multiplier;
        // tuned by testing with loud audio (a sine wave and heavy music). 150/200/350% ends up
        // about 1.6-2 dB louder for the sine and 2.6-4.8 dB for music, and nothing goes over 0.99.
        // the compressor's makeup gain does some of the work
        p.compressor.threshold.value = -1;
        p.compressor.knee.value = 6;
        p.compressor.ratio.value = 12;
        p.compressor.attack.value = 0.003;
        p.compressor.release.value = 0.1;
        p.ceilingIn.gain.value = 1 / CEILING_RANGE;
        p.ceiling.curve = getCeilingCurve();
    } else {
        setPipelineNeutral(p);
    }

    // never suspend here, even at 100%: the element's sound always goes through this context
    if (p.ctx.state === 'suspended') {
        p.ctx.resume().catch(() => {});
    }
}

function resumeVolumePipeline() {
    const p = activePipeline;
    if (p && p.ctx.state === 'suspended') p.ctx.resume().catch(() => {});
}

function suspendVolumePipeline() {
    const p = activePipeline;
    if (p && p.ctx.state === 'running') p.ctx.suspend().catch(() => {});
}

