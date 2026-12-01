// Sends <video> / MediaSource events to the service (/tizentube/dbg/log) so a frozen player
// can be diagnosed from the PC: curl http://127.0.0.1:18100/tizentube/dbg/logs
const queue = [];
let timer = null;

function flush() {
    timer = null;
    if (!queue.length) return;
    const body = JSON.stringify(queue.splice(0, queue.length));
    try {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', 'http://localhost:8100/tizentube/dbg/log', true);
        xhr.send(body);
    } catch (e) { }
}

export function dlog(type, data) {
    queue.push({ t: Date.now(), type, data });
    if (!timer) timer = setTimeout(flush, 1000);
}

function ranges(r) {
    const out = [];
    try { for (let i = 0; i < r.length; i++) out.push([+r.start(i).toFixed(1), +r.end(i).toFixed(1)]); } catch (e) { }
    return out;
}

function videoState(v) {
    return {
        ct: +v.currentTime.toFixed(2), dur: +(v.duration || 0).toFixed(1), rs: v.readyState, ns: v.networkState,
        paused: v.paused, buf: ranges(v.buffered), err: v.error && v.error.code, src: (v.src || '').slice(0, 40)
    };
}

const watched = new WeakSet();
function watch(v) {
    if (watched.has(v)) return;
    watched.add(v);
    ['loadstart', 'waiting', 'stalled', 'playing', 'pause', 'seeking', 'seeked', 'ended', 'error', 'emptied', 'abort'].forEach(ev => {
        v.addEventListener(ev, () => dlog('video:' + ev, videoState(v)));
    });
}

// SourceBuffer errors (QuotaExceeded, append in wrong state...) are a classic cause of stalls.
if (window.SourceBuffer) {
    const origAppend = SourceBuffer.prototype.appendBuffer;
    SourceBuffer.prototype.appendBuffer = function (data) {
        try {
            return origAppend.apply(this, arguments);
        } catch (e) {
            dlog('sb:appendError', { name: e.name, msg: e.message, len: data && data.byteLength, buf: ranges(this.buffered) });
            throw e;
        }
    };
}
if (window.MediaSource) {
    const origEnd = MediaSource.prototype.endOfStream;
    MediaSource.prototype.endOfStream = function (err) {
        dlog('ms:endOfStream', { err: err || null });
        return origEnd.apply(this, arguments);
    };
}

// Which codecs does the player probe, and what does the TV answer? (one entry per distinct query)
const probed = {};
function hookSupport(obj, name, tag) {
    if (!obj || !obj[name]) return;
    const orig = obj[name];
    obj[name] = function (type) {
        const r = orig.apply(this, arguments);
        if (!(type in probed)) { probed[type] = r; dlog(tag, { type, r }); }
        return r;
    };
}
if (window.MediaSource) {
    hookSupport(MediaSource, 'isTypeSupported', 'ms:isTypeSupported');
    const origAdd = MediaSource.prototype.addSourceBuffer;
    MediaSource.prototype.addSourceBuffer = function (type) {
        dlog('ms:addSourceBuffer', { type });
        try {
            const sb = origAdd.apply(this, arguments);
            sb.addEventListener('error', () => dlog('sb:error', { type }));
            return sb;
        } catch (e) {
            dlog('ms:addSourceBufferError', { type, name: e.name, msg: e.message });
            throw e;
        }
    };
}
if (window.HTMLMediaElement) hookSupport(HTMLMediaElement.prototype, 'canPlayType', 'canPlayType');

function playerInfo() {
    const p = document.querySelector('.html5-video-player');
    const v = document.querySelector('video');
    const o = {};
    try { o.res = v && (v.videoWidth + 'x' + v.videoHeight); } catch (e) { }
    try { const s = p.getStatsForNerds(); o.nerds = { codecs: s.codecs, resolution: s.resolution, fmt: s.optimal_format || s.current_format, buf: s.buffer_health_seconds, dropped: s.dropped_frames }; } catch (e) { }
    try { o.quality = p.getPlaybackQuality(); } catch (e) { }
    try { o.vid = p.getVideoData().video_id; } catch (e) { }
    try { if (v && v.getVideoPlaybackQuality) { const q = v.getVideoPlaybackQuality(); o.frames = [q.totalVideoFrames, q.droppedVideoFrames]; } } catch (e) { }
    return o;
}
window.__ttPlayerInfo = playerInfo;

// TV standby / app sent to background: the 4K failures of 01/12/2026 all came right after one.
['visibilitychange', 'webkitvisibilitychange'].forEach(ev => document.addEventListener(ev, () =>
    dlog('page:' + ev, { hidden: document.hidden, state: document.visibilityState, videos: document.querySelectorAll('video').length })));
window.addEventListener('pageshow', (e) => dlog('page:pageshow', { persisted: e.persisted }));
window.addEventListener('pagehide', () => dlog('page:pagehide', {}));
(function () {
    const o = { href: location.href.slice(0, 120), ref: document.referrer.slice(0, 120), tizen: typeof window.tizen, webapis: typeof window.webapis };
    try { o.app = window.tizen && tizen.application && tizen.application.getCurrentApplication().appInfo.id; } catch (e) { o.appErr = String(e && e.message || e).slice(0, 120); }
    dlog('page:load', o);
})();



window.addEventListener('error',(e) => dlog('window:error', { msg: e.message, src: e.filename, line: e.lineno }));

setInterval(() => {
    const vids = document.querySelectorAll('video');
    for (let i = 0; i < vids.length; i++) watch(vids[i]);
    // Heartbeat while a video is supposed to play: shows a frozen currentTime.
    for (let i = 0; i < vids.length; i++) {
        const v = vids[i];
        if (v.src && !v.paused) { const s = videoState(v); s.info = playerInfo(); s.nvid = vids.length; dlog('video:tick', s); }
    }
}, 5000);
