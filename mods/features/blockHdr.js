// Videos 4K HDR figées sur la TV du salon (QN85A, Tizen 6.0) : le navigateur répond « oui » à
// MediaSource.isTypeSupported pour l'AV1/VP9 10 bits HDR (PQ/HLG), YouTube choisit alors
// p. ex. l'itag 701 (AV1 4K60 HDR), mais le décodeur n'en sort aucune image : le lecteur reste
// à 0 s, readyState 1, alors que les données sont bien téléchargées.
// On refuse donc les formats HDR / 10 bits, à deux endroits :
// 1. isTypeSupported / canPlayType répondent « non » pour le HDR ;
// 2. stripHdrFormats() retire les formats HDR de la réponse /player (appelée depuis le hook
//    JSON.parse d'adblock.js). Indispensable : le lecteur ne garde qu'UNE famille de codec
//    (l'AV1, puisque la TV le gère) ; si l'AV1 d'une vidéo n'existe qu'en HDR, il tombait en
//    360p (itag 18) au lieu de prendre le VP9 4K SDR (itag 313/315) pourtant fourni.
import { configRead } from "../config.js";

const HDR_TRANSFER = /SMPTEST2084|ARIB_STD_B67/;

export function stripHdrFormats(r) {
    const sd = r && r.streamingData;
    if (!sd || !Array.isArray(sd.adaptiveFormats) || !(blocked() || av1Blocked())) return false;
    const before = sd.adaptiveFormats.length;
    sd.adaptiveFormats = sd.adaptiveFormats.filter(f => {
        if (!f || typeof f.mimeType !== 'string' || f.mimeType.indexOf('video/') !== 0) return true;
        if (av1Blocked() && isAv1Type(f.mimeType)) return false;
        if (!blocked()) return true;
        if (f.colorInfo && HDR_TRANSFER.test(f.colorInfo.transferCharacteristics || '')) return false;
        if (/HDR/.test(f.qualityLabel || '')) return false;
        return !isHdrType(f.mimeType);
    });
    return sd.adaptiveFormats.length !== before;
}

const HDR_EOTF = /eotf=(smpte2084|arib-std-b67)/i;

function isHdrType(type) {
    if (typeof type !== 'string') return false;
    if (HDR_EOTF.test(type)) return true;
    const m = type.match(/codecs="?([^";]+)/i);
    if (!m) return false;
    return m[1].split(',').some(c => {
        c = c.trim().toLowerCase();
        // av01.<profil>.<niveau><tier>.<bits>  ex. av01.0.13M.10
        let x = c.match(/^av01\.\d+\.\d+[mh]\.(\d+)/);
        if (x) return +x[1] > 8;
        // vp09.<profil>.<niveau>.<bits>  ex. vp09.02.51.10 ; profils 2 et 3 = 10/12 bits
        x = c.match(/^vp09\.(\d+)(?:\.\d+\.(\d+))?/);
        if (x) return +x[1] >= 2 || (x[2] && +x[2] > 8);
        // HEVC Main10
        return /^(hev1|hvc1)\.2\./.test(c);
    });
}

function blocked() {
    try { return configRead('disableHdr') !== false; } catch (e) { return true; }
}

// AV1 : sur le QN85A, la 1re vidéo AV1 4K d'une session se lit, mais les suivantes restent
// figées sur la 1re image (le décodeur s'arrête après ~1 Mo, le son continue ou le lecteur reste
// à 0 s). Le VP9 4K, lui, se décode à chaque fois. On annonce donc l'AV1 comme non supporté :
// le lecteur YouTube choisit alors la famille VP9 (4K SDR comprise).
function av1Blocked() {
    try { return configRead('disableAv1') !== false; } catch (e) { return true; }
}
function isAv1Type(type) {
    return typeof type === 'string' && /codecs="?[^"]*\bav01\b/i.test(type);
}

function refuse(type) {
    return (blocked() && isHdrType(type)) || (av1Blocked() && isAv1Type(type));
}

if (window.MediaSource && MediaSource.isTypeSupported) {
    const orig = MediaSource.isTypeSupported;
    MediaSource.isTypeSupported = function (type) {
        if (refuse(type)) return false;
        return orig.apply(this, arguments);
    };
}
if (window.HTMLMediaElement && HTMLMediaElement.prototype.canPlayType) {
    const orig = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function (type) {
        if (refuse(type)) return '';
        return orig.apply(this, arguments);
    };
}
