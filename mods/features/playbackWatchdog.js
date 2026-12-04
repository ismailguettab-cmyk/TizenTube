// Lecteur bloqué après une mise en veille de la TV (Salon, 01/12/2026) : écran noir, barre grisée,
// readyState 1 alors que les données sont là, même en 1080p. Recharger la page ne répare pas ;
// redémarrer le PROCESSUS de l'app, si. Ce chien de garde détecte le blocage et redémarre l'app
// via le service (/tizentube/relaunch) en reprenant la vidéo au même endroit (v=<id>&t=<s>).
import { dlog } from './playbackDiagnostics.js';
import { seekVideo } from '../utils/seek.js';

const STUCK_MS = 15000;          // pas d'image pendant 15 s alors que les données sont là
const MIN_GAP_MS = 3 * 60000;    // au plus un redémarrage toutes les 3 min (évite une boucle)
const KEY = 'tt-watchdog-last';

let last = null;
// A seek outside the buffer that the YouTube player never heard of (direct currentTime write)
// waits forever: no media gets requested. After 10 s, re-send the same seek through the player.
const SEEK_STUCK_MS = 10000;
let seekStuck = null;

function covered(v) {
    const t = v.currentTime;
    try { for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= t + 0.5 && v.buffered.end(i) > t + 1) return true; } catch (e) { }
    return false;
}

function frames(v) {
    try { return v.getVideoPlaybackQuality().totalVideoFrames; } catch (e) { return -1; }
}

function relaunch(v) {
    let lastAt = 0;
    try { lastAt = +localStorage.getItem(KEY) || 0; } catch (e) { }
    if (Date.now() - lastAt < MIN_GAP_MS) { dlog('watchdog:skip', { lastAt }); return; }
    try { localStorage.setItem(KEY, String(Date.now())); } catch (e) { }
    let vid = null;
    try { vid = document.querySelector('.html5-video-player').getVideoData().video_id; } catch (e) { }
    const args = vid ? `v=${encodeURIComponent(vid)}&t=${Math.floor(v.currentTime)}` : '';
    dlog('watchdog:relaunch', { vid, t: v.currentTime });
    const xhr = new XMLHttpRequest();
    xhr.open('POST', 'http://localhost:8100/tizentube/relaunch?' + args, true);
    xhr.onloadend = () => setTimeout(() => history.back(), 1200); // laisse partir le journal
    xhr.send();
}

setInterval(() => {
    const v = document.querySelector('video');
    if (v && v.src && v.seeking && !covered(v)) {
        const now = Date.now();
        if (!seekStuck || seekStuck.src !== v.src || Math.abs(seekStuck.ct - v.currentTime) > 0.5) {
            seekStuck = { src: v.src, ct: v.currentTime, since: now, retried: false };
        } else if (!seekStuck.retried && now - seekStuck.since > SEEK_STUCK_MS) {
            seekStuck.retried = true;
            dlog('watchdog:seekStuck', { ct: v.currentTime, rs: v.readyState });
            seekVideo(v.currentTime);
        }
    } else seekStuck = null;
    if (!v || !v.src || v.paused || v.ended || v.seeking && !covered(v)) { last = null; return; }
    const now = Date.now();
    const f = frames(v);
    if (!last || last.src !== v.src) { last = { src: v.src, ct: v.currentTime, f, since: now }; return; }
    const progressed = f > last.f || (f < 0 && v.currentTime !== last.ct);
    if (progressed || !covered(v)) { last = { src: v.src, ct: v.currentTime, f, since: now }; return; }
    if (now - last.since > STUCK_MS) {
        dlog('watchdog:stuck', { ct: v.currentTime, rs: v.readyState, f });
        last = null;
        relaunch(v);
    }
}, 2000);
