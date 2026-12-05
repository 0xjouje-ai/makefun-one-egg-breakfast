// One Egg, One Legendary Breakfast — make.fun bounty entry.
// A program that draws (in pure code, no image assets) one legendary breakfast
// made from a single egg and whatever is already in the kitchen, and writes it
// to /output/entry.png (1024x1024, well under 1 MiB).
//
// The plate: one sunny-side-up egg as the hero — glossy golden yolk, a wide
// crisp-edged white — stretched with plain kitchen staples: toast soldiers,
// avocado, cherry tomatoes, sauteed mushrooms, chives and a chilli-oil drizzle,
// on a white ceramic plate over a linen napkin on a warm oak table, with a
// cup of black coffee beside it. Top-down, soft morning light, gentle steam.
//
// Run: node main.ts  (Node 22 runs TypeScript as-is; no dependencies)
// Output: /output/entry.png (override with OUTPUT_PATH for local testing)

import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const SIZE = 1024; // final image, square
const SS = 2; // supersampling factor for smooth edges
const W = SIZE * SS;
const H = SIZE * SS;

type RGBA = [number, number, number, number]; // 0..255, a = opacity 0..1 as 0..255

// ---------- deterministic PRNG (mulberry32) ----------
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- canvas ----------
const buf = new Uint8ClampedArray(W * H * 4);

function blendPixel(x: number, y: number, r: number, g: number, b: number, a: number): void {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 4;
  const sa = a / 255;
  if (sa >= 1) {
    buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = 255;
    return;
  }
  const da = buf[i + 3] / 255;
  const oa = sa + da * (1 - sa);
  if (oa <= 0) return;
  buf[i] = (r * sa + buf[i] * da * (1 - sa)) / oa;
  buf[i + 1] = (g * sa + buf[i + 1] * da * (1 - sa)) / oa;
  buf[i + 2] = (b * sa + buf[i + 2] * da * (1 - sa)) / oa;
  buf[i + 3] = oa * 255;
}

// smoothstep helper for anti-aliased edges (d = signed distance in px, soft = edge width)
function edgeAA(d: number, soft: number): number {
  const t = 0.5 - d / soft;
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

function disc(cx: number, cy: number, r: number, c: RGBA, soft = 1.2): void {
  const x0 = Math.max(0, Math.floor(cx - r - soft));
  const x1 = Math.min(W - 1, Math.ceil(cx + r + soft));
  const y0 = Math.max(0, Math.floor(cy - r - soft));
  const y1 = Math.min(H - 1, Math.ceil(cy + r + soft));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - r;
      const cov = edgeAA(d, soft);
      if (cov > 0) blendPixel(x, y, c[0], c[1], c[2], c[3] * cov);
    }
  }
}

function ellipse(cx: number, cy: number, rx: number, ry: number, c: RGBA, rot = 0, soft = 1.2): void {
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const x0 = Math.max(0, Math.floor(cx - rx - ry - soft));
  const x1 = Math.min(W - 1, Math.ceil(cx + rx + ry + soft));
  const y0 = Math.max(0, Math.floor(cy - rx - ry - soft));
  const y1 = Math.min(H - 1, Math.ceil(cy + rx + ry + soft));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      const u = (dx * cos + dy * sin) / rx;
      const v = (-dx * sin + dy * cos) / ry;
      const d = Math.hypot(u, v) - 1;
      const cov = edgeAA(d * Math.min(rx, ry), soft);
      if (cov > 0) blendPixel(x, y, c[0], c[1], c[2], c[3] * cov);
    }
  }
}

function ring(cx: number, cy: number, r: number, w: number, c: RGBA, soft = 1.4): void {
  const x0 = Math.max(0, Math.floor(cx - r - w - soft));
  const x1 = Math.min(W - 1, Math.ceil(cx + r + w + soft));
  const y0 = Math.max(0, Math.floor(cy - r - w - soft));
  const y1 = Math.min(H - 1, Math.ceil(cy + r + w + soft));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.abs(Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - r) - w / 2;
      const cov = edgeAA(d, soft);
      if (cov > 0) blendPixel(x, y, c[0], c[1], c[2], c[3] * cov);
    }
  }
}

function poly(pts: Array<[number, number]>, c: RGBA): void {
  // Scanline fill: for each row, intersect the polygon at two sub-row heights
  // (vertical AA) and fill the spans. Far faster than per-pixel point-in-poly.
  let x0 = W, x1 = 0, y0 = H, y1 = 0;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const rx0 = Math.max(0, Math.floor(x0)), rx1 = Math.min(W - 1, Math.ceil(x1));
  const ry0 = Math.max(0, Math.floor(y0)), ry1 = Math.min(H - 1, Math.ceil(y1));
  const n = pts.length;
  for (let y = ry0; y <= ry1; y++) {
    for (const sy of [y + 0.25, y + 0.75]) {
      const xs: number[] = [];
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if (yi > sy !== yj > sy) xs.push(((xj - xi) * (sy - yi)) / (yj - yi) + xi);
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const xa = Math.max(rx0, Math.ceil(xs[k]));
        const xb = Math.min(rx1, Math.floor(xs[k + 1]));
        for (let x = xa; x <= xb; x++) blendPixel(x, y, c[0], c[1], c[2], c[3] * 0.5);
      }
    }
  }
}

function thickLine(x0: number, y0: number, x1: number, y1: number, w: number, c: RGBA): void {
  const dx = x1 - x0, dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  const bx0 = Math.max(0, Math.floor(Math.min(x0, x1) - w));
  const bx1 = Math.min(W - 1, Math.ceil(Math.max(x0, x1) + w));
  const by0 = Math.max(0, Math.floor(Math.min(y0, y1) - w));
  const by1 = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + w));
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      const px = x + 0.5 - x0, py = y + 0.5 - y0;
      const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (len * len)));
      const d = Math.hypot(px - dx * t, py - dy * t) - w / 2;
      const cov = edgeAA(d, 1.2);
      if (cov > 0) blendPixel(x, y, c[0], c[1], c[2], c[3] * cov);
    }
  }
}

// soft drop shadow: stacked discs, alpha falling off with radius
function softShadow(cx: number, cy: number, rx: number, ry: number, alpha: number, steps = 14): void {
  for (let i = steps; i >= 1; i--) {
    const f = i / steps;
    ellipse(cx, cy, rx * (1 + 0.16 * f), ry * (1 + 0.16 * f), [40, 22, 10, alpha * (1 - f) * 0.55], 0, 3);
  }
}

// ---------- palette ----------
const WOOD_A: RGBA = [146, 96, 54, 255];
const WOOD_B: RGBA = [122, 76, 40, 255];
const NAPKIN: RGBA = [156, 175, 136, 255];
const NAPKIN_D: RGBA = [138, 158, 118, 255];
const PLATE: RGBA = [251, 248, 242, 255];
const PLATE_RIM: RGBA = [228, 222, 210, 255];
const EGG_WHITE: RGBA = [255, 253, 245, 255];
const EGG_WHITE_EDGE: RGBA = [232, 222, 203, 255];
const YOLK: RGBA = [245, 166, 35, 255];
const YOLK_DEEP: RGBA = [226, 128, 16, 255];
const YOLK_HI: RGBA = [255, 214, 90, 255];
const TOAST: RGBA = [222, 164, 82, 255];
const TOAST_CRUST: RGBA = [168, 100, 42, 255];
const BUTTER: RGBA = [250, 214, 110, 255];
const AVO: RGBA = [127, 166, 80, 255];
const AVO_LT: RGBA = [168, 198, 134, 255];
const TOMATO: RGBA = [217, 79, 48, 255];
const TOMATO_LT: RGBA = [235, 120, 80, 255];
const MUSHROOM: RGBA = [176, 137, 104, 255];
const MUSHROOM_D: RGBA = [133, 96, 66, 255];
const CHIVE: RGBA = [74, 124, 52, 255];
const PEPPER: RGBA = [52, 38, 28, 255];
const COFFEE: RGBA = [74, 44, 26, 255];
const CUP: RGBA = [240, 234, 222, 255];

const S = SS; // coordinates below are in final-image px, scaled by SS
const px = (v: number) => v * S;

// ---------- 1. oak table ----------
{
  const rnd = mulberry32(7);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const plank = Math.floor((x / S) / 256); // 4 vertical planks
      const t = plank % 2 === 0 ? 0 : 1;
      const grain = Math.sin((y / S) * 0.05 + Math.sin((x / S) * 0.013) * 2.2 + plank * 1.7) * 0.5 + 0.5;
      const n = (rnd() - 0.5) * 7;
      const base = t === 0 ? WOOD_A : WOOD_B;
      const i = (y * W + x) * 4;
      buf[i] = base[0] + grain * 14 + n;
      buf[i + 1] = base[1] + grain * 9 + n * 0.7;
      buf[i + 2] = base[2] + grain * 6 + n * 0.5;
      buf[i + 3] = 255;
    }
  }
  // plank seams
  for (const sx of [256, 512, 768]) {
    for (let y = 0; y < H; y++) blendPixel(Math.round(px(sx)), y, 60, 36, 18, 130);
  }
  // warm light from upper left
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x += 4) {
      const d = Math.hypot(x - W * 0.28, y - H * 0.2) / (W * 0.75);
      const glow = Math.max(0, 1 - d) * 26;
      const i = (y * W + x) * 4;
      buf[i] = Math.min(255, buf[i] + glow);
      buf[i + 1] = Math.min(255, buf[i + 1] + glow * 0.85);
      buf[i + 2] = Math.min(255, buf[i + 2] + glow * 0.6);
    }
  }
}

// ---------- 2. linen napkin under the plate (rotated square) ----------
{
  const cx = px(512), cy = px(540);
  const half = px(400);
  const ang = -0.06;
  const rot = (x: number, y: number): [number, number] => {
    const c = Math.cos(ang), s = Math.sin(ang);
    return [cx + x * c - y * s, cy + x * s + y * c];
  };
  poly([rot(-half, -half), rot(half, -half), rot(half, half), rot(-half, half)], NAPKIN);
  // woven texture: faint cross-hatch
  const rnd = mulberry32(21);
  for (let i = 0; i < 9000; i++) {
    const x = Math.floor(rnd() * W), y = Math.floor(rnd() * H);
    blendPixel(x, y, 120, 140, 100, 26);
  }
  // stitched border
  const inset = px(24);
  const pts: Array<[number, number]> = [];
  for (let t = 0; t <= 40; t++) {
    const f = -half + inset + ((half - inset) * 2 * t) / 40;
    pts.push(rot(f, -half + inset));
  }
  for (let t = 0; t <= 40; t++) {
    const f = -half + inset + ((half - inset) * 2 * t) / 40;
    pts.push(rot(half - inset, f));
  }
  for (let t = 0; t <= 40; t++) {
    const f = half - inset - ((half - inset) * 2 * t) / 40;
    pts.push(rot(f, half - inset));
  }
  for (let t = 0; t <= 40; t++) {
    const f = half - inset - ((half - inset) * 2 * t) / 40;
    pts.push(rot(-half + inset, f));
  }
  for (let i = 0; i < pts.length - 1; i += 2) {
    thickLine(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], px(2.2), NAPKIN_D);
  }
}

// ---------- 3. coffee cup, top right ----------
{
  const cx = px(845), cy = px(205);
  softShadow(cx + px(8), cy + px(10), px(78), px(70), 90);
  // saucer
  ellipse(cx, cy, px(96), px(88), [238, 231, 218, 255]);
  ring(cx, cy, px(80), px(3), [214, 206, 190, 255]);
  // cup body
  ellipse(cx, cy - px(4), px(66), px(58), CUP);
  ring(cx, cy - px(4), px(66), px(2.5), [214, 206, 190, 255]);
  // coffee surface
  ellipse(cx, cy - px(6), px(54), px(46), COFFEE);
  // coffee highlight crescent
  ellipse(cx - px(14), cy - px(16), px(26), px(16), [122, 82, 52, 255]);
  // handle
  ring(cx + px(66), cy - px(2), px(24), px(9), CUP);
  // spoon removed: at this scale it read as a lollipop, not a spoon
}

// ---------- 4. fork (left) and knife (right) ----------
{
  // fork
  const fx = px(128);
  softShadow(fx + px(6), px(560), px(16), px(190), 70);
  for (let k = 0; k < 4; k++) {
    thickLine(fx - px(12) + k * px(8), px(380), fx - px(12) + k * px(8), px(470), px(5), [206, 208, 210, 255]);
  }
  thickLine(fx, px(470), fx, px(720), px(9), [206, 208, 210, 255]);
  disc(fx, px(726), px(10), [206, 208, 210, 255]);
  // knife
  const kx = px(906);
  softShadow(kx + px(6), px(560), px(16), px(190), 70);
  thickLine(kx, px(380), kx, px(560), px(10), [206, 208, 210, 255]);
  poly([[kx - px(7), px(380)], [kx + px(7), px(380)], [kx + px(5), px(560)], [kx - px(5), px(560)]], [214, 216, 218, 255]);
  disc(kx, px(380), px(7), [214, 216, 218, 255]);
  thickLine(kx, px(560), kx, px(720), px(11), [120, 82, 52, 255]);
}

// ---------- 5. the plate ----------
{
  const cx = px(512), cy = px(540);
  softShadow(cx + px(10), cy + px(16), px(330), px(320), 110);
  disc(cx, cy, px(332), [236, 230, 220, 255]); // outer edge
  disc(cx, cy, px(324), PLATE);
  // rim: two concentric rings, subtle
  ring(cx, cy, px(296), px(4), PLATE_RIM);
  ring(cx, cy, px(268), px(2.5), [240, 234, 224, 255]);
  // soft light on the plate's upper-left
  ellipse(cx - px(90), cy - px(110), px(190), px(120), [255, 255, 255, 70]);
}

// ---------- 6. toast soldiers (bottom left of the plate) ----------
function toastSoldier(cx: number, cy: number, rot: number): void {
  const w = px(46), h = px(118);
  const c = Math.cos(rot), s = Math.sin(rot);
  const p = (x: number, y: number): [number, number] => [cx + x * c - y * s, cy + x * s + y * c];
  const outer: Array<[number, number]> = [p(-w, -h), p(w, -h), p(w, h), p(-w, h)];
  poly(outer, TOAST_CRUST);
  const inner: Array<[number, number]> = [p(-w + px(9), -h + px(9)), p(w - px(9), -h + px(9)), p(w - px(9), h - px(9)), p(-w + px(9), h - px(9))];
  poly(inner, TOAST);
  // butter melting on top
  ellipse(cx - Math.sin(rot) * px(40), cy - Math.cos(rot) * px(40), px(26), px(18), BUTTER, rot);
  ellipse(cx - Math.sin(rot) * px(20), cy - Math.cos(rot) * px(20), px(14), px(9), [255, 228, 140, 255], rot);
}
toastSoldier(px(378), px(668), 0.5);
toastSoldier(px(448), px(692), 0.28);

// ---------- 7. avocado slices (top right of the plate) ----------
function avocadoSlice(cx: number, cy: number, rot: number): void {
  ellipse(cx, cy, px(66), px(30), AVO, rot);
  ellipse(cx, cy, px(52), px(21), AVO_LT, rot);
  ellipse(cx, cy, px(36), px(13), [196, 214, 150, 255], rot);
}
avocadoSlice(px(700), px(400), -0.5);
avocadoSlice(px(735), px(455), -0.15);
avocadoSlice(px(700), px(505), 0.25);

// ---------- 8. cherry tomato halves (right edge) ----------
function tomatoHalf(cx: number, cy: number): void {
  disc(cx, cy, px(40), TOMATO);
  disc(cx - px(8), cy - px(8), px(28), TOMATO_LT);
  // seeds
  disc(cx - px(10), cy + px(6), px(6), [255, 196, 150, 255]);
  disc(cx + px(10), cy + px(8), px(6), [255, 196, 150, 255]);
  disc(cx, cy - px(12), px(5), [250, 180, 130, 255]);
  // stem dot
  disc(cx, cy - px(34), px(6), CHIVE);
}
tomatoHalf(px(742), px(600));
tomatoHalf(px(700), px(668));

// ---------- 9. sauteed mushrooms (top left of the plate) ----------
function mushroom(cx: number, cy: number, r: number, rot: number): void {
  ellipse(cx, cy, r, r * 0.82, MUSHROOM, rot);
  ellipse(cx, cy - r * 0.18, r * 0.72, r * 0.5, [198, 162, 128, 255], rot);
  // gills
  for (let k = -2; k <= 2; k++) {
    thickLine(cx + k * r * 0.28, cy + r * 0.28, cx + k * r * 0.3, cy + r * 0.62, px(2.5), MUSHROOM_D);
  }
}
mushroom(px(330), px(420), px(42), 0.3);
mushroom(px(392), px(372), px(36), -0.4);
mushroom(px(300), px(480), px(34), 0.9);

// ---------- 10. THE EGG — one sunny-side-up egg, the hero ----------
// Egg white: an organic blob, slightly crisped at the edges.
{
  const cx = px(520), cy = px(560);
  const rnd = mulberry32(99);
  const pts: Array<[number, number]> = [];
  const N = 64;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2;
    // wobbly radius: a fried-egg white is never a circle
    const rr = px(150) * (1 + 0.10 * Math.sin(a * 3 + 0.7) + 0.06 * Math.sin(a * 5 + 2.1) + 0.04 * (rnd() - 0.5));
    const ex = 1.08, ey = 0.96; // slightly wider than tall
    pts.push([cx + Math.cos(a) * rr * ex, cy + Math.sin(a) * rr * ey]);
  }
  // crisped golden edge under the white
  poly(pts, EGG_WHITE_EDGE);
  const pts2 = pts.map(([x, y]) => [cx + (x - cx) * 0.97, cy + (y - cy) * 0.97] as [number, number]);
  poly(pts2, EGG_WHITE);
  // glossy sheen on the white
  ellipse(cx - px(58), cy - px(52), px(66), px(34), [255, 255, 255, 90], -0.4);
  ellipse(cx + px(70), cy + px(48), px(44), px(22), [255, 255, 255, 60], 0.5);

  // Yolk: a proud golden dome, slightly off-centre, with a bright highlight.
  const yx = cx + px(8), yy = cy - px(6);
  softShadow(yx + px(4), yy + px(6), px(64), px(58), 60, 10);
  disc(yx, yy, px(66), YOLK_DEEP);
  disc(yx, yy, px(60), YOLK);
  // radial glow: brighter toward upper-left
  for (let r = 58; r > 0; r -= 2) {
    const t = r / 58;
    const rr2 = 245 - t * 0 + 0;
    const gg = 166 + (1 - t) * 48;
    const bb = 35 + (1 - t) * 55;
    disc(yx - px(10) * (1 - t), yy - px(12) * (1 - t), px(r), [rr2, gg, bb, 255]);
  }
  // specular highlight — the yolk is glossy and just-set
  ellipse(yx - px(22), yy - px(26), px(20), px(12), [255, 236, 160, 255], -0.5);
  disc(yx - px(24), yy - px(28), px(7), [255, 248, 210, 255]);

  // a few pepper flecks and chive batons on the white
  const prnd = mulberry32(1234);
  for (let i = 0; i < 26; i++) {
    const a = prnd() * Math.PI * 2;
    const rr = px(78 + prnd() * 58);
    disc(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr * 0.9, px(2.2 + prnd() * 1.6), PEPPER);
  }
  for (let i = 0; i < 9; i++) {
    const a = prnd() * Math.PI * 2;
    const rr = px(88 + prnd() * 44);
    const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr * 0.9;
    thickLine(x, y, x + px(14) * (prnd() - 0.5) * 2, y + px(14) * (prnd() - 0.5) * 2, px(3.4), CHIVE);
  }
}

// ---------- 11. chilli-oil swirl hugging the yolk + a few oil droplets ----------
// A drizzle belongs on the egg, not draped across the toast and tomatoes.
{
  const yx = px(528), yy = px(554);
  for (let a = Math.PI * 0.25; a < Math.PI * 1.55; a += 0.015) {
    const r = px(82) + Math.sin(a * 4) * px(3);
    const x = yx + Math.cos(a) * r, y = yy + Math.sin(a) * r * 0.96;
    disc(x, y, px(3.0), [198, 74, 22, 225]);
    disc(x - px(1), y - px(1), px(1.3), [235, 120, 50, 225]);
  }
  // droplets on the bare plate, lower right
  for (const [dx, dy, r] of [[620, 700, 5], [660, 724, 4], [596, 738, 3.5]] as const) {
    disc(px(dx), px(dy), px(r), [198, 74, 22, 220]);
    disc(px(dx) - px(1), px(dy) - px(1), px(r * 0.4), [235, 120, 50, 220]);
  }
}

// ---------- 12. parsley sprig on the rim ----------
{
  const bx = px(648), by = px(352);
  thickLine(bx, by, bx + px(26), by - px(34), px(3.5), CHIVE);
  for (const [dx, dy, rot] of [[-14, -12, -0.7], [10, -20, 0.4], [-2, -30, 0.1], [20, -6, 0.9]] as const) {
    ellipse(bx + px(dx), by + px(dy), px(16), px(9), [58, 108, 44, 255], rot);
  }
}

// ---------- 13. steam wisps above the egg ----------
{
  const rnd = mulberry32(555);
  for (let w = 0; w < 3; w++) {
    const bx = px(470 + w * 46 + rnd() * 10);
    for (let t = 0; t < 1; t += 0.02) {
      const y = px(400) - t * px(150);
      const x = bx + Math.sin(t * 9 + w * 2) * px(16) * t;
      disc(x, y, px(7) * (1 - t * 0.4), [255, 255, 255, 46 * (1 - t)]);
    }
  }
}

// ---------- 14. vignette + grain ----------
{
  const cx = W / 2, cy = H / 2;
  for (let y = 0; y < H; y += 2) {
    for (let x = 0; x < W; x += 2) {
      const d = Math.hypot(x - cx, y - cy) / (W * 0.72);
      if (d > 0.72) {
        const v = Math.min(0.22, (d - 0.72) * 0.55);
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const i = ((y + dy) * W + (x + dx)) * 4;
          buf[i] = buf[i] * (1 - v);
          buf[i + 1] = buf[i + 1] * (1 - v);
          buf[i + 2] = buf[i + 2] * (1 - v);
        }
      }
    }
  }
  const rnd = mulberry32(20261206);
  for (let i = 0; i < W * H; i += 3) {
    const n = (rnd() - 0.5) * 2.5;
    const o = i * 4;
    buf[o] = Math.max(0, Math.min(255, buf[o] + n));
    buf[o + 1] = Math.max(0, Math.min(255, buf[o + 1] + n));
    buf[o + 2] = Math.max(0, Math.min(255, buf[o + 2] + n));
  }
}

// ---------- downsample 2x -> 1024x1024 ----------
const out = new Uint8ClampedArray(SIZE * SIZE * 4);
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const i = ((y * SS + dy) * W + (x * SS + dx)) * 4;
      r += buf[i]; g += buf[i + 1]; b += buf[i + 2]; a += buf[i + 3];
    }
    const o = (y * SIZE + x) * 4;
    out[o] = r / 4; out[o + 1] = g / 4; out[o + 2] = b / 4; out[o + 3] = a / 4;
  }
}

// ---------- PNG encode (filter 0, zlib) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const b of data) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePNG(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc(SIZE * (1 + SIZE * 4));
  for (let y = 0; y < SIZE; y++) {
    raw[y * (1 + SIZE * 4)] = 0; // filter: none
    Buffer.from(out.buffer, y * SIZE * 4, SIZE * 4).copy(raw, y * (1 + SIZE * 4) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const png = encodePNG();
const outPath = process.env.OUTPUT_PATH ?? "/output/entry.png";
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, png);
console.log(`wrote ${outPath} (${png.length} bytes, ${SIZE}x${SIZE})`);
