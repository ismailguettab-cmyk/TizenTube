// Fast-forwards ads that adblock.js could not remove (ads stitched into the stream, see the
// comment there). While the player shows an ad: mute, play at 16x, press "Skip" when it
// appears, and jump to the end of client-side ads. Everything is restored after the ad.
import { configRead } from '../config.js';
import { dlog } from './playbackDiagnostics.js';

let inAd = false;
let saved = null;

function isAdShowing(player) {
    return !!player && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'));
}

function clickSkip() {
    const btn = document.querySelector('ytlr-skip-button-renderer, ytlr-skip-ad-renderer, [idomkey="skip_button"], .ytp-ad-skip-button, .ytp-skip-ad-button');
    if (btn) {
        try { btn.click(); } catch (e) { }
        try { btn.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, which: 13, bubbles: true })); } catch (e) { }
    }
}

function tick() {
    if (!configRead('enableAdBlock')) return;
    const player = document.querySelector('.html5-video-player');
    const video = document.querySelector('video');
    if (!video) return;
    const ad = isAdShowing(player);

    if (ad) {
        if (!inAd) {
            inAd = true;
            saved = { muted: video.muted, rate: video.playbackRate };
            dlog('ad:start', { ct: video.currentTime, dur: video.duration });
        }
        video.muted = true;
        if (video.playbackRate !== 16) {
            try { video.playbackRate = 16; } catch (e) { }
        }
        if (video.paused) video.play && video.play().catch(() => { });
        // Client-side ad (its own media, short duration): jump straight to its end.
        if (player && player.classList.contains('ad-interrupting') && isFinite(video.duration) && video.duration > 0 && video.duration < 180 && video.currentTime < video.duration - 0.5) {
            try { video.currentTime = video.duration - 0.1; } catch (e) { }
        }
        clickSkip();
    } else if (inAd) {
        inAd = false;
        dlog('ad:end', { ct: video.currentTime });
        if (saved) {
            video.muted = saved.muted;
            video.playbackRate = saved.rate === 16 ? 1 : saved.rate;
        }
        saved = null;
    }
}

setInterval(tick, 250);
