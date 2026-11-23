// Pulls an accent pair out of the current track's artwork so the visualiser and the
// seek bar sit in the same colour family as the cover.

const cache = new Map();
const MAX_CACHE = 120;

function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
    return [h, s, l];
}

function hslToHex(h, s, l) {
    const f = (n) => {
        const k = (n + h * 12) % 12;
        const a = s * Math.min(l, 1 - l);
        const v = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
        return Math.round(v * 255).toString(16).padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
}

function loadImage(url) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        // the artwork CDN sends Access-Control-Allow-Origin: *, so the canvas stays
        // readable and getImageData works
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('artwork failed to load'));
        img.src = url;
    });
}

const BUCKETS = 24;   // 15 degrees per bucket

/**
 * @returns {Promise<{primary: string, secondary: string} | null>}
 *          null when the cover carries no usable hue (black and white art, mostly),
 *          in which case the caller should stay on the desktop palette.
 */
export async function paletteFromArtwork(url) {
    if (!url) return null;
    if (cache.has(url)) return cache.get(url);

    let result = null;
    try {
        const img = await loadImage(url);
        const size = 48;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;

        const weight = new Float64Array(BUCKETS);
        const sumS = new Float64Array(BUCKETS);
        const sumL = new Float64Array(BUCKETS);
        const sumSin = new Float64Array(BUCKETS);
        const sumCos = new Float64Array(BUCKETS);
        let totalWeight = 0;

        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] < 128) continue;
            const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
            // near-black and near-white pixels say nothing about hue
            if (l < 0.12 || l > 0.93 || s < 0.12) continue;
            const w = (s ** 1.5) * (1 - Math.abs(l - 0.5) * 1.1);
            if (w <= 0) continue;
            const b = Math.min(BUCKETS - 1, Math.floor(h * BUCKETS));
            weight[b] += w;
            sumS[b] += s * w;
            sumL[b] += l * w;
            // hue is circular, so average it as a vector
            sumSin[b] += Math.sin(h * Math.PI * 2) * w;
            sumCos[b] += Math.cos(h * Math.PI * 2) * w;
            totalWeight += w;
        }

        // a greyscale cover leaves almost nothing here
        if (totalWeight > size * size * 0.02) {
            const order = [...weight.keys()].sort((a, b) => weight[b] - weight[a]);
            const first = order[0];
            // keep the second accent clearly apart in hue, or invent one
            const second = order.find((b) => weight[b] > 0 && circularDistance(b, first) >= 3);

            const build = (b, hueShift = 0) => {
                const w = weight[b];
                let h = Math.atan2(sumSin[b] / w, sumCos[b] / w) / (Math.PI * 2);
                if (h < 0) h += 1;
                h = (h + hueShift + 1) % 1;
                const s = Math.min(0.95, Math.max(0.45, (sumS[b] / w) * 1.35));
                const l = Math.min(0.76, Math.max(0.58, sumL[b] / w));
                return hslToHex(h, s, l);
            };

            result = {
                primary: build(first),
                secondary: second !== undefined ? build(second) : build(first, 0.09),
            };
        }
    } catch {
        result = null;   // tainted canvas, network error, or no artwork
    }

    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(url, result);
    return result;
}

function circularDistance(a, b) {
    const d = Math.abs(a - b);
    return Math.min(d, BUCKETS - d);
}
