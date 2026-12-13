// Builds the favicon and app icons from public/logo.png: the logo centred on
// a white square, resampled with a Lanczos-3 filter. No image libraries:
// PNG decode/encode with node:zlib.
//
//   pnpm icons
//
// Writes public/icons/*.png (referenced by index.html and
// public/manifest.webmanifest). Re-run after changing the logo. A larger
// source logo (512 px wide or an SVG) gives sharper big icons: the current
// one is 102 × 64, so the 512 icon is upscaled about 3.5×.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const root = path.resolve(import.meta.dirname, "..");
const src = path.join(root, "public/logo.png");
const outDir = path.join(root, "public/icons");

/** Pixels 0..1, `c` channels: 3 = RGB on white, 4 = premultiplied RGBA. */
type Img = { w: number; h: number; px: Float64Array; c?: number };

// ── PNG decode (8-bit, non-interlaced, gray / RGB / gray+alpha / RGBA) ──
function decode(file: string): Img {
  const buf = fs.readFileSync(file);
  let pos = 8;
  let w = 0, h = 0, depth = 0, type = 0, interlace = 0;
  const idat: Buffer[] = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const kind = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (kind === "IHDR") {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      depth = data[8];
      type = data[9];
      interlace = data[12];
    } else if (kind === "IDAT") idat.push(data);
    else if (kind === "IEND") break;
    pos += 12 + len;
  }
  const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (depth !== 8 || !channels || interlace) throw new Error(`Unsupported PNG (depth ${depth}, colour type ${type}, interlace ${interlace}).`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * channels;
  const pixels = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pixels[y * stride + x - channels] : 0;
      const b = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0;
      let v = line[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[y * stride + x] = v & 255;
    }
  }
  // Flatten onto white.
  const px = new Float64Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const s = pixels.subarray(i * channels, (i + 1) * channels);
    const rgb = channels >= 3 ? [s[0], s[1], s[2]] : [s[0], s[0], s[0]];
    const alpha = channels === 4 ? s[3] / 255 : channels === 2 ? s[1] / 255 : 1;
    for (let k = 0; k < 3; k++) px[i * 3 + k] = (rgb[k] / 255) * alpha + (1 - alpha);
  }
  return { w, h, px };
}

// ── Lanczos-3 resample, separable ─────────────────────────────────────
const lanczos = (x: number) => (x === 0 ? 1 : Math.abs(x) >= 3 ? 0 : (3 * Math.sin(Math.PI * x) * Math.sin((Math.PI * x) / 3)) / (Math.PI * Math.PI * x * x));
function resize1d(img: Img, nw: number, nh: number, horizontal: boolean): Img {
  const C = img.c ?? 3;
  const out = new Float64Array(nw * nh * C);
  const from = horizontal ? img.w : img.h;
  const to = horizontal ? nw : nh;
  const scale = to / from;
  const support = scale < 1 ? 3 / scale : 3;
  for (let o = 0; o < to; o++) {
    const center = (o + 0.5) / scale - 0.5;
    const lo = Math.max(0, Math.floor(center - support));
    const hi = Math.min(from - 1, Math.ceil(center + support));
    const ws: number[] = [];
    let sum = 0;
    for (let i = lo; i <= hi; i++) {
      const wgt = lanczos((i - center) * Math.min(1, scale));
      ws.push(wgt);
      sum += wgt;
    }
    const lines = horizontal ? nh : nw;
    for (let l = 0; l < lines; l++) {
      for (let k = 0; k < C; k++) {
        let acc = 0;
        for (let i = lo; i <= hi; i++) {
          const idx = horizontal ? (l * img.w + i) * C + k : (i * img.w + l) * C + k;
          acc += img.px[idx] * ws[i - lo];
        }
        const dst = horizontal ? (l * nw + o) * C + k : (o * nw + l) * C + k;
        out[dst] = Math.min(1, Math.max(0, acc / sum));
      }
    }
  }
  return { w: nw, h: nh, px: out, c: C };
}
const resize = (img: Img, w: number, h: number) => resize1d(resize1d(img, w, img.h, true), w, h, false);

/** The logo, `fill` of the width, centred on a white square of `size`. */
function icon(logo: Img, size: number, fill: number): Img {
  const lw = Math.round(size * fill);
  const lh = Math.max(1, Math.round((lw * logo.h) / logo.w));
  const scaled = resize(logo, lw, lh);
  const px = new Float64Array(size * size * 3).fill(1);
  const ox = Math.floor((size - lw) / 2);
  const oy = Math.floor((size - lh) / 2);
  for (let y = 0; y < lh; y++)
    for (let x = 0; x < lw; x++)
      for (let k = 0; k < 3; k++) px[((oy + y) * size + ox + x) * 3 + k] = scaled.px[(y * lw + x) * 3 + k];
  return { w: size, h: size, px };
}

/**
 * Round tab icon: the logo inside a black ring, white within the ring and
 * transparent outside. Drawn at 8× and scaled down so the ring is smooth.
 */
function roundIcon(logo: Img, size: number, fill: number, ring: number): Img {
  const S = size * 8;
  const base = icon(logo, S, fill);
  const px = new Float64Array(S * S * 4);
  const r = S / 2;
  const t = Math.max(8, S * ring);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const d = Math.hypot(x + 0.5 - r, y + 0.5 - r);
      const i = (y * S + x) * 4;
      if (d > r) continue; // outside: transparent
      const black = d > r - t;
      for (let k = 0; k < 3; k++) px[i + k] = black ? 0 : base.px[(y * S + x) * 3 + k];
      px[i + 3] = 1;
    }
  return resize({ w: S, h: S, px, c: 4 }, size, size);
}

// ── PNG encode (RGB or RGBA) ──────────────────────────────────────────────────
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc(buf: Buffer) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(kind: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(kind, "ascii"), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, c]);
}
function encode(img: Img): Buffer {
  const C = img.c ?? 3;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.w, 0);
  ihdr.writeUInt32BE(img.h, 4);
  ihdr[8] = 8; // depth
  ihdr[9] = C === 4 ? 6 : 2; // RGBA or RGB
  const raw = Buffer.alloc(img.h * (img.w * C + 1));
  for (let y = 0; y < img.h; y++)
    for (let x = 0; x < img.w; x++) {
      const i = (y * img.w + x) * C;
      const a = C === 4 ? img.px[i + 3] : 1;
      const o = y * (img.w * C + 1) + 1 + x * C;
      // Un-premultiply for the file.
      for (let k = 0; k < 3; k++) raw[o + k] = Math.round((a > 0 ? Math.min(1, img.px[i + k] / a) : 0) * 255);
      if (C === 4) raw[o + 3] = Math.round(a * 255);
    }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

// ── Icons ─────────────────────────────────────────────────────────────
const logo = decode(src);
fs.mkdirSync(outDir, { recursive: true });
// Tab icons: round, the logo in a ring.
for (const size of [16, 32]) {
  const name = `favicon-${size}.png`;
  fs.writeFileSync(path.join(outDir, name), encode(roundIcon(logo, size, 0.6, size <= 16 ? 0.1 : 0.08)));
  console.log(`public/icons/${name}  ${size}×${size} (round)`);
}
// App icons: square, white.
const targets: [string, number, number][] = [
  ["apple-touch-icon.png", 180, 0.7],
  ["icon-192.png", 192, 0.7],
  ["icon-512.png", 512, 0.7],
  // Maskable: the OS may crop to a circle, so keep the logo inside the middle 80 %.
  ["icon-maskable-512.png", 512, 0.56],
];
for (const [name, size, fill] of targets) {
  fs.writeFileSync(path.join(outDir, name), encode(icon(logo, size, fill)));
  console.log(`public/icons/${name}  ${size}×${size}`);
}
