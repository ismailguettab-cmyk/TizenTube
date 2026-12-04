// Seek inside the current video THROUGH the YouTube player.
// With SABR streaming the player decides what to download: setting <video>.currentTime directly
// outside the buffered range leaves it waiting forever (spinner, black screen), because the player
// never learns about the seek and requests no new media. Seen on 04/12/2026 with SponsorBlock:
// skip 251 s -> 342 s, buffer [0, 263], zero googlevideo requests for 19 minutes.
import { dlog } from '../features/playbackDiagnostics.js';

export function seekVideo(time) {
    const player = document.querySelector('.html5-video-player');
    const video = document.querySelector('video');
    if (player && typeof player.seekTo === 'function') {
        try {
            player.seekTo(time, true);
            dlog('seek:player', { to: time });
            return;
        } catch (e) {
            dlog('seek:playerFailed', { to: time, err: String(e) });
        }
    }
    if (video) {
        video.currentTime = time;
        dlog('seek:video', { to: time });
    }
}
