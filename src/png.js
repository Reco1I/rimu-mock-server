import { crc32, deflateSync } from 'node:zlib'

function chunk(type, data) {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, crc])
}

/**
 * A [width]×[height] PNG of a vertical gradient between two RGB colours, for placeholder avatars and banners.
 */
export function gradientPng(width, height, [r1, g1, b1], [r2, g2, b2]) {
    const stride = width * 3 + 1
    const raw = Buffer.alloc(stride * height)

    for (let y = 0; y < height; y++) {
        const t = height > 1 ? y / (height - 1) : 0
        const pixel = [r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t].map(Math.round)
        raw[y * stride] = 0
        for (let x = 0; x < width; x++) {
            raw.set(pixel, y * stride + 1 + x * 3)
        }
    }

    const header = Buffer.alloc(13)
    header.writeUInt32BE(width, 0)
    header.writeUInt32BE(height, 4)
    header[8] = 8 // bit depth
    header[9] = 2 // RGB

    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        chunk('IDAT', deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0)),
    ])
}

/**
 * Two colours derived from [seed], so that each user's placeholder looks different.
 */
export function colorsOf(seed) {
    let hash = 2166136261
    for (const c of String(seed)) {
        hash = Math.imul(hash ^ c.charCodeAt(0), 16777619) >>> 0
    }
    const hue = hash % 360
    return [hslToRgb(hue, 0.65, 0.6), hslToRgb((hue + 40) % 360, 0.7, 0.35)]
}

function hslToRgb(h, s, l) {
    const k = n => (n + h / 30) % 12
    const a = s * Math.min(l, 1 - l)
    const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
    return [f(0), f(8), f(4)].map(v => Math.round(v * 255))
}
