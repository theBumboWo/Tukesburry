// Generates build/icon.png (512×512): an isometric cube on a dark rounded tile. Pure Node, no deps.
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const S = 512;
const px = Buffer.alloc(S * S * 4);
const set = (x, y, r, g, b, a) => {
  const i = (y * S + x) * 4;
  const A = a / 255;
  const ia = px[i + 3] / 255;
  const oa = A + ia * (1 - A);
  if (!oa) return;
  px[i] = Math.round((r * A + px[i] * ia * (1 - A)) / oa);
  px[i + 1] = Math.round((g * A + px[i + 1] * ia * (1 - A)) / oa);
  px[i + 2] = Math.round((b * A + px[i + 2] * ia * (1 - A)) / oa);
  px[i + 3] = Math.round(oa * 255);
};
const cx = S / 2;
const cy = S / 2 + 6;
const R = 150;
// cube vertices (isometric)
const V = (a, d) => [cx + Math.cos(a) * d, cy + Math.sin(a) * d];
const top = [V(-Math.PI / 2, R), V(-Math.PI / 6, R), [cx, cy], V((-5 * Math.PI) / 6, R)];
const left = [V((-5 * Math.PI) / 6, R), [cx, cy], V(Math.PI / 2, R), V((5 * Math.PI) / 6, R)];
const right = [[cx, cy], V(-Math.PI / 6, R), V(Math.PI / 6, R), V(Math.PI / 2, R)];
const inPoly = (p, x, y) => {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if (p[i][1] > y !== p[j][1] > y && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
  }
  return c;
};
for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    // rounded tile with soft vertical gradient
    const m = 28;
    const rr = 96;
    const dx = Math.max(m + rr - x, x - (S - m - rr), 0);
    const dy = Math.max(m + rr - y, y - (S - m - rr), 0);
    const d = Math.hypot(dx, dy) - rr;
    if (d < 1) {
      const a = Math.round(255 * Math.min(1, 1 - d));
      const t = y / S;
      set(x, y, Math.round(30 - 12 * t), Math.round(36 - 14 * t), Math.round(50 - 18 * t), a);
    }
    // anti-aliased faces (4x supersampling)
    let ct = 0, cl = 0, cr = 0;
    for (let sy = 0; sy < 2; sy++) for (let sx = 0; sx < 2; sx++) {
      const X = x + 0.25 + sx * 0.5;
      const Y = y + 0.25 + sy * 0.5;
      if (inPoly(top, X, Y)) ct++;
      else if (inPoly(left, X, Y)) cl++;
      else if (inPoly(right, X, Y)) cr++;
    }
    if (ct) set(x, y, 255, 196, 120, (ct / 4) * 255);
    if (cl) set(x, y, 88, 150, 230, (cl / 4) * 255);
    if (cr) set(x, y, 52, 96, 170, (cr / 4) * 255);
  }
}
const rows = Buffer.alloc(S * (S * 4 + 1));
for (let y = 0; y < S; y++) {
  rows[y * (S * 4 + 1)] = 0;
  px.copy(rows, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
}
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0);
ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8;
ihdr[9] = 6;
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
mkdirSync('build', { recursive: true });
writeFileSync('build/icon.png', png);
console.log('build/icon.png written', png.length, 'bytes');
