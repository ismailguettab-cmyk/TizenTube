"use strict";

// TizenTube Standalone service

const express = require('express');
const app = express();
const PORT = 8100;
const fetch = require('node-fetch');
const cobaltSetup = require('./utils/cobaltSetup.js');
const startServer = require('./utils/cobaltProxyServer.js');
const URL = require('url');
const path = require('path');
const injector = require('./utils/injector.js');
const headerStripAgent = require('./utils/headerStripAgent.js');
// Userscript built from ../../mods at package time (tools/build.mjs), so the TV runs the
// patched code shipped in the wgt instead of whatever is on jsDelivr.
const localUserScript = require('./utils/userScriptContent.js');
const LOCAL_USERSCRIPT_URL = `http://localhost:${PORT}/tizentube/userScript.js`;

app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, PATCH, DELETE');
    res.setHeader('Access-Control-Allow-Headers', '*');
    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }
    next();
});

app.get('/tizentube/getState', (req, res) => {
    injector.canConnectToDaemon().then(r => {
        res.json(Object.assign({ node: process.version, maxHeaderSize: require('http').maxHeaderSize, relaunchPending: !!relaunch }, r));
    });
});

app.get('/tizentube/userScript.js', (req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(localUserScript);
});

// Largest available thumbnail for a video: maxresdefault does not exist for every video,
// so try the sizes from biggest to smallest and stream the first one found.
const THUMB_SIZES = ['maxresdefault', 'hq720', 'sddefault', 'hqdefault'];
app.get('/tizentube/thumb/:id', (req, res) => {
    const id = req.params.id;
    if (!/^[\w-]{11}$/.test(id)) return res.status(400).end();

    const tryNext = (i) => {
        if (i >= THUMB_SIZES.length) return res.status(404).end();
        fetch(`https://i.ytimg.com/vi/${id}/${THUMB_SIZES[i]}.jpg`, { agent: headerStripAgent, headers: { connection: 'close' } })
            .then((response) => {
                if (!response.ok) {
                    response.body.resume();
                    return tryNext(i + 1);
                }
                res.setHeader('Content-Type', 'image/jpeg');
                res.setHeader('Cache-Control', 'public, max-age=86400');
                response.body.pipe(res);
            })
            .catch(() => tryNext(i + 1));
    };
    tryNext(0);
});

// Playback watchdog (mods/features/playbackWatchdog.js): after a TV standby the app's video
// decoder can stay broken until the app PROCESS restarts (a page reload is not enough).
// The page posts here, goes back to index.html, which exits when relaunchPending is set;
// we then relaunch the app with the video to resume (same appControl data as a DIAL launch).
let relaunch = null;
app.post('/tizentube/relaunch', (req, res) => {
    const args = (req.originalUrl.split('?')[1] || '');
    if (relaunch) return res.end('pending');
    relaunch = { args, at: Date.now() };
    const packageId = tizen.application.getAppInfo().packageId;
    const appId = `${packageId}.TizenTubeStandalone`;
    const interval = setInterval(() => {
        if (Date.now() - relaunch.at > 30000) { clearInterval(interval); relaunch = null; return; }
        tizen.application.getAppsContext((ctx) => {
            if (ctx.find(a => a.appId === appId)) return;
            clearInterval(interval);
            const a = relaunch.args; relaunch = null;
            tizen.application.launchAppControl(new tizen.ApplicationControl('http://tizen.org/appcontrol/operation/view', null, null, null,
                [new tizen.ApplicationControlData('module', [JSON.stringify({ moduleName: '@foxreis/tizentube', moduleType: 'npm', args: a })])]), appId);
        });
    }, 300);
    res.end('ok');
});

app.get('/tizentube/debugger', (req, res) => {
    const args = req.originalUrl.split('?')[1] || '';
    const interval = setInterval(() => {
        tizen.application.getAppsContext((appsContext) => {
            const packageId = tizen.application.getAppInfo().packageId;
            const app = appsContext.find(app => app.appId === `${packageId}.TizenTubeStandalone`);
            if (!app) {
                injector.startDebugger(args);
                clearInterval(interval)
            }
        });
    }, 50);
});

// --- Proxy -------------------------------------------------------------------------------
// Raw http(s).request instead of node-fetch so that the proxy controls the whole stream.
// The player froze with an endless spinner because a video request through the proxy could
// hang forever: no timeout on googlevideo, an upstream reset mid-body left the browser's
// response open (pipe() does not propagate errors), and requests the player gave up on kept
// downloading in the background. Now:
//   - a stalled upstream (no byte for VIDEO_IDLE_MS) is aborted;
//   - any upstream failure destroys the browser's response, so the player sees a network
//     error and retries immediately instead of waiting;
//   - when the browser cancels a request, the upstream request is cancelled too;
//   - googlevideo redirects stay inside the proxy.
const http = require('http');
const https = require('https');
const zlib = require('zlib');

const PROXY_PREFIX = `http://localhost:${PORT}/cors-bypass/`;
const VIDEO_IDLE_MS = 15000;
const DEFAULT_IDLE_MS = 120000;
const SKIP_HEADERS = ['content-encoding', 'content-length', 'transfer-encoding', 'content-security-policy', 'alt-svc', 'connection', 'keep-alive'];

const stats = { started: Date.now(), requests: 0, active: 0, upstreamErrors: 0, timeouts: 0, clientAborts: 0, redirects: 0, lastErrors: [] };
function noteError(kind, url, err) {
    stats.lastErrors.unshift(new Date().toISOString() + ' ' + kind + ' ' + url.slice(0, 120) + ' ' + ((err && (err.code || err.message)) || ''));
    if (stats.lastErrors.length > 30) stats.lastErrors.length = 30;
}
app.get('/tizentube/stats', (req, res) => res.json(stats));

// Diagnostics: last video requests through the proxy, and player events sent by the userscript.
const videoLog = [];
const clientLog = [];
function pushRing(ring, item, max) { ring.push(item); if (ring.length > max) ring.splice(0, ring.length - max); }
app.get('/tizentube/dbg/video', (req, res) => res.json(videoLog));
app.get('/tizentube/dbg/logs', (req, res) => res.json(clientLog));
app.post('/tizentube/dbg/log', (req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
        const b = Buffer.concat(chunks).toString('utf8');
        try { JSON.parse(b).forEach(e => pushRing(clientLog, e, 1000)); } catch (e) { pushRing(clientLog, { t: Date.now(), raw: b.slice(0, 500) }, 1000); }
        res.end();
    });
});

function isTextual(contentType) {
    return contentType.indexOf('text/html') !== -1 ||
        contentType.indexOf('application/json') !== -1 ||
        contentType.indexOf('javascript') !== -1 ||
        contentType.indexOf('text/css') !== -1;
}

function decompress(buffer, encoding, cb) {
    encoding = (encoding || '').toLowerCase();
    if (encoding === 'gzip' || encoding === 'x-gzip') return zlib.gunzip(buffer, cb);
    if (encoding === 'deflate') {
        // "deflate" is zlib-wrapped in theory, raw in practice for some servers.
        return (buffer[0] & 0x0f) === 0x08 ? zlib.inflate(buffer, cb) : zlib.inflateRaw(buffer, cb);
    }
    if (encoding === 'br' && zlib.brotliDecompress) return zlib.brotliDecompress(buffer, cb);
    cb(null, buffer);
}

function rewriteText(text, req) {
    if (req.url.indexOf('/tv') === 0 && req.url.indexOf('/tv_config') === -1) {
        // Insert the userscript for TizenTube
        text += `<script src="${LOCAL_USERSCRIPT_URL}"></script>`;
    }

    const proxyPrefix = PROXY_PREFIX;

    // Rewrite rules for replacing URLs so CORS and presumably YT is happy.
    text = text.replace(/https:\/\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g, `${proxyPrefix}https://$1.googlevideo.com`);
    text = text.replace(/https:\\\/\\\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g, `http:\\\/\\\/localhost:${PORT}\\\/cors-bypass\\\/https:\\\/\\\/$1.googlevideo.com`);
    text = text.replace(/"\/\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g, `"${proxyPrefix}https://$1.googlevideo.com`);

    text = text.replace(/https:\/\/www\.gstatic\.com/g, `${proxyPrefix}https://www.gstatic.com`);
    text = text.replace(/http:\/\/www\.gstatic\.com/g, `${proxyPrefix}https://www.gstatic.com`);
    text = text.replace(/"\/\/www\.gstatic\.com/g, `"${proxyPrefix}https://www.gstatic.com`);
    text = text.replace(/\(\/\/www\.gstatic\.com/g, `(${proxyPrefix}https://www.gstatic.com`);

    text = text.replace(/https:\/\/yt3\.ggpht\.com/g, `${proxyPrefix}https://yt3.ggpht.com`);

    text = text.replace(/https:\/\/clients1\.google\.com/g, `${proxyPrefix}https://clients1.google.com`);
    text = text.replace(/http:\/\/clients1\.google\.com/g, `${proxyPrefix}https://clients1.google.com`);
    text = text.replace(/"\/\/clients1\.google\.com/g, `"${proxyPrefix}https://clients1.google.com`);

    text = text.replace('Set(["www.youtube.com","accounts.google.com"]);', 'Set(["www.youtube.com", "accounts.google.com", "localhost"]);');
    text = text.replace(/:document\.location\.toString\(\)/g, ':document.location.toString().replace("http://localhost:${PORT}", "https://www.youtube.com")');
    text = text.replace(/euri:[^,]+,/g, 'euri:document.location.toString().replace("http://localhost:${PORT}", "https://www.youtube.com"),')
    text = text.replace(/https:\/\/s\.youtube\.com/g, `${proxyPrefix}https://s.youtube.com`);
    text = text.replace(/redirector.googlevideo.com/g, `${proxyPrefix}https://redirector.googlevideo.com`);
    text = text.replace(/this.scheme="https"/, 'this.scheme="http"');
    text = text.replace(/https\:\/\/jnn-pa.googleapis.com/g, `${proxyPrefix}https://jnn-pa.googleapis.com`);
    text = text.replace(/https:\/\/yt3\.googleusercontent\.com/g, `${proxyPrefix}https://yt3.googleusercontent.com`);
    text = text.replace(/"\/\/yt3\.googleusercontent\.com/g, `"${proxyPrefix}https://yt3.googleusercontent.com`);

    // In order to fix history not working
    text = text.replace(/=window\.location\.href;/, '=window.location.href.replace("http://localhost:${PORT}", "https://www.youtube.com");')
    text = text.replace(/=document\.location\.href/, '=document.location.href.replace("http://localhost:${PORT}", "https://www.youtube.com")')
    return text;
}

app.all('*', (req, res) => {
    const isCorsBypass = req.path.indexOf('/cors-bypass/') === 0;

    let targetUrl;
    if (isCorsBypass) {
        const rawTarget = req.url.substring('/cors-bypass/'.length);
        targetUrl = rawTarget.indexOf('http') === 0 ? rawTarget : `https://${rawTarget}`;
    } else {
        targetUrl = `https://www.youtube.com${req.url}`;
    }

    let parsedUrl;
    try {
        parsedUrl = URL.parse(targetUrl);
    } catch (e) {
        parsedUrl = null;
    }
    if (!parsedUrl || !parsedUrl.hostname) return res.status(400).send('Bad proxy URL');
    const isVideo = /googlevideo\.com$/.test(parsedUrl.hostname);
    const isHttps = parsedUrl.protocol !== 'http:';

    const headers = {};
    for (const key in req.headers) {
        if (Object.prototype.hasOwnProperty.call(req.headers, key)) {
            if (key === 'cookie') {
                headers[key] = req.headers[key]
                    .replace(/__LocalSecure-/g, '__Secure-')
                    .replace(/__LocalHost-/g, '__Host-');
                continue;
            }
            headers[key] = req.headers[key];
        }
    }
    headers['host'] = parsedUrl.host;
    headers['origin'] = 'https://www.youtube.com';
    if (headers['referer']) {
        headers['referer'] = 'https://www.youtube.com/tv';
    }
    headers['accept-encoding'] = 'gzip, deflate';
    // One response per socket so headerStripAgent can filter its header block.
    headers['connection'] = 'close';
    delete headers['keep-alive'];

    stats.requests++;
    const vEntry = isVideo ? { t: Date.now(), m: req.method, u: parsedUrl.path.replace(/^\/videoplayback\?/, '').replace(/(sig|lsig|n|pot|ip|ei)=[^&]*/g, '').slice(0, 260), inBytes: +(req.headers['content-length'] || 0), status: 0, bytes: 0, ms: 0, end: '' } : null;
    if (vEntry) pushRing(videoLog, vEntry, 400);
    const vEnd = (how) => { if (vEntry && !vEntry.end) { vEntry.end = how; vEntry.ms = Date.now() - vEntry.t; } };
    res.on('finish', () => vEnd('ok'));
    res.on('close', () => vEnd('closed'));
    stats.active++;
    let done = false;
    let upReq = null;
    const finish = () => {
        if (done) return false;
        done = true;
        stats.active--;
        return true;
    };
    const fail = (kind, err) => {
        if (!finish()) return;
        if (kind === 'timeout') stats.timeouts++;
        else stats.upstreamErrors++;
        noteError(kind, targetUrl, err);
        vEnd(kind + ':' + (err && (err.code || err.message)));
        console.error('Proxy ' + kind + ' for [' + targetUrl + ']: ' + (err && (err.code || err.message)));
        if (upReq) upReq.abort();
        if (!res.headersSent) {
            res.status(kind === 'timeout' ? 504 : 502).send('Proxy Connection Broken: ' + (err && (err.code || '')) + ' ' + (err && err.message));
        } else {
            // Headers already sent: cut the connection so the player gets a network error
            // and retries, instead of waiting forever for the rest of the body.
            res.destroy();
        }
    };

    // Browser cancelled the request (seek, quality change, player retry): stop upstream too.
    res.on('close', () => {
        if (!finish()) return;
        stats.clientAborts++;
        if (upReq) upReq.abort();
    });
    res.on('finish', finish);

    upReq = (isHttps ? https : http).request({
        protocol: isHttps ? 'https:' : 'http:',
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (isHttps ? 443 : 80),
        path: parsedUrl.path,
        method: req.method,
        headers: headers,
        agent: isHttps ? headerStripAgent : undefined,
        maxHeaderSize: 5 * 1024 * 1024
    });

    // Idle timeout on the upstream socket: connect, waiting for headers and body stalls.
    upReq.setTimeout(isVideo ? VIDEO_IDLE_MS : DEFAULT_IDLE_MS, () => fail('timeout', new Error('upstream idle timeout')));
    upReq.on('error', (err) => fail('error', err));

    upReq.on('response', (upRes) => {
        if (done) return upRes.resume();
        upRes.on('aborted', () => fail('error', new Error('upstream aborted')));
        upRes.on('error', (err) => fail('error', err));

        res.status(req.method === 'OPTIONS' ? 200 : upRes.statusCode);

        const contentType = upRes.headers['content-type'] || '';
        const rewrite = isTextual(contentType);

        for (const key in upRes.headers) {
            if (!Object.prototype.hasOwnProperty.call(upRes.headers, key)) continue;
            const lowerKey = key.toLowerCase();
            if (isCorsBypass && lowerKey === 'access-control-allow-origin') continue;
            // Binary bodies are streamed untouched: keep their length/encoding.
            if (!rewrite && (lowerKey === 'content-length' || lowerKey === 'content-encoding')) {
                res.setHeader(key, upRes.headers[key]);
                continue;
            }
            if (SKIP_HEADERS.indexOf(lowerKey) !== -1) continue;

            let value = upRes.headers[key];
            if (lowerKey === 'set-cookie') {
                const rawCookies = Array.isArray(value) ? value : [value];
                value = rawCookies.map(cookieStr => {
                    return cookieStr
                        .replace(/^__Secure-/i, '__LocalSecure-')
                        .replace(/^__Host-/i, '__LocalHost-')
                        .replace(/Domain=[^;]+/i, 'Domain=localhost')
                        .replace(/;\s*Secure/i, '')
                        .replace(/;\s*SameSite=None/i, '')
                        .replace(/;\s*;/g, ';')
                        .replace(/;\s*$/, '');
                });
            } else if (lowerKey === 'location' && /^https?:\/\/[^/]*googlevideo\.com\//.test(value)) {
                // Keep video redirects inside the proxy (a direct googlevideo URL fails CORS).
                stats.redirects++;
                value = PROXY_PREFIX + value;
            }
            res.setHeader(key, value);
        }

        res.setHeader('Access-Control-Allow-Origin', '*');

        if (vEntry) {
            vEntry.status = upRes.statusCode;
            vEntry.ctype = contentType;
            upRes.on('data', (c) => { vEntry.bytes += c.length; });
        }
        if (!rewrite) {
            // Not pipe(): it would leave res open on upstream errors; those go through fail().
            upRes.on('data', (chunk) => {
                if (done) return;
                if (!res.write(chunk)) {
                    upRes.pause();
                    res.once('drain', () => upRes.resume());
                }
            });
            upRes.on('end', () => { if (!done) res.end(); });
            return;
        }

        const chunks = [];
        upRes.on('data', (chunk) => chunks.push(chunk));
        upRes.on('end', () => {
            if (done) return;
            decompress(Buffer.concat(chunks), upRes.headers['content-encoding'], (err, body) => {
                if (done) return;
                if (err) return fail('error', err);
                res.send(rewriteText(body.toString('utf8'), req));
            });
        });
    });

    const hasBody = ['POST', 'PUT', 'PATCH'].indexOf(req.method) !== -1;
    if (hasBody) {
        req.pipe(upReq);
    } else {
        upReq.end();
    }
});

const server = app.listen(PORT, '127.0.0.1');
// Node 12 kills sockets idle for 2 min and closes keep-alive sockets after 5 s, which races
// with the browser reusing them. Timeouts are handled per upstream request above.
server.timeout = 0;
server.keepAliveTimeout = 5 * 60 * 1000;


if (cobaltSetup()) {
    startServer();
} else {
    // Start the DIAL server
    global.isTizenTube = true;
    require(path.join(__dirname, '../../../dist/service.js'));
}

// To avoid issues on newer versions of Tizen.
module.exports = {
    onStart: () => {},
    onRequest: () => {},
    onStop: () => {}
};