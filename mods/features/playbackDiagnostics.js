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

window.addEventListener('error', (e) => dlog('window:error', { msg: e.message, src: e.filename, line: e.lineno }));

setInterval(() => {
    const vids = document.querySelectorAll('video');
    for (let i = 0; i < vids.length; i++) watch(vids[i]);
    // Heartbeat while a video is supposed to play: shows a frozen currentTime.
    for (let i = 0; i < vids.length; i++) {
        const v = vids[i];
        if (v.src && !v.paused) dlog('video:tick', videoState(v));
    }
}, 5000);
