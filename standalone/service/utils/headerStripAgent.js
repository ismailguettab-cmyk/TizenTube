"use strict";

// Node 12.4 (Tizen 6.0 web services) caps response headers at 8 KB and ignores the
// per-request `maxHeaderSize` option. YouTube now sends ~11 KB of headers on /tv (a 7 KB
// `connection-allowlist-report-only` alone), so every page load failed with
// HPE_HEADER_OVERFLOW. This agent drops headers the proxy never needs from the raw TLS
// stream before Node's HTTP parser sees them.
//
// Only the first header block of each socket is filtered, so callers must send
// `Connection: close` (one response per socket).

const https = require('https');

const DROPPED = [
    'connection-allowlist',
    'connection-allowlist-report-only',
    'origin-trial',
    'report-to',
    'reporting-endpoints',
    'nel',
    'permissions-policy',
    'content-security-policy',
    'content-security-policy-report-only',
    'cross-origin-opener-policy-report-only',
    'cross-origin-embedder-policy-report-only',
    'document-policy'
];
const MAX_BUFFERED = 256 * 1024;
const SEPARATOR = Buffer.from('\r\n\r\n');

function filterHeaderBlock(block) {
    const lines = block.toString('latin1').split('\r\n');
    const kept = lines.filter((line, i) => {
        if (i === 0) return true; // status line
        const name = line.slice(0, line.indexOf(':')).trim().toLowerCase();
        return DROPPED.indexOf(name) === -1;
    });
    return Buffer.from(kept.join('\r\n'), 'latin1');
}

function stripHeaders(socket) {
    const push = socket.push;
    let pending = null;
    let done = false;

    socket.push = function (chunk, encoding) {
        if (done || chunk === null || chunk === undefined) {
            if (chunk === null && pending) {
                const rest = pending;
                pending = null;
                done = true;
                push.call(this, rest);
            }
            return push.call(this, chunk, encoding);
        }
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
        pending = pending ? Buffer.concat([pending, buf]) : buf;
        const end = pending.indexOf(SEPARATOR);
        if (end === -1) {
            if (pending.length < MAX_BUFFERED) return true;
            done = true; // give up, let Node report the error
        } else {
            done = true;
            pending = Buffer.concat([filterHeaderBlock(pending.slice(0, end)), pending.slice(end)]);
        }
        const out = pending;
        pending = null;
        return push.call(this, out);
    };
    return socket;
}

class HeaderStripAgent extends https.Agent {
    createConnection(options) {
        // https.Agent keeps TLS session caching; the returned socket goes back to Agent.createSocket.
        return stripHeaders(super.createConnection(options));
    }
}

module.exports = new HeaderStripAgent({ keepAlive: false });
