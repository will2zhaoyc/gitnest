// Generates app-icon.png (1024x1024 RGBA) without any external dependencies.
// A dark rounded tile with a colourful git-branch glyph (two lanes + curved branch).
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const S = 1024;
const SS = 3; // supersampling factor per axis

const hex = (h, a = 1) => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
  a,
];

const bgTop = hex("#2a3046");
const bgBottom = hex("#13151d");
const blue = hex("#6aa8ff");
const orange = hex("#f2994a");
const purple = hex("#b18cff");

// --- geometry ---------------------------------------------------------------
const box = { x0: 56, y0: 56, x1: 968, y1: 968, r: 210 };

function insideRoundedRect(x, y, b) {
  const cx = Math.min(Math.max(x, b.x0 + b.r), b.x1 - b.r);
  const cy = Math.min(Math.max(y, b.y0 + b.r), b.y1 - b.r);
  const dx = x - cx;
  const dy = y - cy;
  if (x >= b.x0 + b.r && x <= b.x1 - b.r) return y >= b.y0 && y <= b.y1;
  if (y >= b.y0 + b.r && y <= b.y1 - b.r) return x >= b.x0 && x <= b.x1;
  return dx * dx + dy * dy <= b.r * b.r;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / (vx * vx + vy * vy || 1)));
  const cx = ax + t * vx;
  const cy = ay + t * vy;
  return Math.hypot(px - cx, py - cy);
}

// Cubic bezier sampled into segments
function bezier(p0, p1, p2, p3, n = 48) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    pts.push([
      u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
  return pts;
}

const mainLine = { a: [390, 330], b: [390, 720], w: 52, color: blue };
const branchPts = bezier([390, 600], [390, 500], [640, 520], [640, 330]);
const branchLine = { pts: branchPts, w: 52, color: orange };

const nodes = [
  { x: 390, y: 296, r: 68, color: blue },
  { x: 390, y: 730, r: 58, color: blue },
  { x: 640, y: 330, r: 68, color: orange },
];
const innerDotR = 23;

function sample(x, y) {
  // returns [r,g,b,a]
  if (!insideRoundedRect(x, y, box)) return [0, 0, 0, 0];

  // background vertical gradient
  const t = Math.max(0, Math.min(1, (y - box.y0) / (box.y1 - box.y0)));
  let c = [
    bgTop[0] + (bgBottom[0] - bgTop[0]) * t,
    bgTop[1] + (bgBottom[1] - bgTop[1]) * t,
    bgTop[2] + (bgBottom[2] - bgTop[2]) * t,
    1,
  ];

  // subtle top highlight ring
  const edgeDist = (() => {
    const b2 = { x0: box.x0 + 14, y0: box.y0 + 14, x1: box.x1 - 14, y1: box.y1 - 14, r: box.r - 14 };
    return insideRoundedRect(x, y, b2) ? 1 : 0;
  })();
  if (!edgeDist) {
    c = [c[0] + 14, c[1] + 16, c[2] + 22, 1];
  }

  const over = (col, alpha = 1) => {
    const a = alpha;
    c = [
      col[0] * a + c[0] * (1 - a),
      col[1] * a + c[1] * (1 - a),
      col[2] * a + c[2] * (1 - a),
      1,
    ];
  };

  // purple accent path (a thinner secondary branch for depth)
  const purplePts = bezier([390, 470], [390, 420], [250, 440], [250, 300], 24);
  for (let i = 0; i < purplePts.length - 1; i++) {
    const [ax, ay] = purplePts[i];
    const [bx, by] = purplePts[i + 1];
    if (distToSegment(x, y, ax, ay, bx, by) <= 20) {
      over(purple);
      break;
    }
  }

  // main vertical line
  if (distToSegment(x, y, mainLine.a[0], mainLine.a[1], mainLine.b[0], mainLine.b[1]) <= mainLine.w / 2) {
    over(blue);
  }

  // curved branch line
  for (let i = 0; i < branchLine.pts.length - 1; i++) {
    const [ax, ay] = branchLine.pts[i];
    const [bx, by] = branchLine.pts[i + 1];
    if (distToSegment(x, y, ax, ay, bx, by) <= branchLine.w / 2) {
      over(orange);
      break;
    }
  }

  // nodes with inner cut-out
  for (const n of nodes) {
    const d = Math.hypot(x - n.x, y - n.y);
    if (d <= n.r) {
      over(n.color);
      if (d <= innerDotR) {
        // cut out to background
        const tt = Math.max(0, Math.min(1, (y - box.y0) / (box.y1 - box.y0)));
        c = [
          bgTop[0] + (bgBottom[0] - bgTop[0]) * tt,
          bgTop[1] + (bgBottom[1] - bgTop[1]) * tt,
          bgTop[2] + (bgBottom[2] - bgTop[2]) * tt,
          1,
        ];
      }
    }
  }

  return c;
}

// --- render with supersampling ---------------------------------------------
const raw = Buffer.alloc(S * S * 4);
for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const px = x + (sx + 0.5) / SS;
        const py = y + (sy + 0.5) / SS;
        const c = sample(px, py);
        r += c[0] * c[3];
        g += c[1] * c[3];
        b += c[2] * c[3];
        a += c[3];
      }
    }
    const n = SS * SS;
    const alpha = a / n;
    const outA = Math.round(alpha * 255);
    const idx = (y * S + x) * 4;
    if (alpha > 0.001) {
      raw[idx] = Math.round(r / a);
      raw[idx + 1] = Math.round(g / a);
      raw[idx + 2] = Math.round(b / a);
    }
    raw[idx + 3] = outA;
  }
}

// --- PNG encode -------------------------------------------------------------
function crc32(buf) {
  let c;
  const table = crc32.table || (crc32.table = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })());
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

// filter each scanline with filter type 0
const stride = S * 4 + 1;
const idatRaw = Buffer.alloc(stride * S);
for (let y = 0; y < S; y++) {
  idatRaw[y * stride] = 0;
  raw.copy(idatRaw, y * stride + 1, y * S * 4, (y + 1) * S * 4);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0);
ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", zlib.deflateSync(idatRaw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "..", "app-icon.png");
fs.writeFileSync(out, png);
console.log("wrote", out, png.length, "bytes");
