function redirectUrl(originalUrl) {
    if (!originalUrl) return originalUrl;

    try {
        if (typeof originalUrl === 'string' && originalUrl.startsWith('//')) originalUrl = originalUrl.replace('//', 'https://')
        const url = new URL(originalUrl, window.location.origin);
        const hostname = url.hostname;

        if (hostname === 'youtube.com' || hostname === 'www.youtube.com') {
            url.protocol = 'http:';
            url.host = 'localhost:8099';
            return url.toString();
        }

        if (hostname.endsWith('googlevideo.com') || hostname.endsWith('youtube.com')
            || hostname.endsWith('gstatic.com') || hostname.endsWith('.google.com')
            || hostname.endsWith('.googleapis.com') || hostname.endsWith('googleusercontent.com')
            || hostname.endsWith('.ggpht.com')) {
            return 'http://localhost:8099/cors-bypass/' + url.toString();
        }
    } catch (e) {
        console.error('Failed to parse URL during interception:', e);
    }

    return originalUrl;
}

export default function () {
    const originalFetch = window.fetch;
    if (originalFetch) {
        window.fetch = function (input, init) {
            let targetUrl = '';
            let isRequestObject = false;

            if (typeof input === 'string') {
                targetUrl = redirectUrl(input);
            } else if (input instanceof URL) {
                targetUrl = redirectUrl(input.toString());
                input = new URL(targetUrl);
            } else if (input instanceof Request) {
                isRequestObject = true;
                targetUrl = redirectUrl(input.url);
            }

            if (isRequestObject) {
                if (input.method === 'POST' && targetUrl.indexOf('localhost') !== -1) {
                    const modifiedOptions = {
                        method: input.method,
                        headers: new Headers(input.headers),
                        mode: input.mode,
                        credentials: input.credentials,
                        // Keep the player's AbortSignal: without it the player cannot cancel a
                        // video request it gave up on, and its retry logic gets stuck.
                        signal: input.signal,
                    };

                    // Chromium on Tizen 3-5.5 has no Request.prototype.body, so input.body is
                    // always undefined there and the POST body (e.g. /youtubei/v1/player) was dropped.
                    // Read it whenever the request has not been consumed. See reisxd/TizenTube#666.
                    if (!input.bodyUsed) {
                        return input.clone().arrayBuffer().then(function (buffer) {
                            if (buffer.byteLength) modifiedOptions.body = buffer;

                            return originalFetch(targetUrl, modifiedOptions);
                        });
                    }

                    return originalFetch(targetUrl, modifiedOptions);
                }

                // Rebuild the request on the proxy URL keeping its method, headers and signal
                // (passing only targetUrl dropped all of them).
                return originalFetch.call(this, new Request(targetUrl, input), init);
            }

            return originalFetch.apply(this, [targetUrl, init]);
        };
    }

    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, async, user, password) {
        const redirectedUrl = redirectUrl(url);
        if (redirectedUrl !== url) {
            async = true;
        }

        if (async === undefined) {
            async = true;
        }

        return originalOpen.apply(this, [method, redirectedUrl, async, user, password]);
    };

    if (navigator.sendBeacon) {
        const originalSendBeacon = navigator.sendBeacon;
        navigator.sendBeacon = function (url, data) {
            console.log("Beacon data:", data);
            return originalSendBeacon.apply(this, [redirectUrl(url), data]);
        };
    }

    Object.defineProperty(HTMLImageElement.prototype, 'src', {
        set: function(value) {
            const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'setAttribute');
            descriptor.value.call(this, 'src', redirectUrl(value));
        }
    });
    Object.defineProperty(HTMLScriptElement.prototype, 'src', {
        set: function(value) {
            const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'setAttribute');
            descriptor.value.call(this, 'src', redirectUrl(value));
        }
    });
}