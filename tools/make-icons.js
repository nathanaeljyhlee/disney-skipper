// Generates the extension icons (icons/icon{16,48,128}.png) with no external
// dependencies — pure Node + built-in zlib. Run from the repo root:
//   node tools/make-icons.js
//
// Design: a dark rounded square with a light-blue "skip forward" glyph
// (two triangles + a bar). Rendered at 4x supersampling for smooth edges.
const fs = require("fs");
const zlib = require("zlib");
const path = require("path");

const BG = [20, 20, 43];        // #14142b  dark navy
const FG = [77, 166, 255];      // #4da6ff  light blue
const SS = 4;                   // supersample factor

// point-in-right-pointing-triangle: vertical base [y0,y1] at x=xL, apex at (xR, yc)
function inTri(x, y, xL, xR, y0, y1) {
  if (x < xL || x > xR) return false;
  const yc = (y0 + y1) / 2;
  const halfBase = (y1 - y0) / 2;
  const half = halfBase * (xR - x) / (xR - xL);
  return Math.abs(y - yc) <= half;
}

function inRoundedRect(x, y, w, h, r) {
  if (x < 0 || y < 0 || x > w || y > h) return false;
  const cx = Math.min(Math.max(x, r), w - r);
  const cy = Math.min(Math.max(y, r), h - r);
  const dx = x - cx, dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

function renderRGBA(size) {
  const data = Buffer.alloc(size * size * 4); // transparent
  const r = size * 0.22; // corner radius
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let rs = 0, gs = 0, bs = 0, as = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = px + (sx + 0.5) / SS;
          const y = py + (sy + 0.5) / SS;
          // normalized 0..1 for glyph geometry
          const nx = x / size, ny = y / size;
          let col = null;
          if (inRoundedRect(x, y, size, size, r)) col = BG;
          const glyph =
            inTri(nx, ny, 0.18, 0.50, 0.30, 0.70) ||
            inTri(nx, ny, 0.46, 0.78, 0.30, 0.70) ||
            (nx >= 0.80 && nx <= 0.88 && ny >= 0.30 && ny <= 0.70);
          if (glyph) col = FG;
          if (col) { rs += col[0]; gs += col[1]; bs += col[2]; as += 255; }
        }
      }
      const n = SS * SS;
      const i = (py * size + px) * 4;
      const alpha = as / n;
      // un-premultiply so AA edges keep the right color
      if (alpha > 0) {
        data[i] = Math.round(rs / (as / 255));
        data[i + 1] = Math.round(gs / (as / 255));
        data[i + 2] = Math.round(bs / (as / 255));
      }
      data[i + 3] = Math.round(alpha);
    }
  }
  return data;
}

// ---- minimal PNG encoder (RGBA, 8-bit) ----
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function encodePNG(size, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // color type RGBA
  // filter byte 0 per scanline
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const outDir = path.join(__dirname, "..", "icons");
fs.mkdirSync(outDir, { recursive: true });
for (const size of [16, 48, 128]) {
  const png = encodePNG(size, renderRGBA(size));
  const file = path.join(outDir, `icon${size}.png`);
  fs.writeFileSync(file, png);
  console.log(`wrote ${file} (${png.length} bytes)`);
}
