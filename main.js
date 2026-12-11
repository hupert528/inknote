'use strict';
/* Inknote — handwritten notebooks for Obsidian. Plain JS, no dependencies, no build step. */

/* The pages sidebar and the style of the menus and the settings card are adapted from HandNote
   (https://github.com/Pilgrimagecoding/obsidian-handnote-public), under this licence:

   MIT License

   Copyright (c) 2026 Yanzhe Shao

   Permission is hereby granted, free of charge, to any person obtaining a copy
   of this software and associated documentation files (the "Software"), to deal
   in the Software without restriction, including without limitation the rights
   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
   copies of the Software, and to permit persons to whom the Software is
   furnished to do so, subject to the following conditions:

   The above copyright notice and this permission notice shall be included in all
   copies or substantial portions of the Software.

   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
   SOFTWARE. */
const obsidian = require('obsidian');

/* ------------------------------------------------------------------ */
/* Model                                                               */
/* ------------------------------------------------------------------ */

const MM = 72 / 25.4;                       // page units are PDF points
const A4 = [595.28, 841.89];
const PAPERS = {
  white: { bg: '#ffffff', line: '#c3cfe0', dot: '#9aa8bd' },
  cream: { bg: '#fbf6e6', line: '#d6ccb0', dot: '#b3a784' },
};
// Dark pages are a way of showing a notebook, not a kind of paper: the file keeps its real colours,
// and PDF / PNG exports always come out light.
const DARK_PAPER = { bg: '#1f2023', line: '#363a42', dot: '#4f5563' };

/* The colour ink is shown in on a dark page: dark colours turn light (black becomes near-white, navy
   becomes a soft blue) and keep their hue; colours that are already light stay as they are. */
const darkCache = new Map();
function darkInk(c) {
  let out = darkCache.get(c);
  if (out) return out;
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c || '');
  if (!m) return c;
  let h = m[1];
  if (h.length === 3) h = h.replace(/./g, '$&$&');
  const r = parseInt(h.slice(0, 2), 16) / 255, g = parseInt(h.slice(2, 4), 16) / 255, b = parseInt(h.slice(4, 6), 16) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let l = (mx + mn) / 2, sat = d ? d / (1 - Math.abs(2 * l - 1)) : 0, hue = 0;
  if (d) hue = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  if (l < 0.55) l = 0.55 + (0.55 - l) * 0.75;
  const C = (1 - Math.abs(2 * l - 1)) * sat, X = C * (1 - Math.abs((hue % 2) - 1)), M = l - C / 2;
  const [R, G, B] = hue < 1 ? [C, X, 0] : hue < 2 ? [X, C, 0] : hue < 3 ? [0, C, X] : hue < 4 ? [0, X, C] : hue < 5 ? [X, 0, C] : [C, 0, X];
  out = '#' + [R, G, B].map((v) => Math.round((v + M) * 255).toString(16).padStart(2, '0')).join('');
  darkCache.set(c, out);
  return out;
}
const TEMPLATES = { squared: 'Squared', lined: 'Lined', dotted: 'Dotted', blank: 'Blank' };
const SPACINGS = [[5 * MM, 'Small (5 mm)'], [7 * MM, 'Medium (7 mm)'], [10 * MM, 'Large (10 mm)']];
const HL_ALPHA = 0.35;
const PEN_COLORS = ['#1a1a1a', '#1e40af', '#dc2626', '#15803d', '#ea580c', '#7c3aed'];
const HL_COLORS = ['#fde047', '#86efac', '#f9a8d4', '#93c5fd', '#fdba74'];
const PEN_SIZES = [1.1, 1.8, 3];
const HL_SIZES = [8, 13, 20];
const ERASER_SIZES = [8, 16, 30];
const TEXT_SIZES = [12, 16, 24];
// What the size slider covers for each tool (page units; text in points). It moves in ratios, so the
// thin end, where small steps matter, gets as much of the slider as the thick end.
const SIZE_RANGE = { penSize: [0.4, 8], hlSize: [4, 32], eraserSize: [4, 60], textSize: [8, 60] };
const UI_COLORS = ['', '#6d5ae6', '#2563eb', '#0891b2', '#16a34a', '#ea580c', '#db2777', '#475569'];
const MAX_CANVAS_PX = 8e6;
const BASE_PX = 3e6;                        // whole-page snapshots (current and neighbouring pages)
const PAGE_GAP = 28;                        // space between pages while turning
const MAX_PIC = 2000;                       // pictures are stored at most this many pixels across
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', heic: 'image/heic' };
const PIC_EXTS = Object.keys(MIME);                  // keeps memory low and stays under iOS canvas limits

const DEFAULT_PREFS = {
  tool: 'pen',
  penColor: PEN_COLORS[0], hlColor: HL_COLORS[0],
  penSize: PEN_SIZES[1], hlSize: HL_SIZES[1], eraserSize: ERASER_SIZES[1],
  textSize: TEXT_SIZES[1],
  eraserMode: 'precise',                    // 'precise' rubs out only what is under the circle; 'stroke' removes whole strokes
  fingerDraw: false, scribbleErase: true, holdSnap: true, pressure: true,
  stabilize: 0.4,
  template: 'squared', spacing: 5 * MM, paper: 'white', landscape: false,
  dark: false,                              // show pages dark with light ink
};

/* Black or white, whichever reads better on the colour c. */
function onColor(c) {
  const m = /^#?([0-9a-f]{6})$/i.exec(c || '');
  if (!m) return '#fff';
  const n = parseInt(m[1], 16), lum = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return lum > 165 ? '#111' : '#fff';
}

/* Calls fn when target is tapped — by a finger, the pencil or a mouse (on the lift, if it didn't move
   much) — or clicked from the keyboard. A tap can't run fn twice: the click that follows it is skipped. */
function onTap(target, fn) {
  let down = null, last = -1e9;
  target.addEventListener('pointerdown', (e) => { if (!e.button) down = { id: e.pointerId, x: e.clientX, y: e.clientY }; });
  target.addEventListener('pointerup', (e) => {
    const d = down;
    down = null;
    if (!d || d.id !== e.pointerId || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 14) return;
    last = performance.now();
    e.preventDefault();
    fn(e);
  });
  target.addEventListener('pointercancel', () => { down = null; });
  target.addEventListener('click', (e) => { e.preventDefault(); if (performance.now() - last > 800) fn(e); });
}

const uid = () => Math.random().toString(36).slice(2, 10);

/* A copied page, kept while Obsidian is open so it can be pasted into any notebook. Strokes and
   items are never changed in place, so copying the lists is a full copy. */
let pageClip = null;
function copyPage(page) {
  const q = Object.assign({}, page, { id: uid(), strokes: page.strokes.slice() });
  if (page.items) q.items = page.items.slice();
  delete q.mark;
  return q;
}
const r2 = (v) => Math.round(v * 100) / 100;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
/* Rubber band: past the edge at lo / hi, a value moves less and less the further it is pulled (the
   way iOS scroll views stretch); D is how far it could ever stretch. */
const stretch = (d, D) => (1 - 1 / ((d * 0.55) / D + 1)) * D;
const rubber = (v, lo, hi, D) => (v < lo ? lo - stretch(lo - v, D) : v > hi ? hi + stretch(v - hi, D) : v);

/* opts.board makes a whiteboard: one page with no edges. (w and h are then only the size used to
   place things like pictures and text boxes, never a border.) */
function newNotebook(prefs, opts) {
  const o = Object.assign({ template: prefs.template, landscape: prefs.landscape }, opts);
  const nb = {
    version: 2,
    w: o.landscape ? A4[1] : A4[0],
    h: o.landscape ? A4[0] : A4[1],
    spacing: prefs.spacing, paper: prefs.paper,
    pages: [{ id: uid(), tpl: o.template, strokes: [] }],
    pics: {},
  };
  if (o.board) nb.board = true;
  return nb;
}

/* The smallest box around everything on a page, or null when it is empty. */
function contentBox(page) {
  let b = null;
  for (const o of page.strokes.concat(page.items || [])) {
    const q = boxOf(o);
    if (!b) b = Object.assign({}, q);
    else { b.x0 = Math.min(b.x0, q.x0); b.y0 = Math.min(b.y0, q.y0); b.x1 = Math.max(b.x1, q.x1); b.y1 = Math.max(b.y1, q.y1); }
  }
  return b;
}

/* Pictures live inside the notebook: nb.pics maps an id to the picture as a data: URL, and a picture
   on a page has src 'pic:<id>'. The id is a fingerprint of the picture, so the same picture pasted
   twice is stored once. (Older notebooks link to picture files in the vault instead; those still work.) */
const PIC = 'pic:';
function picId(data) {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i += 7) { h ^= data.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36) + data.length.toString(36);
}

/* ------------------------------------------------------------------ */
/* File format                                                         */
/* ------------------------------------------------------------------ */

/* In memory a stroke is { t, c, w, p: [x, y, pressure, x, y, pressure, ...] }.
   On disk (version 2) the points are packed into a short string: every number is an integer
   (coordinates in 1/32 pt, pressure in 1/100), stored as the difference from the previous point
   and written as base64 digits, 5 bits each (the same trick as JS source maps). Pen colour and
   width live once in a shared `styles` table. This is about a fifth of the size of plain JSON
   numbers. Version 1 files (plain JSON numbers under `pages`) are still read. */
const Q = 32;
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64I = new Int8Array(128).fill(-1);
for (let i = 0; i < 64; i++) B64I[B64.charCodeAt(i)] = i;

function packPoints(p) {
  let out = '';
  const put = (v) => {
    let z = v < 0 ? -2 * v - 1 : 2 * v;
    do { const d = z % 32; z = (z - d) / 32; out += B64[z ? d + 32 : d]; } while (z);
  };
  const uni = uniform(p);
  put(uni ? Math.round(p[2] * 100) : -1);     // one pressure for the whole stroke, or -1: one per point
  let px = 0, py = 0, pp = 0;
  for (let i = 0; i < p.length; i += 3) {
    const x = Math.round(p[i] * Q), y = Math.round(p[i + 1] * Q);
    put(x - px); put(y - py); px = x; py = y;
    if (!uni) { const r = Math.round(p[i + 2] * 100); put(r - pp); pp = r; }
  }
  return out;
}

function unpackPoints(str) {
  if (typeof str !== 'string') return null;
  const v = [];
  let acc = 0, mul = 1;
  for (let i = 0; i < str.length; i++) {
    const d = B64I[str.charCodeAt(i)];
    if (!(d >= 0)) return null;
    acc += (d & 31) * mul;
    if (d & 32) mul *= 32;
    else { v.push(acc % 2 ? -(acc + 1) / 2 : acc / 2); acc = 0; mul = 1; }
  }
  const uni = v[0] >= 0, step = uni ? 2 : 3;
  if (mul !== 1 || v.length < 1 + step || (v.length - 1) % step) return null;
  const p = [];
  let x = 0, y = 0, pr = uni ? v[0] : 0;
  for (let i = 1; i < v.length; i += step) {
    x += v[i]; y += v[i + 1];
    if (!uni) pr += v[i + 2];
    p.push(x / Q, y / Q, pr / 100);
  }
  return p;
}

const num = (v, d) => (Number.isFinite(+v) ? +v : d);

/* Text boxes { k:'text', x, y, w, size, c, text, rot } and pictures { k:'img', x, y, w, h, src, rot }:
   x, y is the top-left corner before rotation; rot (radians) turns the box about its centre. */
function cleanItem(it) {
  if (!it || typeof it !== 'object') return null;
  const base = { x: r2(num(it.x, 0)), y: r2(num(it.y, 0)), rot: num(it.rot, 0) };
  if (it.k === 'text' && typeof it.text === 'string') {
    return Object.assign({ k: 'text' }, base, { w: Math.max(20, r2(num(it.w, 200))), size: clamp(r2(num(it.size, 16)), 2, 400), c: String(it.c || '#1a1a1a'), text: it.text });
  }
  if (it.k === 'img' && typeof it.src === 'string') {
    const w = num(it.w, 0), h = num(it.h, 0);
    if (!(w > 0 && h > 0)) return null;
    return Object.assign({ k: 'img' }, base, { w: r2(w), h: r2(h), src: it.src });
  }
  return null;
}

const packCache = new WeakMap();              // strokes are never changed in place once on a page

function serializeNotebook(nb) {
  const styles = [], index = new Map(), pics = {};
  let hasItems = false, hasPics = false;
  const pg = nb.pages.map((page) => {
    const o = { id: page.id, tpl: page.tpl };
    if (page.bg) o.bg = page.bg;
    if (page.items && page.items.length) {
      o.items = page.items; hasItems = true;
      // Only pictures still on a page are saved (ones deleted earlier stay in memory for undo).
      for (const it of page.items) {
        const data = it.k === 'img' && it.src.startsWith(PIC) && nb.pics && nb.pics[it.src.slice(PIC.length)];
        if (data) { pics[it.src.slice(PIC.length)] = data; hasPics = true; }
      }
    }
    if (page.mark) { o.mark = 1; hasItems = true; }
    o.ink = [];
    for (const s of page.strokes) {
      const key = s.t + '|' + s.c + '|' + s.w;
      let i = index.get(key);
      if (i === undefined) { i = styles.length; index.set(key, i); styles.push([s.t === 'highlighter' ? 1 : 0, s.c, s.w]); }
      let str = packCache.get(s);
      if (str === undefined) { str = packPoints(s.p); packCache.set(s, str); }
      o.ink.push(i, str);
    }
    return o;
  });
  // The page list is called `pg`, not `pages`, so an older copy of the plugin on another device
  // refuses the file (and leaves it untouched) instead of opening it as an empty notebook.
  // Text boxes, pictures and bookmarks need version 3; without them the file stays readable by version 2
  // plugins. Pictures stored inside the notebook need version 4, so an older plugin on another device
  // refuses the file instead of saving over it without them.
  // Whiteboards need version 5: an older plugin would show only one page-sized corner of the board.
  const o = { version: nb.board ? 5 : hasPics ? 4 : hasItems ? 3 : 2, w: nb.w, h: nb.h, spacing: nb.spacing, paper: nb.paper, styles, pg };
  if (nb.board) o.board = 1;
  if (hasPics) o.pics = pics;
  return JSON.stringify(o);
}

function parseNotebook(text, prefs) {
  if (!text || !text.trim()) return newNotebook(prefs);
  const d = JSON.parse(text);
  if (!d || typeof d !== 'object') throw new Error('Not an Inknote notebook');
  if (d.version > 5) throw new Error('it was made by a newer version of Inknote — update the plugin on this device');
  const v2 = Array.isArray(d.pg);
  if (!v2 && !Array.isArray(d.pages)) throw new Error('Not an Inknote notebook');
  const nb = {
    version: 2, w: +d.w || A4[0], h: +d.h || A4[1],
    spacing: +d.spacing || 5 * MM, paper: PAPERS[d.paper] ? d.paper : 'white', pages: [], pics: {},
  };
  if (d.board) nb.board = true;
  if (d.pics && typeof d.pics === 'object') {
    for (const id in d.pics) if (typeof d.pics[id] === 'string' && d.pics[id].startsWith('data:image/')) nb.pics[id] = d.pics[id];
  }
  const styles = Array.isArray(d.styles) ? d.styles : [];
  for (const src of v2 ? d.pg : d.pages) {
    if (!src) continue;
    const page = { id: src.id || uid(), tpl: TEMPLATES[src.tpl] ? src.tpl : 'squared', strokes: [] };
    if (src.bg && typeof src.bg.src === 'string' && src.bg.n >= 1) page.bg = { src: src.bg.src, n: src.bg.n };   // imported PDF page
    if (src.mark) page.mark = true;                      // bookmarked page
    if (Array.isArray(src.items)) {
      const items = src.items.map(cleanItem).filter(Boolean);
      if (items.length) page.items = items;
    }
    if (v2) {
      const ink = Array.isArray(src.ink) ? src.ink : [];
      for (let i = 0; i + 1 < ink.length; i += 2) {
        const st = styles[ink[i]], p = unpackPoints(ink[i + 1]);
        if (!Array.isArray(st) || !p) continue;
        const s = { t: st[0] ? 'highlighter' : 'pen', c: String(st[1]), w: +st[2] || 1, p };
        packCache.set(s, ink[i + 1]);
        page.strokes.push(s);
      }
    } else if (Array.isArray(src.strokes)) {
      for (const s of src.strokes) {
        if (!s || !Array.isArray(s.p) || s.p.length < 3 || s.p.length % 3) continue;
        const n = { t: s.t === 'highlighter' ? 'highlighter' : 'pen', c: String(s.c), w: +s.w || 1, p: s.p };
        n.p = simplify(n);                    // older notebooks kept every pencil sample
        page.strokes.push(n);
      }
    } else continue;
    nb.pages.push(page);
  }
  if (!nb.pages.length) nb.pages.push({ id: uid(), tpl: prefs.template, strokes: [] });
  if (nb.board) nb.pages.length = 1;                    // a whiteboard is a single endless page
  return nb;
}

/* ------------------------------------------------------------------ */
/* Geometry                                                            */
/* ------------------------------------------------------------------ */

function ptsBox(p, step) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < p.length; i += step) {
    const x = p[i], y = p[i + 1];
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}

const boxCache = new WeakMap();
function strokeBox(s) {
  let b = boxCache.get(s);
  if (!b) {
    b = ptsBox(s.p, 3);
    b.x0 -= s.w; b.y0 -= s.w; b.x1 += s.w; b.y1 += s.w;
    boxCache.set(s, b);
  }
  return b;
}

function segDist2(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const qx = ax + t * dx - px, qy = ay + t * dy - py;
  return qx * qx + qy * qy;
}

function strokeNear(s, x, y, r) {
  const b = strokeBox(s);
  if (x < b.x0 - r || x > b.x1 + r || y < b.y0 - r || y > b.y1 + r) return false;
  const p = s.p, rr = (r + s.w / 2) * (r + s.w / 2);
  if (p.length === 3) return (p[0] - x) * (p[0] - x) + (p[1] - y) * (p[1] - y) <= rr;
  for (let i = 3; i < p.length; i += 3) {
    if (segDist2(x, y, p[i - 3], p[i - 2], p[i], p[i + 1]) <= rr) return true;
  }
  return false;
}

function pathLength(p, step) {
  let l = 0;
  for (let i = step; i < p.length; i += step) l += Math.hypot(p[i] - p[i - step], p[i + 1] - p[i - step + 1]);
  return l;
}

function inPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i], yi = poly[i + 1], xj = poly[j], yj = poly[j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/* Counts direction reversals along one axis, ignoring wiggles smaller than `min`. */
function reversals(p, axis, min) {
  let dir = 0, ext = p[axis], count = 0;
  for (let i = 3; i < p.length; i += 3) {
    const v = p[i + axis];
    if (dir === 0) {
      if (Math.abs(v - ext) > min) { dir = v > ext ? 1 : -1; ext = v; }
    } else if (dir > 0) {
      if (v > ext) ext = v; else if (ext - v > min) { count++; dir = -1; ext = v; }
    } else {
      if (v < ext) ext = v; else if (v - ext > min) { count++; dir = 1; ext = v; }
    }
  }
  return count;
}

/* A scribble is a dense back-and-forth zigzag: lots of ink in a small box, several reversals. */
function isScribble(p) {
  if (p.length < 45) return false;
  const b = ptsBox(p, 3), diag = Math.hypot(b.x1 - b.x0, b.y1 - b.y0);
  if (diag < 6 || pathLength(p, 3) < diag * 3.5) return false;
  const min = Math.max(3, diag * 0.15);
  return Math.max(reversals(p, 0, min), reversals(p, 1, min)) >= 4;
}

/* A stroke is scribbled out only when most of it is covered by the scribble — at least 45% of
   its points lie close to the scribble's path — so ink that is merely touched survives. */
function scribbleHits(p, s) {
  const b = strokeBox(s), pb = ptsBox(p, 3);
  if (b.x1 < pb.x0 || b.x0 > pb.x1 || b.y1 < pb.y0 || b.y0 > pb.y1) return false;
  const q = s.p, n = q.length / 3, d = Math.max(3, s.w / 2 + 2.5), dd = d * d;
  let covered = 0;
  for (let i = 0; i < q.length; i += 3) {
    const x = q[i], y = q[i + 1];
    if (x < pb.x0 - d || x > pb.x1 + d || y < pb.y0 - d || y > pb.y1 + d) continue;
    for (let j = 3; j < p.length; j += 3) {
      if (segDist2(x, y, p[j - 3], p[j - 2], p[j], p[j + 1]) <= dd) { covered++; break; }
    }
  }
  return covered / n >= 0.45;
}

/* Thins out a finished stroke. Pencils report far more points than the shape needs; this keeps
   only those that matter (Ramer–Douglas–Peucker over x, y and line width), plus the immediate
   neighbours of every sharp turn so that corners are drawn exactly as tight as before. */
const SIMPLIFY_EPS = 0.06, SIMPLIFY_CORNER = 0.3;
function simplify(s) {
  const p = s.p, n = p.length / 3;
  if (n < 4) return p;
  const zk = s.t === 'highlighter' ? 0 : 0.6 * s.w;   // pressure -> half line width
  const keep = new Uint8Array(n), stack = [0, n - 1];
  keep[0] = keep[n - 1] = 1;
  while (stack.length) {
    const b = stack.pop(), a = stack.pop();
    if (b - a < 2) continue;
    const ax = p[3 * a], ay = p[3 * a + 1], az = p[3 * a + 2] * zk;
    const dx = p[3 * b] - ax, dy = p[3 * b + 1] - ay, dz = p[3 * b + 2] * zk - az, l2 = dx * dx + dy * dy + dz * dz;
    let worst = 0, at = -1;
    for (let i = a + 1; i < b; i++) {
      const ex = p[3 * i] - ax, ey = p[3 * i + 1] - ay, ez = p[3 * i + 2] * zk - az;
      let t = l2 ? (ex * dx + ey * dy + ez * dz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = ex - t * dx, qy = ey - t * dy, qz = ez - t * dz, d = qx * qx + qy * qy + qz * qz;
      if (d > worst) { worst = d; at = i; }
    }
    if (worst > SIMPLIFY_EPS * SIMPLIFY_EPS) { keep[at] = 1; stack.push(a, at, at, b); }
  }
  const kept = [];
  for (let i = 0; i < n; i++) if (keep[i]) kept.push(i);
  for (let k = 1; k < kept.length - 1; k++) {
    const a = 3 * kept[k - 1], c = 3 * kept[k], b = 3 * kept[k + 1];
    if (segDist2(p[c], p[c + 1], p[a], p[a + 1], p[b], p[b + 1]) > SIMPLIFY_CORNER * SIMPLIFY_CORNER) keep[kept[k] - 1] = keep[kept[k] + 1] = 1;
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(p[3 * i], p[3 * i + 1], p[3 * i + 2]);
  return out.length === p.length ? p : out;
}

/* Precise eraser: removes the parts of stroke `s` that lie under the circle (cx, cy, R) and returns
   what is left as new strokes — or null if the circle does not touch it. The cut is made half a
   line width outside the circle, so the rounded ends of the remaining ink just touch its edge. */
function cutStroke(s, cx, cy, R) {
  const b = strokeBox(s);
  if (cx < b.x0 - R || cx > b.x1 + R || cy < b.y0 - R || cy > b.y1 + R) return null;
  const p = s.p, r = R + s.w / 2, rr = r * r;
  if (p.length === 3) return (p[0] - cx) * (p[0] - cx) + (p[1] - cy) * (p[1] - cy) <= rr ? [] : null;
  const out = [];
  let cur = [], cut = false;
  for (let i = 3; i < p.length; i += 3) {
    const x0 = p[i - 3], y0 = p[i - 2], p0 = p[i - 1], dx = p[i] - x0, dy = p[i + 1] - y0, dp = p[i + 2] - p0;
    const ax = x0 - cx, ay = y0 - cy;
    const A = dx * dx + dy * dy, B = ax * dx + ay * dy, C = ax * ax + ay * ay - rr;
    let t0 = 1, t1 = 0;                              // the part of this segment inside the circle
    if (A < 1e-9) { if (C <= 0) { t0 = 0; t1 = 1; } }
    else {
      const D = B * B - A * C;
      if (D > 0) { const q = Math.sqrt(D); t0 = Math.max(0, (-B - q) / A); t1 = Math.min(1, (-B + q) / A); }
    }
    if (t0 >= t1) {                                  // untouched
      if (!cur.length) cur.push(x0, y0, p0);
      cur.push(p[i], p[i + 1], p[i + 2]);
      continue;
    }
    cut = true;
    if (t0 > 0) {
      if (!cur.length) cur.push(x0, y0, p0);
      cur.push(r2(x0 + dx * t0), r2(y0 + dy * t0), r2(p0 + dp * t0));
    }
    if (cur.length) { out.push(cur); cur = []; }
    if (t1 < 1) cur.push(r2(x0 + dx * t1), r2(y0 + dy * t1), r2(p0 + dp * t1), p[i], p[i + 1], p[i + 2]);
  }
  if (!cut) return null;
  if (cur.length) out.push(cur);
  return out.filter((q) => q.length >= 6 && pathLength(q, 3) > 0.25).map((q) => Object.assign({}, s, { p: q }));
}

/* Recognises a straight line { k:'line', ax, ay, bx, by, pr }, a circle / ellipse
   { k:'ell', cx, cy, rx, ry, rot, pr } or a rectangle { k:'rect', cx, cy, hx, hy, rot, pr } in the
   points p, or returns null. */
function recognizeShape(p) {
  const n = p.length / 3;
  if (n < 3) return null;
  const len = pathLength(p, 3);
  if (len < 12) return null;
  // The corrected shape keeps the average pressure it was drawn with, so it stays the same thickness.
  let pr = 0;
  for (let i = 2; i < p.length; i += 3) pr += p[i];
  pr = r2(pr / n);
  const ax = p[0], ay = p[1], bx = p[p.length - 3], by = p[p.length - 2];
  const chord = Math.hypot(bx - ax, by - ay);
  // A line: the ink is nearly as short as the straight path from start to end. 0.8 lets fairly
  // rough lines through; anything that bends a lot or doubles back is not a line.
  if (chord / len > 0.8) {
    // ...and no part of it bows away from the straight path: a "{", "(" or "S" is nearly as short
    // as its chord too, but its middle sits well off to one side.
    let dev = 0;
    for (let i = 3; i < p.length - 3; i += 3) dev = Math.max(dev, Math.abs((bx - ax) * (ay - p[i + 1]) - (ax - p[i]) * (by - ay)) / chord);
    if (dev <= Math.max(1.2, 0.07 * chord)) return { k: 'line', ax, ay, bx, by, pr };
  }
  // A long, shaky line: the tremor makes the ink much longer than the line, so test the line with
  // the shake evened out instead. Shapes like "S", "(" or "~" are smooth already and stay as drawn.
  if (chord > 40 && chord / len > 0.62 && wobblyLine(p, len, ax, ay, bx, by, chord)) return { k: 'line', ax, ay, bx, by, pr };
  if (chord / len < 0.3) {
    const b = ptsBox(p, 3);
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    let rx = (b.x1 - b.x0) / 2, ry = (b.y1 - b.y0) / 2;
    if (rx < 4 || ry < 4) return null;
    // Must actually go most of the way round, so a "C" or "U" isn't turned into a closed shape.
    let turn = 0;
    for (let i = 3; i < p.length; i += 3) {
      let d = Math.atan2(p[i + 1] - cy, p[i] - cx) - Math.atan2(p[i - 2] - cy, p[i - 3] - cx);
      if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
      turn += d;
    }
    if (Math.abs(turn) < Math.PI * 1.6) return null;
    // Circle or rectangle: whichever outline the ink stays closer to.
    let err = 0;
    for (let i = 0; i < p.length; i += 3) err += Math.abs(Math.hypot((p[i] - cx) / rx, (p[i + 1] - cy) / ry) - 1);
    err /= n;
    const rect = fitRect(p, pr);
    if (rect && rect.err < err && rect.err < 0.09) return rect.sh;
    if (err > 0.15) return null;
    if (Math.abs(rx - ry) / Math.max(rx, ry) < 0.18) rx = ry = (rx + ry) / 2;
    return { k: 'ell', cx, cy, rx, ry, rot: 0, pr };
  }
  return null;
}

/* The rectangle the points p hug most closely, turned to whichever angle gives the smallest box
   (straightened if it is nearly level), with how far the ink strays from its outline on average
   (as a share of its size). */
function fitRect(p, pr) {
  let best = null;
  for (let deg = -45; deg < 45; deg++) {
    const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      const u = p[i] * c + p[i + 1] * s, v = -p[i] * s + p[i + 1] * c;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) best = { area, a, u0, u1, v0, v1 };
  }
  if (Math.abs(best.a) < 7 * Math.PI / 180) {              // nearly level: make it exactly level
    const b = ptsBox(p, 3);
    best = { a: 0, u0: b.x0, u1: b.x1, v0: b.y0, v1: b.y1 };
  }
  const c = Math.cos(best.a), s = Math.sin(best.a);
  let hx = (best.u1 - best.u0) / 2, hy = (best.v1 - best.v0) / 2, mu = (best.u0 + best.u1) / 2, mv = (best.v0 + best.v1) / 2;
  if (hx < 4 || hy < 4) return null;
  // Put each side through the middle of the ink along it, not its outermost wobble: average the
  // points near that side, leaving out the corners.
  const side = [[], [], [], []];
  for (let i = 0; i < p.length; i += 3) {
    const u = p[i] * c + p[i + 1] * s - mu, v = -p[i] * s + p[i + 1] * c - mv;
    if (Math.abs(v) < hy * 0.7) { if (u > hx * 0.6) side[1].push(u); else if (u < -hx * 0.6) side[3].push(u); }
    if (Math.abs(u) < hx * 0.7) { if (v > hy * 0.6) side[2].push(v); else if (v < -hy * 0.6) side[0].push(v); }
  }
  const avg = (q, d) => (q.length ? q.reduce((x, y) => x + y, 0) / q.length : d);
  const r = avg(side[1], hx), l = avg(side[3], -hx), bt = avg(side[2], hy), tp = avg(side[0], -hy);
  mu += (r + l) / 2; mv += (bt + tp) / 2; hx = (r - l) / 2; hy = (bt - tp) / 2;
  if (hx < 4 || hy < 4) return null;
  let err = 0;
  for (let i = 0; i < p.length; i += 3) {
    const x = Math.abs(p[i] * c + p[i + 1] * s - mu), y = Math.abs(-p[i] * s + p[i + 1] * c - mv);
    err += x <= hx && y <= hy ? Math.min(hx - x, hy - y) : Math.hypot(Math.max(0, x - hx), Math.max(0, y - hy));
  }
  err /= (p.length / 3) * ((hx + hy) / 2);
  return { err, sh: { k: 'rect', cx: mu * c - mv * s, cy: mu * s + mv * c, hx, hy, rot: best.a, pr } };
}

function shapePts(sh) {
  if (sh.k === 'line') return [r2(sh.ax), r2(sh.ay), sh.pr, r2(sh.bx), r2(sh.by), sh.pr];
  if (sh.k === 'rect') {
    // Starts mid-way along the top edge so the join is on a straight side; points just either side
    // of each corner keep the corners sharp (the ink is drawn as curves through its points).
    const c = Math.cos(sh.rot), s = Math.sin(sh.rot), hx = sh.hx, hy = sh.hy, d = Math.min(0.6, 0.05 * Math.min(hx, hy));
    const loc = [[0, -hy], [hx - d, -hy], [hx, -hy], [hx, -hy + d], [hx, hy - d], [hx, hy], [hx - d, hy],
      [-hx + d, hy], [-hx, hy], [-hx, hy - d], [-hx, -hy + d], [-hx, -hy], [-hx + d, -hy], [0, -hy]];
    const out = [];
    for (const [x, y] of loc) out.push(r2(sh.cx + x * c - y * s), r2(sh.cy + x * s + y * c), sh.pr);
    return out;
  }
  const out = [], steps = 72, c = Math.cos(sh.rot), s = Math.sin(sh.rot);
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2, x = sh.rx * Math.cos(a), y = sh.ry * Math.sin(a);
    out.push(r2(sh.cx + x * c - y * s), r2(sh.cy + x * s + y * c), sh.pr);
  }
  return out;
}

/* Whether the points p (len long) are a straight line once a hand's shake is evened out: the path is
   resampled evenly and each point averaged with its neighbours over about a sixth of its length.
   Shake (many small waves) averages away; a real bend, which is longer than that, doesn't. */
function wobblyLine(p, len, ax, ay, bx, by, chord) {
  const N = 120, step = len / N, q = [];
  let j = 3, run = 0;                                  // run: path length up to point j-3
  for (let k = 0; k <= N; k++) {
    const want = k * step;
    while (j < p.length - 3 && run + Math.hypot(p[j] - p[j - 3], p[j + 1] - p[j - 2]) < want) { run += Math.hypot(p[j] - p[j - 3], p[j + 1] - p[j - 2]); j += 3; }
    const seg = Math.hypot(p[j] - p[j - 3], p[j + 1] - p[j - 2]) || 1, t = clamp((want - run) / seg, 0, 1);
    q.push(p[j - 3] + (p[j] - p[j - 3]) * t, p[j - 2] + (p[j + 1] - p[j - 2]) * t);
  }
  const W = Math.round(N / 12);                        // averages over 2W+1 points: 1/6 of the path
  let dev = 0, sl = 0, px = 0, py = 0;
  for (let k = 0; k <= N; k++) {
    let x = 0, y = 0, n = 0;
    for (let m = Math.max(0, k - W); m <= Math.min(N, k + W); m++) { x += q[2 * m]; y += q[2 * m + 1]; n++; }
    x /= n; y /= n;
    if (k) sl += Math.hypot(x - px, y - py);
    px = x; py = y;
    dev = Math.max(dev, Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / chord);
  }
  // Evened out, it runs nearly straight from end to end and never strays far from the line.
  return dev <= 0.06 * chord && sl < chord * 1.08;
}

/* Returns corrected points for a straight line, circle/ellipse or rectangle, or null. */
function recognize(p) {
  const sh = recognizeShape(p);
  return sh ? shapePts(sh) : null;
}

/* ------------------------------------------------------------------ */
/* Rendering (shared by screen, PNG and PDF)                           */
/* ------------------------------------------------------------------ */

function templateGeom(nb, page) {
  const lines = [], dots = [], s = nb.spacing, w = nb.w, h = nb.h;
  if (page.tpl === 'squared') {
    for (let x = s; x < w - 1; x += s) lines.push(x, 0, x, h);
    for (let y = s; y < h - 1; y += s) lines.push(0, y, w, y);
  } else if (page.tpl === 'lined') {
    const L = s * 1.5;
    for (let y = L * 2; y < h - L / 2; y += L) lines.push(0, y, w, y);
  } else if (page.tpl === 'dotted') {
    for (let x = s; x < w - 1; x += s) for (let y = s; y < h - 1; y += s) dots.push(x, y);
  }
  return { lines, dots };
}

/* Canvases drawn for the screen carry ctx.dark when the page is shown dark; export canvases never do. */
function drawTemplate(ctx, nb, page) {
  const paper = ctx.dark ? DARK_PAPER : PAPERS[nb.paper] || PAPERS.white, g = templateGeom(nb, page);
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = paper.bg; ctx.fillRect(0, 0, nb.w, nb.h);
  ctx.strokeStyle = paper.line; ctx.lineWidth = 0.5; ctx.lineCap = 'butt';
  ctx.beginPath();
  for (let i = 0; i < g.lines.length; i += 4) { ctx.moveTo(g.lines[i], g.lines[i + 1]); ctx.lineTo(g.lines[i + 2], g.lines[i + 3]); }
  ctx.stroke();
  ctx.fillStyle = paper.dot;
  for (let i = 0; i < g.dots.length; i += 2) ctx.fillRect(g.dots[i] - 0.6, g.dots[i + 1] - 0.6, 1.2, 1.2);
}

const widthAt = (s, pr) => s.w * (0.4 + 1.2 * pr);

function uniform(p) {
  for (let i = 5; i < p.length; i += 3) if (p[i] !== p[2]) return false;
  return true;
}

/* A stroke with n points is n smooth pieces: a short lead-in line, quadratic curves between
   segment midpoints (control = the real point), and a lead-out line. piece() -> [x0,y0,cx,cy,x1,y1,pressure] */
const PC = new Float64Array(7);
function piece(p, j) {
  const n = p.length / 3;
  if (j === 0) {
    PC[0] = p[0]; PC[1] = p[1]; PC[4] = (p[0] + p[3]) / 2; PC[5] = (p[1] + p[4]) / 2;
    PC[2] = (PC[0] + PC[4]) / 2; PC[3] = (PC[1] + PC[5]) / 2; PC[6] = p[2];
  } else if (j === n - 1) {
    const a = 3 * (n - 2), b = 3 * (n - 1);
    PC[0] = (p[a] + p[b]) / 2; PC[1] = (p[a + 1] + p[b + 1]) / 2; PC[4] = p[b]; PC[5] = p[b + 1];
    PC[2] = (PC[0] + PC[4]) / 2; PC[3] = (PC[1] + PC[5]) / 2; PC[6] = p[b + 2];
  } else {
    const a = 3 * (j - 1), c = 3 * j, b = 3 * (j + 1);
    PC[0] = (p[a] + p[c]) / 2; PC[1] = (p[a + 1] + p[c + 1]) / 2;
    PC[2] = p[c]; PC[3] = p[c + 1];
    PC[4] = (p[c] + p[b]) / 2; PC[5] = (p[c + 1] + p[b + 1]) / 2; PC[6] = p[c + 2];
  }
  return PC;
}

function drawStroke(ctx, s) {
  const p = s.p, n = p.length / 3;
  if (!n) return;
  const hl = s.t === 'highlighter', col = ctx.dark && !hl ? darkInk(s.c) : s.c;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = col; ctx.fillStyle = col;
  // Highlighter tints what is under it: darkening on light paper, brightening on a dark page.
  if (hl) { ctx.globalAlpha = ctx.dark ? 0.55 : HL_ALPHA; ctx.globalCompositeOperation = ctx.dark ? 'screen' : 'multiply'; }
  if (n === 1) {
    ctx.beginPath(); ctx.arc(p[0], p[1], (hl ? s.w : widthAt(s, p[2])) / 2, 0, Math.PI * 2); ctx.fill();
  } else if (hl || uniform(p)) {
    ctx.lineWidth = hl ? s.w : widthAt(s, p[2]);
    ctx.beginPath();
    for (let j = 0; j < n; j++) {
      const c = piece(p, j);
      if (j === 0) ctx.moveTo(c[0], c[1]);
      ctx.quadraticCurveTo(c[2], c[3], c[4], c[5]);
    }
    ctx.stroke();
  } else {
    // Pressure changes the width along the stroke. Pieces whose widths are within about 5% of each
    // other are drawn as one path, so a stroke takes a few drawing calls instead of one per point
    // (the steps are far too small to see).
    let bucket = null;
    for (let j = 0; j < n; j++) {
      const c = piece(p, j), w = widthAt(s, c[6]), k = Math.round(Math.log(w) * 20);
      if (k !== bucket) {
        if (bucket !== null) ctx.stroke();
        bucket = k; ctx.lineWidth = w;
        ctx.beginPath(); ctx.moveTo(c[0], c[1]);
      }
      ctx.quadraticCurveTo(c[2], c[3], c[4], c[5]);
    }
    ctx.stroke();
  }
  if (hl) { ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; }
}

/* ---------- text boxes and pictures ---------- */

const TEXT_FONT = 'Helvetica, Arial, sans-serif', TEXT_LH = 1.3, TEXT_PAD = 3;
let measureCtx = null;
const layoutCache = new WeakMap();

function wrapPara(ctx, para, max, out) {
  let line = '';
  for (let tok of para.match(/\S+|\s+/g) || []) {
    if (/^\s/.test(tok)) { if (line) line += tok.replace(/\t/g, '    '); continue; }
    if (ctx.measureText(line + tok).width <= max) { line += tok; continue; }
    if (line.trim()) { out.push(line.trimEnd()); line = ''; }
    while (tok.length > 1 && ctx.measureText(tok).width > max) {     // a word wider than the box
      let n = tok.length - 1;
      while (n > 1 && ctx.measureText(tok.slice(0, n)).width > max) n--;
      out.push(tok.slice(0, n)); tok = tok.slice(n);
    }
    line = tok;
  }
  out.push(line.trimEnd());
}

/* Lines of a text box, wrapped to its width, and the box height. */
function textLayout(it) {
  let L = layoutCache.get(it);
  if (L) return L;
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  measureCtx.font = `${it.size}px ${TEXT_FONT}`;
  const lines = [];
  for (const para of it.text.split('\n')) wrapPara(measureCtx, para, Math.max(1, it.w - 2 * TEXT_PAD), lines);
  L = { lines, h: 2 * TEXT_PAD + lines.length * it.size * TEXT_LH };
  layoutCache.set(it, L);
  return L;
}

const itemH = (it) => (it.k === 'text' ? textLayout(it).h : it.h);

/* Width of the widest line of a text box as laid out (the words, not the box). */
function textWidth(it) {
  const L = textLayout(it);
  measureCtx.font = `${it.size}px ${TEXT_FONT}`;
  let w = 0;
  for (const ln of L.lines) w = Math.max(w, measureCtx.measureText(ln).width);
  return w;
}

/* Maps a point given in the item's unrotated frame onto the page. */
function itemPt(it, x, y) {
  const h = itemH(it), cx = it.x + it.w / 2, cy = it.y + h / 2;
  if (!it.rot) return [x, y];
  const c = Math.cos(it.rot), s = Math.sin(it.rot), dx = x - cx, dy = y - cy;
  return [cx + c * dx - s * dy, cy + s * dx + c * dy];
}

function itemBox(it) {
  let b = boxCache.get(it);
  if (!b) {
    const h = itemH(it), pts = [itemPt(it, it.x, it.y), itemPt(it, it.x + it.w, it.y), itemPt(it, it.x + it.w, it.y + h), itemPt(it, it.x, it.y + h)];
    b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const [x, y] of pts) { b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x); b.y1 = Math.max(b.y1, y); }
    boxCache.set(it, b);
  }
  return b;
}

const boxOf = (o) => (o.p ? strokeBox(o) : itemBox(o));

function itemCenter(it) { return [it.x + it.w / 2, it.y + itemH(it) / 2]; }

function itemHit(it, x, y, m) {
  const [cx, cy] = itemCenter(it), c = Math.cos(-(it.rot || 0)), s = Math.sin(-(it.rot || 0));
  const dx = x - cx, dy = y - cy, lx = c * dx - s * dy, ly = s * dx + c * dy;
  return Math.abs(lx) <= it.w / 2 + m && Math.abs(ly) <= itemH(it) / 2 + m;
}

function withItemFrame(ctx, it, fn) {
  ctx.save();
  if (it.rot) {
    const [cx, cy] = itemCenter(it);
    ctx.translate(cx, cy); ctx.rotate(it.rot); ctx.translate(-cx, -cy);
  }
  fn();
  ctx.restore();
}

function drawText(ctx, it) {
  const L = textLayout(it);
  withItemFrame(ctx, it, () => {
    ctx.font = `${it.size}px ${TEXT_FONT}`; ctx.fillStyle = ctx.dark ? darkInk(it.c) : it.c; ctx.textBaseline = 'alphabetic';
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    L.lines.forEach((ln, i) => { if (ln) ctx.fillText(ln, it.x + TEXT_PAD, it.y + TEXT_PAD + it.size * (i * TEXT_LH + 1)); });
  });
}

/* img: a decoded image, or null while loading / if the file is missing (a grey box shows instead). */
function drawPicture(ctx, it, img) {
  withItemFrame(ctx, it, () => {
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    if (img) { ctx.drawImage(img, it.x, it.y, it.w, it.h); return; }
    ctx.fillStyle = '#ececef'; ctx.fillRect(it.x, it.y, it.w, it.h);
    ctx.strokeStyle = '#b8b8c0'; ctx.lineWidth = 1; ctx.strokeRect(it.x, it.y, it.w, it.h);
  });
}

/* Moves / scales / rotates an item by the affine matrix M (uniform scale k). */
function transformItem(it, M, k) {
  const [cx, cy] = itemCenter(it), h = itemH(it) * k, w = it.w * k;
  const nx = M[0] * cx + M[2] * cy + M[4], ny = M[1] * cx + M[3] * cy + M[5];
  let rot = (it.rot || 0) + Math.atan2(M[1], M[0]);
  rot = Math.atan2(Math.sin(rot), Math.cos(rot));
  if (Math.abs(rot) < 1e-4) rot = 0;
  const o = Object.assign({}, it, { x: r2(nx - w / 2), y: r2(ny - h / 2), w: r2(w), rot });
  if (it.k === 'text') o.size = r2(it.size * k); else o.h = r2(h);
  return o;
}

/* ------------------------------------------------------------------ */
/* PDF export — tiny hand-rolled vector PDF writer                     */
/* ------------------------------------------------------------------ */

const f2 = (v) => String(Math.round(v * 100) / 100);

function hexRgb(c) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c || '');
  if (!m) return '0 0 0';
  return [1, 2, 3].map((i) => f2(parseInt(m[i], 16) / 255)).join(' ');
}

function pdfStroke(o, s) {
  const p = s.p, n = p.length / 3, hl = s.t === 'highlighter';
  if (!n) return;
  if (hl) o.push('q /GH gs');
  o.push(hexRgb(s.c) + ' RG');
  if (n === 1) {
    o.push(`${f2(hl ? s.w : widthAt(s, p[2]))} w ${f2(p[0])} ${f2(p[1])} m ${f2(p[0] + 0.01)} ${f2(p[1])} l S`);
  } else {
    let cur = null;
    for (let j = 0; j < n; j++) {
      const c = piece(p, j);
      const w = (hl ? s.w : widthAt(s, c[6])).toFixed(1);
      if (w !== cur) {
        if (cur !== null) o.push('S');
        o.push(`${w} w ${f2(c[0])} ${f2(c[1])} m`);
        cur = w;
      }
      o.push(`${f2(c[0] + (2 / 3) * (c[2] - c[0]))} ${f2(c[1] + (2 / 3) * (c[3] - c[1]))} ` +
             `${f2(c[4] + (2 / 3) * (c[2] - c[4]))} ${f2(c[5] + (2 / 3) * (c[3] - c[5]))} ${f2(c[4])} ${f2(c[5])} c`);
    }
    o.push('S');
  }
  if (hl) o.push('Q');
}

/* PDF string in the standard WinAnsi encoding (Western European characters; anything else becomes ?). */
const WIN = { 0x20ac: 0x80, 0x2026: 0x85, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x2122: 0x99 };
function pdfText(str) {
  let o = '(';
  for (const ch of str) {
    let c = ch.codePointAt(0);
    if (c === 9) c = 32;
    if (c === 40 || c === 41 || c === 92) o += '\\' + ch;
    else if (c >= 32 && c < 127) o += ch;
    else {
      c = c >= 160 && c <= 255 ? c : WIN[c] || 63;
      o += '\\' + c.toString(8).padStart(3, '0');
    }
  }
  return o + ')';
}

/* bg: the imported PDF page as an image ({ fit }) or null; pics: Map picture src -> XObject name. */
function pdfPage(nb, page, bg, pics) {
  const o = [], paper = PAPERS[nb.paper] || PAPERS.white, g = templateGeom(nb, page), items = page.items || [];
  o.push(`1 0 0 -1 0 ${f2(nb.h)} cm`);                       // flip so y grows downward like the canvas
  o.push(`${hexRgb(paper.bg)} rg 0 0 ${f2(nb.w)} ${f2(nb.h)} re f`);
  if (g.lines.length) {
    o.push(`${hexRgb(paper.line)} RG 0.5 w`);
    for (let i = 0; i < g.lines.length; i += 4) o.push(`${f2(g.lines[i])} ${f2(g.lines[i + 1])} m ${f2(g.lines[i + 2])} ${f2(g.lines[i + 3])} l`);
    o.push('S');
  }
  if (g.dots.length) {
    o.push(`${hexRgb(paper.dot)} rg`);
    for (let i = 0; i < g.dots.length; i += 2) o.push(`${f2(g.dots[i] - 0.6)} ${f2(g.dots[i + 1] - 0.6)} 1.2 1.2 re`);
    o.push('f');
  }
  if (bg) {                                                   // imported PDF page, drawn upright
    const f = bg.fit;
    o.push(`q ${f2(f.w)} 0 0 ${f2(-f.h)} ${f2(f.x)} ${f2(f.y + f.h)} cm /Im0 Do Q`);
  }
  for (const it of items) {                                   // pictures (below the ink, like on screen)
    if (it.k !== 'img') continue;
    const c = Math.cos(it.rot || 0), sn = Math.sin(it.rot || 0), [cx, cy] = itemCenter(it), w = it.w, h = it.h;
    const name = pics && pics.get(it.src);
    if (name) {
      o.push(`q ${f2(w * c)} ${f2(w * sn)} ${f2(h * sn)} ${f2(-h * c)} ${f2(cx - (w / 2) * c - (h / 2) * sn)} ${f2(cy - (w / 2) * sn + (h / 2) * c)} cm /${name} Do Q`);
    } else {
      const p = [[it.x, it.y], [it.x + w, it.y], [it.x + w, it.y + h], [it.x, it.y + h]].map(([x, y]) => itemPt(it, x, y));
      o.push(`0.93 0.93 0.94 rg ${f2(p[0][0])} ${f2(p[0][1])} m ${p.slice(1).map((q) => `${f2(q[0])} ${f2(q[1])} l`).join(' ')} h f`);
    }
  }
  for (const it of items) {                                   // text boxes
    if (it.k !== 'text') continue;
    const L = textLayout(it), c = Math.cos(it.rot || 0), sn = Math.sin(it.rot || 0);
    o.push(`BT /F1 ${f2(it.size)} Tf ${hexRgb(it.c)} rg`);
    L.lines.forEach((ln, i) => {
      if (!ln) return;
      const [x, y] = itemPt(it, it.x + TEXT_PAD, it.y + TEXT_PAD + it.size * (i * TEXT_LH + 1));
      o.push(`${f2(c)} ${f2(sn)} ${f2(sn)} ${f2(-c)} ${f2(x)} ${f2(y)} Tm ${pdfText(ln)} Tj`);
    });
    o.push('ET');
  }
  o.push('1 J 1 j');
  for (const s of page.strokes) pdfStroke(o, s);
  return o.join('\n');
}

async function deflate(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (e) { return null; }
}

/* pages: indices to include (default all). bgs: Map index -> { bytes (JPEG), w, h, fit } for pages
   with an imported PDF page behind the ink. pics: Map picture src -> { bytes (JPEG), w, h }. */
async function buildPdf(nb, pages, bgs, pics) {
  const enc = new TextEncoder(), chunks = [], offsets = [];
  let size = 0, next = 1;
  const put = (d) => { const b = typeof d === 'string' ? enc.encode(d) : d; chunks.push(b); size += b.length; };
  const obj = (id, body) => { offsets[id] = size; put(`${id} 0 obj\n${body}\nendobj\n`); };
  const stream = (id, dict, data) => { offsets[id] = size; put(`${id} 0 obj\n<< ${dict} /Length ${data.length} >>\nstream\n`); put(data); put('\nendstream\nendobj\n'); };
  const jpeg = (id, im) => stream(id, `/Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, im.bytes);
  const list = pages || nb.pages.map((_, i) => i);
  bgs = bgs || new Map(); pics = pics || new Map();
  const CAT = next++, PAGES = next++, FONT = next++;
  const picIds = new Map(), picNames = new Map();
  for (const src of pics.keys()) { picIds.set(src, next++); picNames.set(src, 'P' + picNames.size); }
  const ids = list.map((i) => ({ page: next++, content: next++, bg: bgs.has(i) ? next++ : 0 }));
  put('%PDF-1.4\n'); put(new Uint8Array([37, 226, 227, 207, 211, 10]));
  obj(CAT, `<< /Type /Catalog /Pages ${PAGES} 0 R >>`);
  obj(PAGES, `<< /Type /Pages /Count ${list.length} /Kids [${ids.map((d) => `${d.page} 0 R`).join(' ')}] >>`);
  obj(FONT, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  for (const [src, im] of pics) jpeg(picIds.get(src), im);
  for (let k = 0; k < list.length; k++) {
    const page = nb.pages[list[k]], d = ids[k], bg = bgs.get(list[k]);
    const used = new Set((page.items || []).filter((it) => it.k === 'img' && picIds.has(it.src)).map((it) => it.src));
    const xo = [];
    if (bg) xo.push(`/Im0 ${d.bg} 0 R`);
    for (const src of used) xo.push(`/${picNames.get(src)} ${picIds.get(src)} 0 R`);
    const raw = enc.encode(pdfPage(nb, page, bg, picNames));
    const packed = await deflate(raw);
    obj(d.page, `<< /Type /Page /Parent ${PAGES} 0 R /MediaBox [0 0 ${f2(nb.w)} ${f2(nb.h)}] ` +
      `/Resources << /ExtGState << /GH << /Type /ExtGState /CA ${HL_ALPHA} /ca ${HL_ALPHA} /BM /Multiply >> >>` +
      ` /Font << /F1 ${FONT} 0 R >>${xo.length ? ` /XObject << ${xo.join(' ')} >>` : ''} >> /Contents ${d.content} 0 R >>`);
    stream(d.content, packed ? '/Filter /FlateDecode' : '', packed || raw);
    if (bg) jpeg(d.bg, bg);
  }
  const count = next - 1, xref = size;
  put(`xref\n0 ${count + 1}\n0000000000 65535 f \n`);
  for (let id = 1; id <= count; id++) put(String(offsets[id]).padStart(10, '0') + ' 00000 n \n');
  put(`trailer\n<< /Size ${count + 1} /Root ${CAT} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/* ------------------------------------------------------------------ */
/* Editor — everything on screen. Talks to Obsidian only via `host`.   */
/* ------------------------------------------------------------------ */

function el(tag, cls, parent) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (parent) parent.appendChild(e);
  return e;
}

const TOOLS = [
  ['pen', 'pencil', 'Pen'],
  ['highlighter', 'highlighter', 'Highlighter'],
  ['eraser', 'eraser', 'Eraser'],
  ['lasso', 'lasso', 'Lasso select (tap ink, a picture or text to select it)'],
  ['text', 'type|text-cursor-input|text', 'Add text'],
];

class Editor {
  constructor(parent, host) {
    this.host = host;
    this.prefs = host.prefs;
    if (!TOOLS.some((t) => t[0] === this.prefs.tool)) this.prefs.tool = 'pen';   // the old shape pen
    this.dark = this.wantDark();      // pages shown dark
    this.nb = newNotebook(this.prefs);
    this.pageIndex = 0;
    this.scale = 1; this.tx = 0; this.ty = 0; this.ready = false;
    this.act = null;                  // pen / mouse action in progress
    this.touches = new Map();         // fingers currently used for a gesture
    this.gesture = null;
    this.sel = new Set(); this.selBox = null; this.selM = null;   // selM: live move/scale/rotate matrix
    this.undoStack = []; this.redoStack = [];
    this.liveQueued = false; this.resTimer = 0;
    this.rect = { left: 0, top: 0 };
    this.origin = { x: 0, y: 0, k: 1 };  // where the page really is on screen, measured at pen-down
    this.gestureQueued = false;
    this.penUpAt = 0;
    this.penNearAt = -1e9;            // when the pencil was last seen hovering over the screen
    this.pdfDocs = new Map();         // vault path -> Promise<pdf.js document>
    this.bgLow = new Map();           // "path#page" -> low-res render (small LRU)
    this.bgThumb = new Map();         // "path#page" -> thumbnail render
    this.bgHi = null; this.bgPending = null; this.bgToken = 0; this.bgTimer = 0;
    this.ov = null;                   // page overview, when open
    this.bgWaiters = new Map();
    this.imgs = new Map();            // picture src -> { img, failed, url, waiters }
    this.textEd = null;               // text box being typed in
    this.imgRedraw = () => this.renderMain();
    this.liveRedraw = () => this.queueLive();

    this.root = el('div', 'inknote-root', parent);
    this.root.tabIndex = -1;
    this.toolbar = el('div', 'inknote-toolbar', this.root);
    this.stage = el('div', 'inknote-stage', this.root);
    // viewEl carries page-turn slides; pageEl is the paper itself (shadow, colour, true position);
    // the canvases cover the visible area and are drawn at the screen's real pixel density.
    // A whiteboard's squares / dots / lines: one tile pattern that slides with the view (pages draw
    // theirs on the paper instead).
    this.grid = el('div', 'inknote-grid', this.stage);
    this.viewEl = el('div', 'inknote-view', this.stage);
    this.pageEl = el('div', 'inknote-page', this.viewEl);
    // The pages either side, shown only while turning, so the next page slides in beside this one.
    this.sides = [el('div', 'inknote-page inknote-side', this.viewEl), el('div', 'inknote-page inknote-side', this.viewEl)];
    this.bases = new Map();           // page -> whole-page snapshot { c, k, dirty, bg }
    this.turnState = null;            // page turn being animated
    this.main = el('canvas', 'inknote-layer', this.viewEl);
    this.live = el('canvas', 'inknote-layer', this.viewEl);
    this.rv = null;                   // the view the canvases were last drawn for
    this.hint = el('div', 'inknote-hint', this.stage);
    this.selBar = el('div', 'inknote-selbar', this.stage);
    // Full-screen writing: the whole UI folds into this one button in the corner.
    this.home = parent;               // where the editor lives when not full screen
    this.focusMode = false;           // full-screen writing on
    this.focusOpen = false;           // ...with the toolbar unfolded
    this.fab = el('button', 'inknote-fab', this.root);
    onTap(this.fab, () => this.setFocusOpen(!this.focusOpen));
    this.buildToolbar();
    this.buildSelBar();
    this.applyUiColor();

    const st = this.stage;
    st.addEventListener('pointerdown', (e) => this.onDown(e));
    st.addEventListener('pointermove', (e) => this.onMove(e));
    st.addEventListener('pointerup', (e) => this.onUp(e));
    st.addEventListener('pointercancel', (e) => this.onUp(e));
    st.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    st.addEventListener('contextmenu', (e) => e.preventDefault());
    // Keep Obsidian's sidebar swipes and iOS scrolling away from the page. Cancelling touchstart also
    // stops iPadOS Scribble / text selection from grabbing the Pencil, which otherwise delays or
    // swallows its pointer events until the pencil lifts.
    st.addEventListener('touchstart', (e) => {
      e.stopPropagation();
      if (!this.selBar.contains(e.target) && !this.dock.contains(e.target) && !this.inTextEditor(e.target)) e.preventDefault();
    }, { passive: false });
    // overflow:hidden boxes can still be scrolled by the browser; any scroll would shift the page
    // away from where the pen maths thinks it is.
    st.addEventListener('scroll', () => { st.scrollLeft = 0; st.scrollTop = 0; });
    st.addEventListener('touchmove', (e) => { e.stopPropagation(); e.preventDefault(); }, { passive: false });
    this.root.addEventListener('keydown', (e) => this.onKey(e));
    this.root.addEventListener('paste', (e) => this.onPaste(e));
    this.ro = new ResizeObserver(() => this.layout());
    this.ro.observe(st);
    // If the app is put away mid-stroke the pencil-up may never arrive; start clean when it returns.
    this.onHide = () => { if (document.hidden) this.resetInput(); };
    document.addEventListener('visibilitychange', this.onHide);
    this.guard = (e) => { if (this.act && !this.act.touch && e.cancelable) e.preventDefault(); };
  }

  /* While the pencil is writing, no other touch anywhere on screen may do anything. A palm resting
     on the toolbar or on Obsidian's own bars could otherwise start a scroll or swipe there, and
     iPadOS then cancels every touch in progress — including the pencil, ending the stroke.
     A screen-wide touch listener makes every scroll in Obsidian wait for it, though, so it is only
     there while the pencil is writing or hovering, and for a few seconds after. */
  armGuard() {
    if (!this.guardOn) {
      this.guardOn = true;
      document.addEventListener('touchstart', this.guard, { passive: false, capture: true });
      document.addEventListener('touchmove', this.guard, { passive: false, capture: true });
    }
    clearTimeout(this.guardTimer);
    this.guardTimer = setTimeout(() => {
      if (this.act && !this.act.touch) this.armGuard();        // still writing: check again later
      else this.disarmGuard();
    }, 3000);
  }

  disarmGuard() {
    clearTimeout(this.guardTimer);
    if (!this.guardOn) return;
    this.guardOn = false;
    document.removeEventListener('touchstart', this.guard, true);
    document.removeEventListener('touchmove', this.guard, true);
  }

  destroy() {
    this.stopGlide();
    this.ro.disconnect();
    document.removeEventListener('visibilitychange', this.onHide);
    this.disarmGuard();
    this.closeText(true);
    clearTimeout(this.baseTimer); this.dropBases();
    for (const e of this.imgs.values()) if (e.url) URL.revokeObjectURL(e.url);
    this.closePops();
    this.closeOverview();
    clearTimeout(this.resTimer); clearTimeout(this.bgTimer);
    if (this.bgTask) try { this.bgTask.cancel(); } catch (e) { /* already finished */ }
    for (const d of this.pdfDocs.values()) d.then((doc) => doc.destroy && doc.destroy(), () => {});
    if (this.act && this.act.timer) clearTimeout(this.act.timer);
    this.root.remove();
  }

  get page() { return this.nb.pages[this.pageIndex]; }

  /* pos: where this notebook was last left ({ page, s, tx, ty, cw }) when it is being opened. */
  load(nb, pos) {
    const resized = nb.w !== this.nb.w || nb.h !== this.nb.h;
    this.nb = nb;
    this.closeOverview();
    if (pos) {
      this.pageIndex = clamp(pos.page | 0, 0, nb.pages.length - 1);
      this.pendingView = pos; this.ready = false; this.rv = null;
    } else this.pageIndex = clamp(this.pageIndex, 0, nb.pages.length - 1);
    this.closeText(true);
    this.dropBases();
    this.undoStack = []; this.redoStack = [];
    this.act = null; this.dropSelection();
    if (resized) { this.ready = false; this.rv = null; }
    this.layout();
    this.renderMain(); this.clearLive();
    this.refreshToolbar();
  }

  /* ---------------- toolbar ---------------- */

  btn(parent, icon, label, fn) {
    const b = el('button', 'inknote-btn', parent);
    b.setAttribute('aria-label', label);
    b.title = label;
    this.host.setIcon(b, icon);
    onTap(b, fn);
    return b;
  }

  /* The tools you use all the time (undo, redo, the drawing tools, colour and size) are in the
     floating palette, which can be dragged anywhere over the page. The slim bar on top keeps the
     rest: paste and pictures on the left, pages and menus on the right. */
  buildToolbar() {
    const t = this.toolbar;
    this.toolBtns = {};
    const left = el('div', 'inknote-zone inknote-zone-left', t);
    const right = el('div', 'inknote-zone inknote-zone-right', t);
    this.buildDock();

    const g2 = el('div', 'inknote-group', left);
    this.pasteBtn = this.btn(g2, 'clipboard-paste|clipboard', 'Paste', () => this.paste());
    this.btn(g2, 'image-plus|image', 'Insert picture', (e) => this.menu([
      { title: 'Photo or file from this device…', icon: 'camera', click: () => this.pickDeviceImage() },
      { title: 'Picture from the vault…', icon: 'image', click: () => this.pickVaultImage() },
    ], e));

    const g3 = el('div', 'inknote-group inknote-pagegroup', right);
    this.prevBtn = this.btn(g3, 'chevron-left', 'Previous page', () => this.goTo(this.pageIndex - 1, -1));
    this.pageLabel = el('button', 'inknote-pagelabel', g3);
    this.pageLabel.title = 'All pages';
    onTap(this.pageLabel, () => this.toggleOverview());
    this.nextBtn = this.btn(g3, 'chevron-right', 'Next page', () => this.goTo(this.pageIndex + 1, 1));
    this.markBtn = this.btn(g3, 'bookmark', 'Bookmark this page', () => this.toggleMark(this.page));
    this.btn(g3, 'plus', 'Add page', () => this.addPage());
    this.btn(g3, 'layout-dashboard|layout-grid', 'All pages', () => this.toggleOverview());
    const g4 = el('div', 'inknote-group', right);
    this.focusBtn = this.btn(g4, 'maximize-2|maximize|expand', 'Full screen writing', () => this.setFocus(!this.focusMode));
    this.gearBtn = this.btn(g4, 'settings|settings-2', 'Settings: page style and pencil options', (e) => this.settingsMenu(e));
    this.btn(g4, 'more-horizontal|more-vertical', 'More', (e) => this.moreMenu(e));
    this.refreshToolbar();
  }

  /* The floating palette: a handle to drag it by, undo and redo, the tools, then the colour and
     sizes of the tool in hand. Dragged against the left or right edge it turns into a column. */
  buildDock() {
    const d = this.dock = el('div', 'inknote-dock', this.stage);
    d.setAttribute('role', 'toolbar'); d.setAttribute('aria-label', 'Tools');
    const grip = this.dockGrip = el('div', 'inknote-dockgrip', d);
    grip.setAttribute('role', 'button');
    grip.setAttribute('aria-label', 'Move the tools');
    grip.title = 'Drag to move the tools';
    this.host.setIcon(grip, 'grip-vertical|grip');
    // Shown only while the tools are folded up: the tool in hand, which opens them again.
    this.miniBtn = el('button', 'inknote-btn inknote-dockmini', d);
    onTap(this.miniBtn, () => this.setDockMin(false));
    const g0 = el('div', 'inknote-group', d);
    this.undoBtn = this.btn(g0, 'undo-2|undo', 'Undo', () => this.undo());
    this.redoBtn = this.btn(g0, 'redo-2|redo', 'Redo', () => this.redo());
    const g1 = el('div', 'inknote-group inknote-tools', d);
    g1.setAttribute('aria-label', 'Drawing tools');
    for (const [tool, icon, label] of TOOLS) this.toolBtns[tool] = this.btn(g1, icon, label, () => this.setTool(tool));
    this.palette = el('div', 'inknote-group inknote-palette', d);
    this.sizes = el('div', 'inknote-group inknote-sizes', d);
    const g9 = el('div', 'inknote-group inknote-dockend', d);
    this.btn(g9, 'chevrons-left|chevron-left', 'Fold up the tools', () => this.setDockMin(true));
    grip.addEventListener('pointerdown', (e) => this.dockDown(e));
    grip.addEventListener('pointermove', (e) => this.dockMove(e));
    grip.addEventListener('pointerup', (e) => this.dockUp(e));
    grip.addEventListener('pointercancel', (e) => this.dockUp(e));
  }

  dockDown(e) {
    e.preventDefault(); e.stopPropagation();
    try { this.dockGrip.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
    const g = this.dockGrip.getBoundingClientRect();
    // Where on the handle it was picked up, so the handle stays under the finger.
    this.dockDrag = { id: e.pointerId, ox: e.clientX - (g.left + g.width / 2), oy: e.clientY - (g.top + g.height / 2) };
    this.dock.classList.add('is-dragging');
  }

  dockMove(e) {
    const dr = this.dockDrag;
    if (!dr || dr.id !== e.pointerId) return;
    const r = this.stage.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    // Near the left or right edge the palette stands up as a column (if the screen is tall enough).
    const vertical = x < 60 || x > r.width - 60;
    if (vertical !== this.dock.classList.contains('is-vertical')) this.setDockVertical(vertical);
    this.placeDockGrip(x - dr.ox, y - dr.oy);
  }

  dockUp(e) {
    const dr = this.dockDrag;
    if (!dr || dr.id !== e.pointerId) return;
    this.dockDrag = null;
    this.dock.classList.remove('is-dragging');
    const W = this.stage.clientWidth, H = this.stage.clientHeight;
    this.prefs.dock = { x: r2(this.dock.offsetLeft / Math.max(1, W - this.dock.offsetWidth)), y: r2(this.dock.offsetTop / Math.max(1, H - this.dock.offsetHeight)), v: this.dock.classList.contains('is-vertical') };
    this.host.savePrefs();
  }

  setDockVertical(v) {
    this.dock.classList.toggle('is-vertical', v);
    // A column that would not fit the height of the screen stays a row.
    if (v && this.dock.offsetHeight > this.stage.clientHeight - 12) this.dock.classList.remove('is-vertical');
  }

  /* Moves the palette so its handle's centre is at x, y (in the page area), kept fully on screen. */
  placeDockGrip(x, y) {
    const d = this.dock, g = this.dockGrip;
    this.setDockAt(x - (g.offsetLeft + g.offsetWidth / 2), y - (g.offsetTop + g.offsetHeight / 2));
  }

  setDockAt(left, top) {
    const d = this.dock, m = 6, W = this.stage.clientWidth, H = this.stage.clientHeight;
    d.style.left = clamp(left, m, Math.max(m, W - d.offsetWidth - m)) + 'px';
    d.style.top = clamp(top, m, Math.max(m, H - d.offsetHeight - m)) + 'px';
  }

  /* Puts the palette where it was left (as a share of the free space, so it keeps its corner when
     the window changes size); the first time, centred at the top. */
  placeDock() {
    if (!this.dock || this.dockDrag) return;
    const W = this.stage.clientWidth, H = this.stage.clientHeight;
    if (!W || !H) return;
    const pos = this.prefs.dock || { x: 0.5, y: 0, v: false };
    this.dock.style.maxWidth = W - 12 + 'px';
    this.setDockVertical(!!pos.v);
    this.setDockAt(clamp(+pos.x || 0, 0, 1) * (W - this.dock.offsetWidth), clamp(+pos.y || 0, 0, 1) * (H - this.dock.offsetHeight));
  }

  refreshToolbar() {
    const p = this.prefs, tool = p.tool;
    for (const k in this.toolBtns) {
      this.toolBtns[k].classList.toggle('is-active', k === tool);
      this.toolBtns[k].setAttribute('aria-pressed', String(k === tool));
    }

    // One swatch showing the current colour; tapping it opens a small popup with the rest.
    this.palette.textContent = '';
    this.closePops();
    if (tool === 'eraser') {
      // Precise rubs out only the ink under the circle; Stroke removes every stroke it touches.
      for (const [mode, label] of [['precise', 'Precise'], ['stroke', 'Stroke']]) {
        const b = el('button', 'inknote-seg' + (p.eraserMode === mode ? ' is-active' : ''), this.palette);
        b.setAttribute('aria-pressed', String(p.eraserMode === mode));
        b.textContent = label;
        b.setAttribute('aria-label', mode === 'precise' ? 'Erase only what is under the circle' : 'Erase whole strokes');
        onTap(b, () => { p.eraserMode = mode; this.host.savePrefs(); this.refreshToolbar(); });
      }
    } else {
      const hl = tool === 'highlighter', cur = hl ? p.hlColor : p.penColor;
      const b = this.swatch(this.palette, cur, 'Colour', () => (this.colorPop ? this.closeColors() : this.openColors(b)));
      b.classList.add('is-current');
    }

    // One size button showing the size in hand; tapping it opens a slider.
    this.sizes.textContent = '';
    this.sizeBtn = null;
    if (this.sizeKey()) {
      const b = this.sizeBtn = el('button', 'inknote-btn inknote-size', this.sizes);
      el('div', this.sizeKey() === 'textSize' ? 'inknote-aa' : 'inknote-dot', b);
      onTap(b, () => (this.sizePop ? this.closeSize() : this.openSize(b)));
      this.refreshSizeBtn();
    }
    this.refreshMini();
    this.refreshState();
    this.refreshFab();
    this.fitToolbar();
    this.placeDock();
  }

  /* Which setting the size slider changes for the tool in hand (null: the lasso has no size). */
  sizeKey() {
    return { pen: 'penSize', highlighter: 'hlSize', eraser: 'eraserSize', text: 'textSize' }[this.prefs.tool] || null;
  }

  /* Where size v sits along the slider, 0 to 1. */
  sizeAt(k, v) { const [lo, hi] = SIZE_RANGE[k]; return clamp(Math.log(v / lo) / Math.log(hi / lo), 0, 1); }

  /* The size button draws the size: a dot that grows with the line, or a bigger "A" for text. */
  refreshSizeBtn() {
    const b = this.sizeBtn, k = this.sizeKey();
    if (!b || !k) return;
    const v = this.prefs[k], t = this.sizeAt(k, v), d = b.firstChild;
    if (k === 'textSize') { d.textContent = 'A'; d.style.fontSize = Math.round(10 + 12 * t) + 'px'; }
    else d.style.width = d.style.height = Math.round(3 + 17 * t) + 'px';
    const label = (k === 'textSize' ? 'Text size ' : 'Size ') + v + (k === 'textSize' ? ' pt' : '');
    b.setAttribute('aria-label', label); b.title = label;
  }

  /* The size slider: drag along it (or tap anywhere on it); arrow keys work too. */
  openSize(anchor) {
    this.closePops();
    const p = this.prefs, k = this.sizeKey(), [lo, hi] = SIZE_RANGE[k];
    const pop = this.sizePop = el('div', 'inknote-sizepop', this.root);
    const track = el('div', 'inknote-slider', pop), fill = el('div', 'inknote-sliderfill', track), thumb = el('div', 'inknote-sliderthumb', track);
    const val = el('div', 'inknote-sizeval', pop);
    track.tabIndex = 0;
    track.setAttribute('role', 'slider');
    track.setAttribute('aria-label', k === 'textSize' ? 'Text size' : 'Size');
    track.setAttribute('aria-valuemin', String(lo)); track.setAttribute('aria-valuemax', String(hi));
    const show = () => {
      const v = p[k], t = this.sizeAt(k, v);
      fill.style.width = t * 100 + '%'; thumb.style.left = t * 100 + '%';
      val.textContent = k === 'textSize' ? v + ' pt' : String(v);
      track.setAttribute('aria-valuenow', String(v));
      this.refreshSizeBtn();
    };
    const setT = (t) => {
      const raw = lo * Math.pow(hi / lo, clamp(t, 0, 1));
      const v = k === 'penSize' ? Math.round(raw * 10) / 10 : Math.round(raw);
      if (v === p[k]) return;
      p[k] = v; show();
      if (k === 'textSize') this.restyleText({ size: v });
    };
    const fromX = (e) => { const r = track.getBoundingClientRect(); setT((e.clientX - r.left) / Math.max(1, r.width)); };
    let drag = null;
    track.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      drag = e.pointerId;
      try { track.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
      fromX(e);
    });
    track.addEventListener('pointermove', (e) => { if (drag === e.pointerId) fromX(e); });
    const end = (e) => { if (drag === e.pointerId) { drag = null; this.host.savePrefs(); } };
    track.addEventListener('pointerup', end); track.addEventListener('pointercancel', end);
    track.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
      if (!d) return;
      e.preventDefault(); e.stopPropagation();
      setT(this.sizeAt(k, p[k]) + d * 0.04); this.host.savePrefs();
    });
    show();
    this.placePop(pop, anchor);
  }

  closeSize() {
    if (!this.sizePop) return;
    document.removeEventListener('pointerdown', this.sizePop.offHandler, true);
    this.sizePop.remove(); this.sizePop = null;
    this.host.savePrefs();
  }

  /* Closes any popup of the floating tools (colours, size, toolbar colour). */
  closePops() { this.closeColors(); this.closeSize(); this.closeUiColors(); this.closeMenu(); }

  /* Puts a popup next to the floating tools: beside a column (on the side with more room), else
     below the row, or above it when the row is low on the screen. Tapping anywhere else closes it. */
  placePop(pop, anchor) {
    const r = anchor.getBoundingClientRect(), rr = this.root.getBoundingClientRect();
    const d = this.dock.contains(anchor) ? this.dock.getBoundingClientRect() : r;
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    let left, top;
    if (this.dock.contains(anchor) && this.dock.classList.contains('is-vertical')) {
      left = d.left - rr.left > rr.right - d.right ? d.left - rr.left - pw - 8 : d.right - rr.left + 8;
      top = r.top - rr.top - 8;
    } else {
      left = r.left - rr.left - 8;
      top = d.bottom + ph + 8 <= rr.bottom ? d.bottom - rr.top + 8 : d.top - rr.top - ph - 8;
    }
    pop.style.left = clamp(left, 4, Math.max(4, rr.width - pw - 4)) + 'px';
    pop.style.top = clamp(top, 4, Math.max(4, rr.height - ph - 4)) + 'px';
    const off = (e) => {
      if (pop.contains(e.target) || anchor.contains(e.target)) return;
      document.removeEventListener('pointerdown', off, true);
      if (pop === this.colorPop) this.closeColors();
      else if (pop === this.sizePop) this.closeSize();
      else if (pop === this.uiPop) this.closeUiColors();
    };
    pop.offHandler = off;
    setTimeout(() => { if (pop.isConnected) document.addEventListener('pointerdown', off, true); });
  }

  /* ---------------- minimising the floating tools ---------------- */

  /* Folded up, the floating tools are just the handle and the tool in hand (ringed in its colour);
     tapping that tool opens them again. */
  setDockMin(min) {
    this.closePops();
    this.prefs.dockMin = min;
    this.host.savePrefs();
    this.dock.classList.toggle('is-min', min);
    this.placeDock();
  }

  refreshMini() {
    const b = this.miniBtn;
    if (!b) return;
    const p = this.prefs, t = TOOLS.find((x) => x[0] === p.tool) || TOOLS[0];
    const ink = p.tool === 'pen' ? p.penColor : p.tool === 'highlighter' ? p.hlColor : 'transparent';
    this.host.setIcon(b, t[1]);
    b.style.setProperty('--ink', ink);
    b.setAttribute('aria-label', 'Show the tools (' + t[2].split(' (')[0] + ')'); b.title = b.getAttribute('aria-label');
    this.dock.classList.toggle('is-min', !!p.dockMin);
  }

  /* ---------------- toolbar colour ---------------- */

  /* The colour of the tools: the highlight on the tool in hand, the size slider and the frames.
     Empty means Obsidian's own accent colour. */
  applyUiColor() {
    const c = this.prefs.uiColor;
    for (const t of [this.root]) {
      if (c) { t.style.setProperty('--inknote-accent', c); t.style.setProperty('--inknote-on-accent', onColor(c)); }
      else { t.style.removeProperty('--inknote-accent'); t.style.removeProperty('--inknote-on-accent'); }
    }
  }

  openUiColors(anchor) {
    this.closePops();
    this.uiAnchor = anchor;
    const p = this.prefs, pop = this.uiPop = el('div', 'inknote-colorpop inknote-uipop', this.root);
    const title = el('div', 'inknote-poptitle', pop);
    title.textContent = 'Toolbar colour';
    for (const c of UI_COLORS) {
      const b = this.swatch(pop, c || 'var(--interactive-accent, #6d5ae6)', c ? 'Toolbar colour' : 'Obsidian accent colour', () => this.setUiColor(c));
      if (!c) b.classList.add('inknote-themeswatch');
      if ((p.uiColor || '') === c) b.classList.add('is-active');
    }
    const wrap = el('div', 'inknote-swatch inknote-custom', pop);
    if (p.uiColor && !UI_COLORS.includes(p.uiColor)) { wrap.classList.add('is-active'); wrap.style.background = p.uiColor; }
    const custom = el('input', '', wrap);
    custom.type = 'color'; custom.value = p.uiColor || '#6d5ae6';
    custom.setAttribute('aria-label', 'Custom toolbar colour');
    custom.addEventListener('input', () => { p.uiColor = custom.value; this.applyUiColor(); });
    custom.addEventListener('change', () => this.setUiColor(custom.value));
    this.placePop(pop, anchor);
  }

  setUiColor(c) {
    this.prefs.uiColor = c;
    this.host.savePrefs();
    if (this.host.uiColorChanged) this.host.uiColorChanged(); else this.applyUiColor();
    const a = this.uiPop && this.uiAnchor;
    if (this.uiPop) { this.closeUiColors(); if (a && a.isConnected) this.openUiColors(a); }
  }

  closeUiColors() {
    if (!this.uiPop) return;
    document.removeEventListener('pointerdown', this.uiPop.offHandler, true);
    this.uiPop.remove(); this.uiPop = null;
  }

  /* ---------------- dark pages ---------------- */

  wantDark() { return this.prefs.dark === true; }

  /* Called when the Dark page toggle changes: redraw everything in the new colours. */
  refreshTheme() {
    const dark = this.wantDark();
    if (dark === this.dark) return;
    this.dark = dark;
    this.dropBases(); this.layout(); this.renderMain(); this.queueLive();
    if (this.ov) this.buildOverview();
    if (this.textEd) {
      const c = this.textEd.item ? this.textEd.item.c : this.prefs.penColor;
      this.textEd.ta.style.color = dark ? darkInk(c) : c;
    }
  }

  /* ---------------- full-screen writing ---------------- */

  /* The page fills the whole screen, zoomed to its width, and the toolbar folds into a corner
     button. The editor is moved onto the document body so nothing of Obsidian's shows around it. */
  setFocus(on) {
    if (on === this.focusMode) return;
    if (this.turnState) this.finishTurn();
    this.closeColors();
    const ch0 = this.stage.clientHeight, mid = (ch0 / 2 - this.ty) / this.scale;  // page spot at mid-screen
    const midX = (this.stage.clientWidth / 2 - this.tx) / this.scale;
    this.focusMode = on; this.focusOpen = false;
    (on ? document.body : this.home).appendChild(this.root);
    this.root.classList.toggle('is-focus', on);
    this.root.classList.remove('is-open');
    this.placeOverview();
    this.focusBtn.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen writing');
    this.focusBtn.title = this.focusBtn.getAttribute('aria-label');
    this.host.setIcon(this.focusBtn, on ? 'minimize-2|minimize|shrink' : 'maximize-2|maximize|expand');
    this.refreshFab();
    // Zoom to the new width and keep the same part of the page in the middle of the screen. (A
    // whiteboard keeps its zoom and just keeps the same spot in the middle.)
    if (this.nb.board) this.tx = this.stage.clientWidth / 2 - midX * this.scale;
    else this.fit();
    this.ty = this.stage.clientHeight / 2 - mid * this.scale;
    this.clampPan(); this.applyTransform(); this.render();
    this.root.focus({ preventScroll: true });
    this.fitToolbar();
  }

  setFocusOpen(open) {
    this.focusOpen = open;
    this.root.classList.toggle('is-open', open);
    if (!open) this.closeColors();
    this.refreshFab();
    this.fitToolbar();
  }

  /* The corner button opens the rest of the toolbar (the tools stay in the floating palette); while
     unfolded, it shows an arrow to fold it. */
  refreshFab() {
    if (!this.fab) return;
    this.host.setIcon(this.fab, this.focusOpen ? 'chevron-up' : 'menu');
    const label = this.focusOpen ? 'Hide menu' : 'Pages and menu';
    this.fab.setAttribute('aria-label', label); this.fab.title = label;
    this.fab.setAttribute('aria-expanded', String(this.focusOpen));
  }

  /* Swatches are plain <div>s: themes restyle <button>s (padding, minimum sizes), which squashed
     them into ovals. */
  swatch(parent, color, label, fn) {
    const b = el('div', 'inknote-swatch', parent);
    b.style.backgroundColor = color;
    b.setAttribute('role', 'button');
    b.setAttribute('aria-label', label);
    b.tabIndex = 0;
    onTap(b, () => fn());
    return b;
  }

  openColors(anchor) {
    this.closePops();
    const p = this.prefs, hl = p.tool === 'highlighter', cur = hl ? p.hlColor : p.penColor;
    const colors = hl ? HL_COLORS : PEN_COLORS;
    const pop = this.colorPop = el('div', 'inknote-colorpop', this.root);
    for (const c of colors) {
      const b = this.swatch(pop, c, 'Colour', () => this.setColor(c));
      if (c === cur) b.classList.add('is-active');
    }
    // Custom colour: a round rainbow swatch with the (invisible) system colour picker on top of it.
    const wrap = el('div', 'inknote-swatch inknote-custom', pop);
    if (!colors.includes(cur)) { wrap.classList.add('is-active'); wrap.style.background = cur; }
    const custom = el('input', '', wrap);
    custom.type = 'color'; custom.value = cur;
    custom.setAttribute('aria-label', 'Custom colour');
    custom.addEventListener('change', () => this.setColor(custom.value));
    this.placePop(pop, anchor);
  }

  closeColors() {
    if (!this.colorPop) return;
    document.removeEventListener('pointerdown', this.colorPop.offHandler, true);
    this.colorPop.remove(); this.colorPop = null;
  }

  refreshState() {
    this.undoBtn.disabled = !this.undoStack.length;
    this.redoBtn.disabled = !this.redoStack.length;
    this.pasteBtn.style.display = this.host.getClipboard() ? '' : 'none';
    this.prevBtn.disabled = this.pageIndex === 0;
    this.nextBtn.disabled = this.pageIndex >= this.nb.pages.length - 1;
    this.pageLabel.textContent = `${this.pageIndex + 1} / ${this.nb.pages.length}`;
    this.pageLabel.setAttribute('aria-label', `Page ${this.pageIndex + 1} of ${this.nb.pages.length}. Show all pages`);
    this.markBtn.setAttribute('aria-pressed', String(!!this.page.mark));
    const marked = !!this.page.mark;
    this.markBtn.classList.toggle('is-marked', marked);
    this.markBtn.setAttribute('aria-label', marked ? 'Remove bookmark from this page' : 'Bookmark this page');
    this.psCurrent();
  }

  /* Bookmarks mark pages; they show as red ribbons in All pages, which can list only them. */
  toggleMark(page) {
    if (page.mark) delete page.mark; else page.mark = true;
    this.changed();
    if (this.ov) this.buildOverview();
    else if (page === this.page && page.mark) this.host.notice('Page bookmarked — All pages shows it with a red flag');
  }

  setTool(tool) {
    this.closeText();
    if (tool !== 'lasso') this.clearSelection();
    this.prefs.tool = tool;
    this.host.savePrefs();
    this.refreshToolbar();
  }

  setColor(c) {
    if (this.sel.size) {
      this.pushHistory();
      this.transformSel((s) => (s.k === 'img' ? s : Object.assign({}, s, { c })));
      this.queueLive(); this.changed();
    }
    this.restyleText({ c });
    this.prefs[this.prefs.tool === 'highlighter' ? 'hlColor' : 'penColor'] = c;
    this.host.savePrefs();
    this.refreshToolbar();
  }

  /* ---------------- menus ---------------- */

  /* A list of actions in a rounded card by the button that opened it (HandNote's menu style).
     items: { title, icon, click, checked, danger, confirm, disabled } or '-' for a divider. A row with
     `confirm` asks once more ("Tap again to delete") before it acts. Tapping the same button again,
     anywhere else, or Escape closes it. */
  menu(items, at) {
    const anchor = this.anchorOf(at);
    if (this.menuPop && this.menuPop.anchor === anchor) { this.closeMenu(); return; }
    this.closePops();
    const pop = this.popover('inknote-menu', anchor);
    pop.setAttribute('role', 'menu');
    const checks = items.some((it) => it !== '-' && it.checked !== undefined);
    for (const it of items) {
      if (it === '-') { el('div', 'inknote-menusep', pop); continue; }
      const b = el('button', 'inknote-menurow' + (it.danger ? ' is-danger' : ''), pop);
      b.setAttribute('role', checks && it.checked !== undefined ? 'menuitemradio' : 'menuitem');
      if (it.checked !== undefined) b.setAttribute('aria-checked', String(!!it.checked));
      b.disabled = !!it.disabled;
      const ic = el('span', 'inknote-menuicon', b);
      if (it.icon) this.host.setIcon(ic, it.icon);
      else if (it.checked) this.host.setIcon(ic, 'check');
      const lab = el('span', 'inknote-menulabel', b);
      lab.textContent = it.title;
      let armed = false;
      onTap(b, () => {
        if (b.disabled) return;
        if (it.confirm && !armed) { armed = true; lab.textContent = it.confirm; b.classList.add('is-armed'); return; }
        this.closeMenu();
        it.click();
      });
    }
    this.placeMenu(pop, anchor);
  }

  /* The button a menu belongs to, from the button itself or the tap on it. */
  anchorOf(at) {
    if (at && at.nodeType === 1) return at;
    const t = at && (at.currentTarget && at.currentTarget.nodeType === 1 ? at.currentTarget : at.target);
    return (t && t.closest && t.closest('button,[role="button"]')) || this.root;
  }

  /* An empty popover card; menus and the settings fill it, then placeMenu() puts it in place. */
  popover(cls, anchor) {
    const pop = el('div', 'inknote-popover ' + cls, this.root);
    pop.anchor = anchor;
    pop.addEventListener('pointerdown', (e) => e.stopPropagation());
    const off = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) this.closeMenu(); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); this.closeMenu(); } };
    setTimeout(() => {
      if (this.menuPop !== pop) return;
      document.addEventListener('pointerdown', off, true);
      document.addEventListener('keydown', key, true);
    });
    pop.cleanup = () => { document.removeEventListener('pointerdown', off, true); document.removeEventListener('keydown', key, true); };
    this.menuPop = pop;
    return pop;
  }

  /* Below the button (above it when there is no room); beside it for a button in the pages sidebar.
     Always inside the editor, scrolling inside when taller than the screen. */
  placeMenu(pop, anchor) {
    const rr = this.root.getBoundingClientRect(), r = anchor === this.root ? { left: rr.left + rr.width / 2, right: rr.left + rr.width / 2, top: rr.top + 40, bottom: rr.top + 40 } : anchor.getBoundingClientRect();
    pop.style.maxHeight = rr.height - 16 + 'px';
    const w = pop.offsetWidth, h = pop.offsetHeight, side = this.ov && this.ov.el.contains(anchor);
    let left, top;
    if (side) {
      left = r.right - rr.left + 6;
      if (left + w > rr.width - 8) left = r.left - rr.left - w - 6;
      top = r.top - rr.top - 12;
    } else {
      left = r.right - rr.left > rr.width / 2 ? r.right - rr.left - w : r.left - rr.left;
      top = r.bottom - rr.top + 6;
      if (top + h > rr.height - 8 && r.top - rr.top - h - 6 >= 8) top = r.top - rr.top - h - 6;
    }
    pop.style.left = clamp(left, 8, Math.max(8, rr.width - w - 8)) + 'px';
    pop.style.top = clamp(top, 8, Math.max(8, rr.height - h - 8)) + 'px';
  }

  closeMenu() {
    const pop = this.menuPop;
    if (!pop) return;
    this.menuPop = null;
    pop.cleanup();
    pop.remove();
  }

  /* Gear button: everything that is a setting — how the page looks and how the pencil behaves —
     in one card that stays open while you try things (HandNote's settings card). */
  settingsMenu(evt) {
    const anchor = this.anchorOf(evt);
    if (this.menuPop && this.menuPop.anchor === anchor) { this.closeMenu(); return; }
    this.closePops();
    const pop = this.popover('inknote-settings', anchor);
    const nb = this.nb, p = this.prefs;
    const redraw = () => { this.dropBases(); this.layout(); this.renderMain(); this.changed(); fill(); };
    const section = (title) => { el('div', 'inknote-section', pop).textContent = title; };
    const chips = (list) => {
      const row = el('div', 'inknote-chips', pop);
      for (const [label, on, fn] of list) {
        const c = el('button', 'inknote-chip' + (on ? ' is-active' : ''), row);
        c.textContent = label;
        c.setAttribute('aria-pressed', String(on));
        onTap(c, fn);
      }
      return row;
    };
    const fill = () => {
      pop.textContent = '';
      const page = this.page;
      el('div', 'inknote-poptitle', pop).textContent = nb.board ? 'Whiteboard' : 'Page';
      section(nb.board ? 'Background' : 'Paper');
      chips(Object.keys(TEMPLATES).map((k) => [TEMPLATES[k], page.tpl === k, () => { page.tpl = k; redraw(); }]));
      if (!nb.board && nb.pages.length > 1) {
        const same = nb.pages.every((q) => q.tpl === page.tpl);
        const b = el('button', 'inknote-action', pop);
        b.textContent = same ? 'All pages use this paper' : 'Use this paper on all pages';
        b.disabled = same;
        onTap(b, () => { for (const q of nb.pages) q.tpl = page.tpl; redraw(); });
      }
      section('Line spacing');
      chips(SPACINGS.map(([v, title]) => [title, Math.abs(nb.spacing - v) < 0.1, () => { nb.spacing = v; redraw(); }]));
      section('Paper colour');
      chips([['White', nb.paper !== 'cream', () => { nb.paper = 'white'; redraw(); }], ['Cream', nb.paper === 'cream', () => { nb.paper = 'cream'; redraw(); }]]);
      section('Options');
      const card = el('div', 'inknote-card', pop);
      const toggle = (title, on, fn) => {
        const r = el('button', 'inknote-togglerow', card);
        r.setAttribute('role', 'switch');
        r.setAttribute('aria-checked', String(on));
        el('span', 'inknote-menulabel', r).textContent = title;
        el('span', 'inknote-switch' + (on ? ' is-on' : ''), r);
        onTap(r, () => { fn(); fill(); });
      };
      toggle('Dark page', !!p.dark, () => { p.dark = !p.dark; this.host.savePrefs(); this.refreshTheme(); });
      for (const [key, title] of [['fingerDraw', 'Draw with finger'], ['scribbleErase', 'Scribble to erase'], ['holdSnap', 'Hold to straighten lines and circles']]) {
        toggle(title, !!p[key], () => { p[key] = !p[key]; this.host.savePrefs(); });
      }
      const tc = el('button', 'inknote-togglerow', card);
      el('span', 'inknote-menulabel', tc).textContent = 'Toolbar colour';
      el('span', 'inknote-dotc', tc).style.background = p.uiColor || 'var(--interactive-accent, #6d5ae6)';
      this.host.setIcon(el('span', 'inknote-menuicon', tc), 'chevron-right');
      onTap(tc, () => { const a = anchor.offsetParent ? anchor : this.fab; this.closeMenu(); this.openUiColors(a); });
    };
    fill();
    this.placeMenu(pop, anchor);
  }

  /* ⋯ button: things you do — export, import, page actions. */
  moreMenu(evt) {
    if (this.nb.board) {
      this.menu([
        { title: 'Export whiteboard as PDF', icon: 'file-down', click: () => this.exportPdf() },
        { title: 'Export whiteboard as PNG', icon: 'image', click: () => this.exportPng() },
        '-',
        { title: 'Insert picture from device…', icon: 'image-plus', click: () => this.pickDeviceImage() },
        { title: 'Insert picture from vault…', icon: 'image', click: () => this.pickVaultImage() },
        '-',
        { title: 'Show everything', icon: 'maximize', click: () => { this.fit(); this.applyTransform(); this.render(); } },
        { title: 'Clear whiteboard', icon: 'eraser', danger: true, confirm: 'Tap again to clear', click: () => this.clearPage() },
      ], evt);
      return;
    }
    this.menu([
      { title: 'Export notebook as PDF', icon: 'file-down', click: () => this.exportPdf() },
      { title: 'Export some pages as PDF…', icon: 'files', click: () => this.openOverview(true) },
      { title: 'Export this page as PNG', icon: 'image', click: () => this.exportPng() },
      '-',
      { title: 'Import PDF from vault…', icon: 'file-input', click: () => this.pickVaultPdf() },
      { title: 'Import PDF from device…', icon: 'upload', click: () => this.pickDevicePdf() },
      '-',
      { title: 'Insert picture from device…', icon: 'image-plus', click: () => this.pickDeviceImage() },
      { title: 'Insert picture from vault…', icon: 'image', click: () => this.pickVaultImage() },
      '-',
      { title: 'Zoom to fit', icon: 'maximize', click: () => { this.fit(); this.applyTransform(); this.render(); } },
      { title: 'Clear page', icon: 'eraser', danger: true, confirm: 'Tap again to clear', click: () => this.clearPage() },
      { title: 'Delete page', icon: 'trash-2', danger: true, confirm: 'Tap again to delete', click: () => this.deletePage() },
    ], evt);
  }

  /* ---------------- view transform ---------------- */

  layout() {
    this.root.classList.toggle('is-dark-page', this.dark);
    this.root.classList.toggle('is-board', !!this.nb.board);
    const cw = this.stage.clientWidth, ch = this.stage.clientHeight;
    if (!cw || !ch) return;
    const paper = (this.dark ? DARK_PAPER : PAPERS[this.nb.paper] || PAPERS.white).bg;
    for (const p of [this.pageEl, ...this.sides]) {
      p.style.width = this.nb.w + 'px'; p.style.height = this.nb.h + 'px';
      p.style.background = this.nb.board ? 'transparent' : paper;
    }
    // A whiteboard is paper all the way to the edges of the screen.
    this.stage.style.background = this.nb.board ? paper : '';
    this.gridKey = null;
    this.fitToolbar();
    this.placeDock();
    this.placeOverview();
    if (!this.ready) {
      this.ready = true; this.fit();
      // Same zoom and scroll as last time — unless the window is now a different width.
      const v = this.pendingView;
      this.pendingView = null;
      if (v && v.s > 0 && Math.abs((v.cw || 0) - cw) < 40) { this.scale = v.s; this.tx = v.tx; this.ty = v.ty; }
    } else if (!this.nb.board && cw !== this.fitCw && Math.abs(this.scale - this.fitAt) < 1e-3) {
      // Zoomed to fit before the width changed (the pages sidebar opened or closed, the pane was
      // resized): stay fitted, with the same part of the page at the top.
      const top = -this.ty / this.scale;
      this.fit();
      this.ty = -top * this.scale;
    }
    this.clampPan(); this.applyTransform(); this.render();
    this.fitCw = cw; this.fitAt = this.fitScale();
  }

  /* The top bar is one row with a zone at each end (it wraps on its own when the pane is narrow);
     in full screen it is the strip under the corner button. */
  fitToolbar() {
    if (this.focusMode && this.focusOpen) { this.fitStrip(); return; }
    this.clearStrip();
  }

  /* Full-screen toolbar: the zones are columns of buttons down the right edge, under the corner button.
     They stack in one column while they fit; the rest start a new column to the left. */
  fitStrip() {
    const t = this.toolbar, pad = 6, gap = 8;
    const room = this.root.clientHeight - t.offsetTop - 16 - 2 * pad;
    const zones = [t.children[0], t.children[1]];                   // paste and pictures, pages and menus
    const cols = [];
    for (const z of zones) {
      const h = z.offsetHeight;
      if (!h) continue;
      let c = cols[cols.length - 1];
      if (!c || c.h + gap + h > room) cols.push(c = { h: -gap, w: 0, zones: [] });
      c.zones.push(z); c.h += gap + h; c.w = Math.max(c.w, z.offsetWidth);
    }
    let right = pad, H = 0;
    for (const c of cols) {
      let top = pad;
      for (const z of c.zones) {
        z.style.top = top + 'px';
        z.style.right = right + (c.w - z.offsetWidth) / 2 + 'px';
        top += z.offsetHeight + gap;
      }
      right += c.w + gap; H = Math.max(H, c.h);
    }
    t.style.width = right - gap + pad + 'px';
    t.style.height = H + 2 * pad + 'px';
  }

  /* Back to the ordinary toolbar: drop the strip's positions. */
  clearStrip() {
    const t = this.toolbar;
    t.style.width = t.style.height = '';
    for (const z of t.children) z.style.top = z.style.right = '';
  }

  /* The zoom "Zoom to fit" uses: the page as wide as the screen (up to a limit on wide screens). */
  fitScale() {
    const cw = this.stage.clientWidth;
    return Math.min((cw - (this.focusMode ? 8 : 24)) / this.nb.w, this.focusMode ? 2.5 : 1.8) || 1;
  }

  /* How far you can zoom: never out past the fitted page, so the paper always fills the width. */
  zoomRange() { return this.nb.board ? [0.1, 8] : [this.fitScale(), 8]; }

  fit() {
    const cw = this.stage.clientWidth;
    if (this.nb.board) {
      // Everything on the board in view (not zoomed in past 1.5); an empty board starts at its corner.
      const ch = this.stage.clientHeight, b = contentBox(this.page), m = 32;
      if (!b) { this.scale = 1; this.tx = this.ty = m; return; }
      this.scale = clamp(Math.min((cw - 2 * m) / Math.max(1, b.x1 - b.x0), (ch - 2 * m) / Math.max(1, b.y1 - b.y0)), 0.1, 1.5);
      this.tx = cw / 2 - ((b.x0 + b.x1) / 2) * this.scale; this.ty = ch / 2 - ((b.y0 + b.y1) / 2) * this.scale;
      return;
    }
    this.scale = this.fitScale();
    this.tx = (cw - this.nb.w * this.scale) / 2;
    this.ty = 12;
    this.clampPan();
  }

  panRange() {
    if (this.nb.board) return { x: [-Infinity, Infinity], y: [-Infinity, Infinity] };   // no edges
    const cw = this.stage.clientWidth, ch = this.stage.clientHeight, m = 12;
    const pw = this.nb.w * this.scale, ph = this.nb.h * this.scale;
    return {
      // A page no wider than the screen sits still in the middle (in full screen it fills all but a
      // few pixels, and letting it slide by those made a sideways swipe scroll instead of turning).
      x: pw <= cw ? [(cw - pw) / 2, (cw - pw) / 2] : [cw - pw - m, m],
      y: ph + 2 * m <= ch ? [(ch - ph) / 2, (ch - ph) / 2] : [ch - ph - m, m],
    };
  }

  clampPan() {
    // Zoomed out further than allowed (an older saved view, or the window grew): zoom back in
    // around the middle of the screen.
    const [lo, hi] = this.zoomRange(), s = clamp(this.scale, lo, hi);
    if (s !== this.scale) {
      const cx = this.stage.clientWidth / 2, cy = this.stage.clientHeight / 2;
      this.tx = cx - ((cx - this.tx) / this.scale) * s; this.ty = cy - ((cy - this.ty) / this.scale) * s;
      this.scale = s;
    }
    const r = this.panRange();
    this.tx = clamp(this.tx, r.x[0], r.x[1]);
    this.ty = clamp(this.ty, r.y[0], r.y[1]);
  }

  /* Slide offset for page turns (applied to the whole view, paper and ink together). */
  slideCss(extra) {
    return extra ? `translateX(${extra}px)` : 'none';
  }

  /* The paper moves to the new view at once; the ink canvases, drawn for an earlier view, are
     stretched to match by CSS until render() redraws them sharply for the new view. */
  applyTransform(extra) {
    if (this.nb.board) this.placeGrid();
    this.viewEl.style.transform = this.slideCss(extra);
    this.pageEl.style.transform = `translate(${this.tx}px,${this.ty}px) scale(${this.scale})`;
    // Neighbours sit one page-width (plus a gap) to each side, at the scroll position they will
    // have once turned to, so finishing a turn doesn't jump.
    const D = this.nb.w * this.scale + PAGE_GAP, ty = this.newPageTy();
    this.sides[0].style.transform = `translate(${this.tx - D}px,${ty}px) scale(${this.scale})`;
    this.sides[1].style.transform = `translate(${this.tx + D}px,${ty}px) scale(${this.scale})`;
    const v = this.rv;
    if (v) {
      const k = this.scale / v.s;
      const t = `translate(${this.tx - v.tx * k}px,${this.ty - v.ty * k}px) scale(${k})`;
      this.main.style.transform = this.live.style.transform = t;
    }
    this.placeSelBar(); this.placeText();
    if (v && (v.s !== this.scale || v.tx !== this.tx || v.ty !== this.ty)) this.renderSoon();
  }

  /* The whiteboard's background pattern, drawn by CSS as a repeating tile. The tile only has to be
     redrawn when the zoom changes; moving the view just slides it (by less than one tile). Zoomed
     far out, the squares grow by five at a time so they never turn into a grey haze. */
  placeGrid() {
    const g = this.grid, tpl = this.page.tpl, nb = this.nb;
    if (tpl === 'blank') { g.style.display = 'none'; return; }
    g.style.display = '';
    let step = (tpl === 'lined' ? nb.spacing * 1.5 : nb.spacing) * this.scale;
    while (step < 9) step *= 5;
    const key = tpl + step + this.dark + nb.paper + this.stage.clientWidth + 'x' + this.stage.clientHeight;
    if (key !== this.gridKey) {
      this.gridKey = key;
      const paper = this.dark ? DARK_PAPER : PAPERS[nb.paper] || PAPERS.white, L = paper.line, z = step + 'px';
      g.style.width = this.stage.clientWidth + 2 * step + 'px';
      g.style.height = this.stage.clientHeight + 2 * step + 'px';
      if (tpl === 'dotted') {
        g.style.backgroundImage = `radial-gradient(circle at 1px 1px, ${paper.dot} 1.1px, transparent 1.6px)`;
        g.style.backgroundSize = `${z} ${z}`;
      } else if (tpl === 'lined') {
        g.style.backgroundImage = `linear-gradient(to bottom, ${L} 1px, transparent 1px)`;
        g.style.backgroundSize = `100% ${z}`;
      } else {
        g.style.backgroundImage = `linear-gradient(to right, ${L} 1px, transparent 1px), linear-gradient(to bottom, ${L} 1px, transparent 1px)`;
        g.style.backgroundSize = `${z} ${z}`;
      }
      g.style.backgroundPosition = tpl === 'dotted' ? '-1px -1px' : '0 0';
    }
    const m = (v) => ((v % step) + step) % step - step;      // page 0,0 always falls on a grid line
    g.style.transform = `translate(${m(this.tx)}px,${m(this.ty)}px)`;
  }

  /* The scroll position a page gets when you turn to it: its top, as far as the zoom allows. */
  newPageTy() {
    const r = this.panRange();
    return clamp(12, r.y[0], r.y[1]);
  }

  zoomAt(cx, cy, s) {
    const [lo, hi] = this.zoomRange();
    s = clamp(s, lo, hi);
    const px = (cx - this.tx) / this.scale, py = (cy - this.ty) / this.scale;
    this.scale = s; this.tx = cx - px * s; this.ty = cy - py * s;
    this.clampPan(); this.applyTransform();
  }

  /* Momentum: the page keeps moving at the finger's speed and slows down smoothly, the way scrolling
     does everywhere else on iPad. It stops at the page edges, and any new touch or pencil stops it. */
  glide(vx, vy) {
    this.stopGlide();
    if (Math.hypot(vx, vy) < 0.25) return;
    let last = performance.now();
    const step = (t) => {
      const dt = Math.min(32, t - last), decay = Math.exp(-dt / 325);
      last = t;
      const x0 = this.tx + vx * dt, y0 = this.ty + vy * dt;
      this.tx = x0; this.ty = y0; this.clampPan();
      if (this.tx !== x0) vx = 0;
      if (this.ty !== y0) vy = 0;
      vx *= decay; vy *= decay;
      this.applyTransform();
      this.glideRaf = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(step) : 0;
    };
    this.glideRaf = requestAnimationFrame(step);
  }

  stopGlide() {
    if (this.glideRaf) cancelAnimationFrame(this.glideRaf);
    this.glideRaf = 0;
    if (this.settleTo) {                       // springing back: jump to where it was going
      const t = this.settleTo;
      this.settleTo = null;
      this.scale = t.scale; this.tx = t.tx; this.ty = t.ty;
      this.applyTransform();
    }
  }

  /* Whether the view is pulled past its limits (zoomed out too far, or dragged past an edge). */
  outOfBounds() {
    const [lo, hi] = this.zoomRange(), r = this.panRange(), e = 0.5;
    return this.scale < lo - 1e-6 || this.scale > hi + 1e-6 ||
      this.tx < r.x[0] - e || this.tx > r.x[1] + e || this.ty < r.y[0] - e || this.ty > r.y[1] + e;
  }

  /* Springs back from a rubber-band stretch: zooms back to the nearest allowed zoom around the point
     (cx, cy) of the screen the fingers were on, and back inside the edges. */
  settle(cx, cy) {
    this.stopGlide();
    const from = { scale: this.scale, tx: this.tx, ty: this.ty };
    const [lo, hi] = this.zoomRange(), s = clamp(this.scale, lo, hi);
    this.tx = cx - ((cx - this.tx) / this.scale) * s; this.ty = cy - ((cy - this.ty) / this.scale) * s;
    this.scale = s; this.clampPan();
    const to = { scale: this.scale, tx: this.tx, ty: this.ty };
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) { this.applyTransform(); return; }
    Object.assign(this, from);
    this.settleTo = to;
    // The point of the page under the fingers stays under them while the zoom eases back; any move
    // needed to get back inside the edges is eased in alongside.
    const px = (cx - from.tx) / from.scale, py = (cy - from.ty) / from.scale;
    const fixX = to.tx - (cx - px * to.scale), fixY = to.ty - (cy - py * to.scale);
    const t0 = performance.now(), dur = 320;
    const step = (t) => {
      if (this.settleTo !== to) return;
      const u = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - u, 3);   // ease out
      const sc = from.scale * Math.pow(to.scale / from.scale, e);
      this.scale = sc; this.tx = cx - px * sc + fixX * e; this.ty = cy - py * sc + fixY * e;
      if (u >= 1) { this.settleTo = null; this.glideRaf = 0; Object.assign(this, to); }
      else this.glideRaf = requestAnimationFrame(step);
      this.applyTransform();
    };
    this.glideRaf = requestAnimationFrame(step);
  }

  /* Redraw sharply once panning / zooming pauses. */
  renderSoon() {
    clearTimeout(this.resTimer);
    this.resTimer = setTimeout(() => { if (this.act || this.gesture || this.glideRaf) this.renderSoon(); else this.render(); }, 90);
  }

  /* Sizes the canvases to the visible area (plus a margin so a short pan shows ink straight away)
     at device pixel density, and draws everything for the current view. */
  render() {
    clearTimeout(this.resTimer);
    const cw = this.stage.clientWidth, ch = this.stage.clientHeight;
    if (!cw || !ch) return;
    const mx = Math.round(cw * 0.15), my = Math.round(ch * 0.15);
    const W = cw + 2 * mx, H = ch + 2 * my;
    const k = Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_CANVAS_PX / (W * H)));
    const pw = Math.round(W * k), ph = Math.round(H * k);
    for (const c of [this.main, this.live]) {
      if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }
      c.style.left = -mx + 'px'; c.style.top = -my + 'px';
      c.style.width = W + 'px'; c.style.height = H + 'px';
      c.style.transformOrigin = `${mx}px ${my}px`;
      c.style.transform = 'none';
    }
    this.rv = { tx: this.tx, ty: this.ty, s: this.scale, k: pw / W, mx, my };
    this.showBase();
    this.renderMain(); this.paintLive();
    if (this.host.setPos) this.host.setPos({ page: this.pageIndex, s: this.scale, tx: Math.round(this.tx), ty: Math.round(this.ty), cw });
  }

  ctxOf(canvas) {
    const ctx = canvas.getContext('2d'), v = this.rv, f = v.k * v.s;
    ctx.setTransform(f, 0, 0, f, v.k * (v.mx + v.tx), v.k * (v.my + v.ty));
    ctx.dark = this.dark;
    return ctx;
  }

  /* ---------------- whole-page snapshots ----------------
     Each page nearby (this one and the ones either side) keeps a snapshot of the whole page at
     about screen resolution, sitting under the sharp drawing. Panning past the sharp area shows the
     snapshot instead of blank paper, and a page turn slides a ready-made snapshot in. */

  baseK() {
    const nb = this.nb, fit = Math.min((this.stage.clientWidth - 24) / nb.w, 1.8) || 1;
    return Math.round(Math.min((window.devicePixelRatio || 1) * fit, Math.sqrt(BASE_PX / (nb.w * nb.h))) * 100) / 100;
  }

  baseFor(page) {
    const k = this.nb.board ? null : this.baseK();     // a whiteboard's snapshot picks its own size
    let b = this.bases.get(page);
    if (!b || (k !== null && b.k !== k)) {
      if (b) this.freeBase(b);
      b = { c: el('canvas', 'inknote-base'), k, dirty: true, bg: null, bgLoading: false };
      this.bases.set(page, b);
    }
    if (b.dirty) this.drawBase(page, b);
    return b;
  }

  drawBase(page, b) {
    const nb = this.nb, c = b.c;
    b.dirty = false;
    if (nb.board) { this.drawBoardBase(page, b); return; }
    b.ox = b.oy = 0; b.box = null;
    c.style.cssText = '';
    c.width = Math.round(nb.w * b.k); c.height = Math.round(nb.h * b.k);
    const ctx = c.getContext('2d');
    ctx.setTransform(b.k, 0, 0, b.k, 0, 0);
    ctx.dark = this.dark;
    drawTemplate(ctx, nb, page);
    if (page.bg) {
      const r = b.bg || this.bgCached(this.bgLow, page.bg, 1.5, 6, () => this.baseDirty(page));
      if (r && r.canvas) ctx.drawImage(r.canvas, r.fit.x, r.fit.y, r.fit.w, r.fit.h);
      if (!b.bg && !b.bgLoading) {                 // the imported PDF page at snapshot resolution
        b.bgLoading = true;
        this.bgCanvas(page.bg, b.k).then((res) => {
          if (this.bases.get(page) !== b) { res.canvas.width = 0; return; }
          b.bg = res; this.baseDirty(page, true);
        }, () => {});
      }
    }
    this.drawContent(ctx, page, null, null, () => this.baseDirty(page, true));
  }

  /* A whiteboard's snapshot covers just the area that has something on it (plus a margin, so a new
     stroke nearby can still be added to it), at up to screen resolution. */
  drawBoardBase(page, b) {
    const c = b.c, cb = contentBox(page);
    if (!cb) { c.width = c.height = 0; b.box = null; return; }
    const m = 200, box = { x0: cb.x0 - m, y0: cb.y0 - m, x1: cb.x1 + m, y1: cb.y1 + m }, w = box.x1 - box.x0, h = box.y1 - box.y0;
    b.k = Math.round(Math.min(window.devicePixelRatio || 1, Math.sqrt(BASE_PX / (w * h))) * 100) / 100;
    b.box = box; b.ox = box.x0; b.oy = box.y0;
    c.width = Math.max(1, Math.round(w * b.k)); c.height = Math.max(1, Math.round(h * b.k));
    Object.assign(c.style, { left: box.x0 + 'px', top: box.y0 + 'px', width: w + 'px', height: h + 'px' });
    const ctx = c.getContext('2d');
    ctx.setTransform(b.k, 0, 0, b.k, -box.x0 * b.k, -box.y0 * b.k);
    ctx.dark = this.dark;
    this.drawContent(ctx, page, null, null, () => this.baseDirty(page, true));
  }

  freeBase(b) {
    b.c.remove(); b.c.width = 0;
    if (b.bg && b.bg.canvas) b.bg.canvas.width = 0;
  }

  dropBases() {
    for (const b of this.bases.values()) this.freeBase(b);
    this.bases.clear();
  }

  /* The page changed: its snapshot is redrawn a moment after you stop (now: redraw right away). */
  baseDirty(page, now) {
    const b = this.bases.get(page);
    if (!b) return;
    b.dirty = true;
    if (now && !this.act && !this.turnState) { this.drawBase(page, b); return; }
    this.scheduleBases();
  }

  scheduleBases() {
    clearTimeout(this.baseTimer);
    this.baseTimer = setTimeout(() => this.updateBases(), 600);
  }

  /* Keeps snapshots of this page and its neighbours (drawn while idle), and only those. */
  updateBases() {
    if (this.act || this.gesture || this.turnState || this.glideRaf) { this.scheduleBases(); return; }
    const pages = this.nb.pages, i = this.pageIndex, keep = new Set([pages[i - 1], pages[i], pages[i + 1]]);
    for (const [p, b] of this.bases) if (!keep.has(p)) { this.freeBase(b); this.bases.delete(p); }
    this.showBase();
    for (const p of keep) if (p) this.baseFor(p);
  }

  /* Puts the current page's snapshot under the sharp drawing. */
  showBase() {
    let b = this.bases.get(this.page);
    if (!b || (!this.nb.board && b.k !== this.baseK())) b = this.baseFor(this.page);
    else if (b.dirty) this.scheduleBases();            // never redraw it in the way of the pencil
    if (b.c.parentNode !== this.pageEl) {
      for (const c of [...this.pageEl.children]) c.remove();
      this.pageEl.appendChild(b.c);
    }
  }

  /* Shows (on) or hides the neighbouring pages used while turning. */
  showSides(on) {
    this.sides.forEach((el, j) => {
      const p = on ? this.nb.pages[this.pageIndex + (j ? 1 : -1)] : null;
      if (!p) { el.style.visibility = 'hidden'; return; }
      const b = this.baseFor(p);
      if (b.c.parentNode !== el) { for (const c of [...el.children]) c.remove(); el.appendChild(b.c); }
      el.style.visibility = 'visible';
    });
  }

  /* ---------------- painting ---------------- */

  renderMain() {
    if (!this.rv) return;
    const nb = this.nb, page = this.page;
    const raw = this.main.getContext('2d');
    raw.setTransform(1, 0, 0, 1, 0, 0);
    raw.clearRect(0, 0, this.main.width, this.main.height);
    const ctx = this.ctxOf(this.main);
    ctx.save();
    if (!nb.board) {                                   // a whiteboard has no edge, and its grid is the CSS one
      ctx.beginPath(); ctx.rect(0, 0, nb.w, nb.h); ctx.clip();
      drawTemplate(ctx, nb, page);
    }
    if (page.bg) this.drawBg(ctx, page.bg);
    const v = this.rv, W = this.main.width / v.k, H = this.main.height / v.k;   // skip off-screen ink
    const x0 = (-v.mx - v.tx) / v.s, y0 = (-v.my - v.ty) / v.s, x1 = x0 + W / v.s, y1 = y0 + H / v.s;
    const ed = this.textEd && this.textEd.orig;
    this.drawContent(ctx, page, (o) => this.sel.has(o) || o === ed, [x0, y0, x1, y1], this.imgRedraw);
    ctx.restore();
  }

  /* Pictures, then text boxes, then ink — so you can write on top of both. skip(o) leaves
     something out; view [x0, y0, x1, y1] skips what is off screen; onImg runs once a picture
     that was still loading is ready. */
  drawContent(ctx, page, skip, view, onImg) {
    const vis = (o) => {
      if (skip && skip(o)) return false;
      if (!view) return true;
      const b = boxOf(o);
      return !(b.x1 < view[0] || b.x0 > view[2] || b.y1 < view[1] || b.y0 > view[3]);
    };
    const items = page.items || [];
    for (const it of items) if (it.k === 'img' && vis(it)) drawPicture(ctx, it, this.image(it.src, onImg));
    for (const it of items) if (it.k === 'text' && vis(it)) drawText(ctx, it);
    for (const s of page.strokes) if (vis(s)) drawStroke(ctx, s);
  }

  clearLive() {
    const ctx = this.live.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.live.width, this.live.height);
  }

  queueLive() {
    if (this.liveQueued) return;
    this.liveQueued = true;
    requestAnimationFrame(() => { this.liveQueued = false; this.paintLive(); });
  }

  paintLive() {
    if (!this.rv) return;
    const a = this.act;
    if (a && a.type === 'stroke') return this.paintLiveStroke(a);
    this.clearLive();
    const ctx = this.ctxOf(this.live), px = 1 / this.rv.s;
    if (this.sel.size && this.selBox) {
      const M = this.selM;
      ctx.save();
      if (M) ctx.transform(M[0], M[1], M[2], M[3], M[4], M[5]);
      this.drawContent(ctx, this.page, (o) => !this.sel.has(o), null, this.liveRedraw);
      ctx.restore();
      // Frame and handles are drawn untransformed so they keep a constant on-screen size.
      const f = this.selFrame(), c = f.corners;
      ctx.strokeStyle = '#3b82f6'; ctx.lineWidth = 1.2 * px; ctx.setLineDash([5 * px, 4 * px]);
      ctx.beginPath(); ctx.moveTo(c[0][0], c[0][1]);
      for (let i = 1; i < 4; i++) ctx.lineTo(c[i][0], c[i][1]);
      ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(f.top[0], f.top[1]); ctx.lineTo(f.rot[0], f.rot[1]); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.lineWidth = 1.5 * px;
      for (const q of c.concat([f.rot])) {
        ctx.beginPath(); ctx.arc(q[0], q[1], 6 * px, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      const sides = this.textSides();
      if (sides) {
        for (const q of [sides.wl, sides.wr]) {
          ctx.save(); ctx.translate(q[0], q[1]); ctx.rotate(sides.it.rot || 0);
          ctx.beginPath(); ctx.roundRect ? ctx.roundRect(-3.5 * px, -11 * px, 7 * px, 22 * px, 3.5 * px) : ctx.rect(-3.5 * px, -11 * px, 7 * px, 22 * px);
          ctx.fill(); ctx.stroke(); ctx.restore();
        }
      }
    }
    if (a && a.type === 'lasso') {
      ctx.strokeStyle = '#3b82f6'; ctx.lineWidth = 1.4 * px; ctx.setLineDash([5 * px, 4 * px]);
      ctx.beginPath(); ctx.moveTo(a.pts[0], a.pts[1]);
      for (let i = 2; i < a.pts.length; i += 2) ctx.lineTo(a.pts[i], a.pts[i + 1]);
      ctx.stroke(); ctx.setLineDash([]);
    } else if (a && a.type === 'erase') {
      ctx.strokeStyle = 'rgba(90,90,90,.8)'; ctx.fillStyle = 'rgba(255,255,255,.5)'; ctx.lineWidth = px;
      ctx.beginPath(); ctx.arc(a.x, a.y, this.prefs.eraserSize / 2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
  }

  /* While writing, the stroke is redrawn each frame right up to the pencil tip (the stabilised
     curve plus a final piece to the raw pen position), clearing only the area it covers. */
  paintLiveStroke(a) {
    const s = a.s, ctx = this.ctxOf(this.live);
    let p = a.snapped || (a.rx === s.p[s.p.length - 3] && a.ry === s.p[s.p.length - 2]
      ? s.p : s.p.concat([r2(a.rx), r2(a.ry), r2(a.sp)]));
    if (a.pred && !a.snapped) p = p.concat(a.pred);
    const tmp = { t: s.t, c: s.c, w: s.w, p };
    if (a.box) {
      const b = a.box;
      ctx.clearRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
    }
    const b = ptsBox(p, 3), m = s.w * 2 + 2 / (this.rv.k * this.rv.s);
    a.box = { x0: b.x0 - m, y0: b.y0 - m, x1: b.x1 + m, y1: b.y1 + m };
    ctx.save();
    drawStroke(ctx, tmp);
    ctx.restore();
  }

  /* ---------------- input ---------------- */

  /* Pen coordinates come from where the page is actually drawn (its on-screen box), not from the
     model's tx/ty, so any outside offset — scrolled containers, sidebars, a running animation,
     Obsidian's own zoom — can't make ink land away from the pencil tip. */
  measureOrigin() {
    this.stopGlide();
    if (this.turnState) this.finishTurn();               // pencil down mid-turn: land on the new page now
    if (this.viewEl.getAnimations) for (const an of this.viewEl.getAnimations()) an.finish();
    const v = this.rv;
    if (!v || v.s !== this.scale || v.tx !== this.tx || v.ty !== this.ty) this.render();   // sharp before writing
    const r = this.pageEl.getBoundingClientRect();
    const k = r.width > 0 ? r.width / this.nb.w : this.scale;
    this.origin = { x: r.left, y: r.top, k };
  }

  toPage(e) {
    const o = this.origin;
    return [(e.clientX - o.x) / o.k, (e.clientY - o.y) / o.k];
  }

  pressure(e) {
    if (!this.prefs.pressure || e.pointerType !== 'pen') return 0.5;
    return r2(clamp(e.pressure || 0, 0.05, 1));
  }

  onDown(e) {
    if (this.selBar.contains(e.target) || this.dock.contains(e.target) || this.inTextEditor(e.target)) return;
    this.stopGlide();
    this.rect = this.stage.getBoundingClientRect();
    // Pencil or mouse down elsewhere finishes typing; fingers just scroll and zoom around it.
    this.wasTyping = !!this.textEd && e.pointerType !== 'touch';
    if (this.wasTyping) this.closeText();
    if (!this.textEd) this.root.focus({ preventScroll: true });
    try { this.stage.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }

    if (e.pointerType === 'touch') {
      // The first finger of a new touch means every finger we still remember has really gone
      // (iOS sometimes never reports a palm lifting); forget them so they can't act as a phantom
      // second finger.
      if (e.isPrimary && this.touches.size) {
        if (this.act && this.act.touch) this.endAct();
        this.touches.clear(); this.endGesture(true);
      }
      if (this.act && !this.act.touch) return;              // pencil is down: this is a resting palm
      // A hand landing just after the pencil lifts, or while the pencil hovers over the screen
      // (iPads that sense a hovering pencil), is a palm, not a scroll.
      const now = performance.now();
      if (!this.touches.size && (now - this.penUpAt < 500 || now - this.penNearAt < 400)) return;
      // A contact far bigger than a fingertip is the side of a hand.
      if (Math.max(e.width || 0, e.height || 0) >= 90) return;
      this.touches.set(e.pointerId, { x: e.clientX - this.rect.left, y: e.clientY - this.rect.top });
      if (this.prefs.fingerDraw && this.touches.size === 1 && !this.act) { this.measureOrigin(); this.beginAct(e); return; }
      if (this.act) this.cancelAct();                       // second finger: stop drawing, start pinch
      this.beginGesture(this.gesture && this.gesture.pinched);
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // The pencil is touching down, so whatever was in progress is over. (If a pencil-up was lost
    // this used to leave the editor waiting for it forever, ignoring every new stroke.)
    if (this.act) this.endAct();
    e.preventDefault();
    if (this.gesture) {                                     // pencil wins over any finger gesture
      const g = this.gesture;
      this.endGesture(true);
      // Fingers still down when the pencil lands are the writing hand: undo any scroll or zoom
      // they caused on the way down.
      if (performance.now() - g.t0 < 1500) {
        this.scale = g.v0.scale; this.tx = g.v0.tx; this.ty = g.v0.ty;
        this.clampPan(); this.applyTransform();
      }
    }
    this.touches.clear();
    if (e.pointerType === 'pen') this.armGuard();
    this.measureOrigin();
    this.beginAct(e);
  }

  onMove(e) {
    const a = this.act;
    if (a && a.id === e.pointerId) { this.moveAct(e); return; }
    if (e.pointerType === 'pen' && !e.buttons) this.pencilNear();
    const t = this.touches.get(e.pointerId);
    if (t && this.gesture) {
      t.x = e.clientX - this.rect.left; t.y = e.clientY - this.rect.top;
      // Each finger reports separately; apply them together once per frame so a pinch doesn't jitter.
      if (!this.gestureQueued) {
        this.gestureQueued = true;
        requestAnimationFrame(() => { this.gestureQueued = false; if (this.gesture) this.moveGesture(); });
      }
    }
  }

  onUp(e) {
    const a = this.act;
    if (a && a.id === e.pointerId) {
      this.touches.delete(e.pointerId);
      if (!a.touch) this.penUpAt = performance.now();
      if (e.pointerType === 'pen') this.armGuard();        // a few more seconds from now
      this.endAct();
      return;
    }
    if (this.touches.delete(e.pointerId) && this.gesture) {
      // After a pinch the remaining finger only pans; it never turns the page.
      if (this.touches.size) this.beginGesture(this.gesture.pinched || this.gesture.mode === 'pinch');
      else this.endGesture(false);
    }
  }

  /* The pencil is hovering just above the screen, so it is about to write: a one-finger scroll that
     has only just started is the writing hand coming down. Put the page back where it was. */
  pencilNear() {
    const now = performance.now(), g = this.gesture;
    this.penNearAt = now;
    this.armGuard();
    this.stopGlide();
    if (g && !g.pinched && g.mode !== 'swipe' && now - g.t0 < 1500) {
      this.endGesture(true);
      this.touches.clear();
      this.scale = g.v0.scale; this.tx = g.v0.tx; this.ty = g.v0.ty;
      this.clampPan(); this.applyTransform();
    }
  }

  /* Drops every pointer we are tracking (finishing a stroke in progress). */
  resetInput() {
    if (this.act) this.endAct();
    this.touches.clear();
    this.endGesture(true);
  }

  onWheel(e) {
    e.preventDefault();
    this.stopGlide();
    const r = this.stage.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      this.zoomAt(e.clientX - r.left, e.clientY - r.top, this.scale * Math.exp(-e.deltaY * 0.01));
    } else {
      this.tx -= e.deltaX; this.ty -= e.deltaY;
      this.clampPan(); this.applyTransform();
    }
  }

  onKey(e) {
    if (this.inTextEditor(e.target)) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    let done = true;
    if (k === 'escape' && this.focusMode) this.focusOpen ? this.setFocusOpen(false) : this.setFocus(false);
    else if (mod && k === 'z') e.shiftKey ? this.redo() : this.undo();
    else if (mod && k === 'y') this.redo();
    else if (mod && k === 'v') {
      // Let the browser's paste event come through (it may carry a PDF); fall back to ink paste.
      this.pasteSeen = false;
      setTimeout(() => { if (!this.pasteSeen) this.paste(); }, 80);
      return;
    }
    else if (this.sel.size && mod && k === 'c') this.copySel();
    else if (this.sel.size && mod && k === 'x') { this.copySel(); this.deleteSel(); }
    else if (this.sel.size && (k === 'delete' || k === 'backspace')) this.deleteSel();
    else if (!mod && !this.sel.size && !this.nb.board && (k === 'arrowright' || k === 'pagedown')) this.goTo(this.pageIndex + 1, 1);
    else if (!mod && !this.sel.size && !this.nb.board && (k === 'arrowleft' || k === 'pageup')) this.goTo(this.pageIndex - 1, -1);
    else done = false;
    if (done) { e.preventDefault(); e.stopPropagation(); }
  }

  onPaste(e) {
    this.pasteSeen = true;
    if (this.inTextEditor(e.target)) return;                // ordinary text paste into a text box
    const files = e.clipboardData ? Array.from(e.clipboardData.files || []) : [];
    const pdf = files.find((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name || ''));
    const pic = files.find((f) => /^image\//.test(f.type));
    e.preventDefault();
    if (pdf) this.importPdfFile(pdf);
    else if (pic) this.insertImageFile(pic);
    else this.paste();
  }

  /* ---------------- finger gestures: pan, pinch-zoom, page swipe ---------------- */

  centroid() {
    let x = 0, y = 0;
    for (const t of this.touches.values()) { x += t.x; y += t.y; }
    const n = this.touches.size, pts = [...this.touches.values()];
    return { x: x / n, y: y / n, d: n >= 2 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0 };
  }

  beginGesture(pinched) {
    const c = this.centroid(), old = this.gesture;
    if (old && old.mode === 'swipe' && old.swipe) this.applyTransform();   // drop a half-done swipe
    const two = this.touches.size >= 2;
    this.gesture = {
      n: this.touches.size, cx: c.x, cy: c.y, d: c.d,
      scale: this.scale, tx: this.tx, ty: this.ty,
      mode: two ? 'pinch' : pinched ? 'pan' : 'undecided', swipe: 0, lastX: c.x, lastY: c.y,
      pinched: !!pinched || two,
      armed: false,
      t0: old ? old.t0 : performance.now(),
      // One finger right after writing is most likely the writing hand settling: it has to move
      // further, and for a moment longer, before the page follows.
      ...this.fingerSlop(two || pinched),
      v0: old ? old.v0 : { scale: this.scale, tx: this.tx, ty: this.ty },   // view before any finger moved it
    };
  }

  fingerSlop(none) {
    const now = performance.now(), writing = now - Math.max(this.penUpAt, this.penNearAt) < 3000;
    return { settle: 0, slop: none || !writing ? 10 : 18 };
  }

  moveGesture() {
    const g = this.gesture, c = this.centroid();
    if (g.mode === 'pinch') {
      if (g.d < 1) return;
      // Two contacts that barely move are a resting hand, not a pinch.
      if (!g.armed) {
        if (Math.abs(c.d - g.d) < 8 && Math.hypot(c.x - g.cx, c.y - g.cy) < 8) return;
        g.armed = true; g.cx = c.x; g.cy = c.y; g.d = c.d;
        return;
      }
      // Past the zoom limits the page resists, then springs back when the fingers lift.
      const [lo, hi] = this.zoomRange(), raw = g.scale * (c.d / g.d);
      const s = raw < lo ? lo * Math.exp(-stretch(Math.log(lo / raw), 0.35)) : raw > hi ? hi * Math.exp(stretch(Math.log(raw / hi), 0.35)) : raw;
      this.scale = s;
      g.lastX = c.x; g.lastY = c.y;
      const r = this.panRange(), cw = this.stage.clientWidth, ch = this.stage.clientHeight;
      this.tx = rubber(c.x - ((g.cx - g.tx) / g.scale) * s, r.x[0], r.x[1], cw);
      this.ty = rubber(c.y - ((g.cy - g.ty) / g.scale) * s, r.y[0], r.y[1], ch);
      this.applyTransform();
      return;
    }
    let dx = c.x - g.cx, dy = c.y - g.cy;
    // A palm that lands just before the pencil moves a little as it settles. Holding the page still
    // for the first moment means it never visibly jumps when the pencil then cancels the scroll.
    if (g.settle && performance.now() < g.settle) {
      if (!g.settleTimer) g.settleTimer = setTimeout(() => { if (this.gesture === g) this.moveGesture(); }, g.settle - performance.now() + 5);
      return;
    }
    if (g.mode === 'undecided') {
      if (Math.hypot(dx, dy) < g.slop) return;
      // A sideways drag turns the page, unless the zoomed page can still scroll that way.
      const r = this.panRange();
      const stuck = dx < 0 ? this.tx <= r.x[0] + 0.5 : this.tx >= r.x[1] - 0.5;
      g.mode = Math.abs(dx) > Math.abs(dy) * 1.2 && stuck ? 'swipe' : 'pan';
      if (g.mode === 'swipe') { if (this.turnState) this.finishTurn(); this.showSides(true); }
      // A scroll follows the finger from here on, so the page doesn't jump by the distance it took
      // to decide. (A page swipe keeps counting from the start: its distance decides the turn.)
      if (g.mode === 'pan') { g.cx = c.x; g.cy = c.y; dx = dy = 0; }
    }
    if (g.mode === 'pan') {
      // Dragged past an edge, the page stretches away from it and springs back on release.
      const r = this.panRange();
      // A direction the page can't scroll in at all stays put, so a slightly slanted scroll doesn't
      // make the page wobble from side to side.
      this.tx = r.x[0] === r.x[1] ? r.x[0] : rubber(g.tx + dx, r.x[0], r.x[1], this.stage.clientWidth);
      this.ty = r.y[0] === r.y[1] ? r.y[0] : rubber(g.ty + dy, r.y[0], r.y[1], this.stage.clientHeight);
      g.lastX = c.x; g.lastY = c.y;
      this.applyTransform();
      // Finger speed (px per ms, smoothed) so the page can keep gliding after the finger lifts.
      const now = performance.now();
      if (g.pt) {
        const dt = Math.max(1, now - g.pt);
        g.pvx = 0.5 * (g.pvx || 0) + 0.5 * ((c.x - g.px) / dt);
        g.pvy = 0.5 * (g.pvy || 0) + 0.5 * ((c.y - g.py) / dt);
      }
      g.px = c.x; g.py = c.y; g.pt = now;
    } else {
      const last = this.pageIndex === this.nb.pages.length - 1;
      const now = performance.now();
      if (g.lt) g.vx = 0.7 * (g.vx || 0) + 0.3 * ((dx - g.lx) / Math.max(1, now - g.lt));   // px per ms, smoothed
      g.lx = dx; g.lt = now;
      g.swipe = dx > 0 && this.pageIndex === 0 ? dx * 0.25 : dx;
      this.applyTransform(g.swipe);
      if (last && dx < 0) {
        this.hint.textContent = dx < -130 ? 'Release for new page' : 'New page';
        this.hint.style.opacity = String(clamp(-dx / 130, 0, 1));
      } else this.hint.style.opacity = '0';
    }
  }

  endGesture(cancel) {
    const g = this.gesture;
    this.gesture = null;
    this.hint.style.opacity = '0';
    if (cancel && this.outOfBounds()) { this.clampPan(); this.applyTransform(); }   // the pencil needs a still page
    // Stretched past an edge or a zoom limit: spring back. Otherwise a one-finger scroll that was
    // still moving when the finger lifted keeps gliding.
    if (g && !cancel && g.mode !== 'swipe' && this.outOfBounds()) {
      this.settle(g.lastX !== undefined ? g.lastX : this.stage.clientWidth / 2, g.lastY !== undefined ? g.lastY : this.stage.clientHeight / 2);
    } else if (g && !cancel && g.mode === 'pan' && !g.pinched && g.pt && performance.now() - g.pt < 80) this.glide(g.pvx || 0, g.pvy || 0);
    if (!g || g.mode !== 'swipe') return;
    const dx = cancel ? 0 : g.swipe, last = this.pageIndex === this.nb.pages.length - 1, v = g.vx || 0;
    // A long drag or a quick flick turns the page.
    const fwd = dx < -70 || (dx < -20 && v < -0.35), back = dx > 70 || (dx > 20 && v > 0.35);
    if (fwd && !last) { this.turn(1, dx); return; }
    if (back && this.pageIndex > 0) { this.turn(-1, dx); return; }
    if (dx < -130 && last) { this.applyTransform(); this.showSides(false); this.addPage(); return; }
    this.applyTransform();
    if (this.viewEl.animate && dx) {
      const an = this.viewEl.animate([{ transform: this.slideCss(dx) }, { transform: 'none' }], { duration: 160, easing: 'cubic-bezier(.25,.8,.3,1)' });
      an.onfinish = () => { if (!this.gesture && !this.turnState) this.showSides(false); };
    } else this.showSides(false);
  }

  /* ---------------- pencil actions ---------------- */

  beginAct(e) {
    const [x, y] = this.toPage(e), p = this.prefs, id = e.pointerId, touch = e.pointerType === 'touch';
    let tool = p.tool;
    if (e.pointerType === 'pen' && ((e.buttons & 32) || e.button === 5)) tool = 'eraser';   // pencil eraser end / button
    if (tool === 'text') {
      const h = this.sel.size ? this.selHandleAt(x, y) : null;
      const hit = h === null ? this.textHit(x, y) : null;
      if (h !== null) {
        this.startTransform(h, x, y, id, touch);              // a handle of the selected box
      } else if (hit) {
        // First tap selects the box (frame and handles show); a tap on a box that is already
        // selected opens it for typing. Either way, dragging moves it.
        const again = this.sel.size === 1 && this.sel.has(hit);
        if (!again) this.select(new Set([hit]));
        this.startTransform(null, x, y, id, touch);
        this.act.editOnTap = again;
      } else {
        this.clearSelection();
        this.act = { type: 'tap', id, touch, x0: x, y0: y, moved: false, typing: this.wasTyping };
      }
    } else if (tool === 'eraser') {
      this.clearSelection();
      this.act = { type: 'erase', id, touch, x, y, changed: false };
      this.eraseAlong(x, y, x, y);
      this.queueLive();
    } else if (tool === 'lasso') {
      const h = this.sel.size ? this.selHandleAt(x, y) : null;
      if (h !== null || (this.sel.size && this.inSelBox(x, y))) {
        this.startTransform(h, x, y, id, touch);
      } else {
        this.clearSelection();
        this.act = { type: 'lasso', id, touch, pts: [x, y] };
      }
    } else {
      const hl = tool === 'highlighter', pr = this.pressure(e);
      this.act = {
        type: 'stroke', id, touch, tool,
        s: { t: hl ? 'highlighter' : 'pen', c: hl ? p.hlColor : p.penColor, w: hl ? p.hlSize : p.penSize, p: [r2(x), r2(y), pr] },
        sx: x, sy: y, sp: pr,           // stabilised position
        rx: x, ry: y,                   // raw position
        ax: x, ay: y,                   // anchor for hold-to-snap
        box: null, snapped: null, timer: 0,
      };
      this.armHold(this.act);
    }
  }

  /* Moves (h null), resizes (h = corner 0-3) or turns (h = 'rot') the selection. */
  startTransform(h, x, y, id, touch) {
    const b = this.selBox, f = this.selFrame();
    const act = { type: 'move', id, touch, x0: x, y0: y };
    if (h === 'wl' || h === 'wr') {
      Object.assign(act, { type: 'width', side: h, it0: [...this.sel][0], pushed: false });
    } else if (h === 'rot') {
      Object.assign(act, { type: 'rotate', cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2 });
      act.a0 = Math.atan2(y - act.cy, x - act.cx);
    } else if (h !== null && h !== undefined) {
      const fx = f.corners[(h + 2) % 4], cx = f.corners[h];  // scale about the opposite corner
      Object.assign(act, { type: 'scale', fx: fx[0], fy: fx[1], vx: cx[0] - fx[0], vy: cx[1] - fx[1] });
    }
    this.act = act;
    this.selBar.style.display = 'none';
  }

  moveAct(e) {
    const a = this.act;
    if (a.type === 'stroke') {
      const co = e.getCoalescedEvents ? e.getCoalescedEvents() : null;   // full-rate pencil samples
      const list = co && co.length ? co : [e];
      for (const ev of list) { const [x, y] = this.toPage(ev); this.addPoint(a, x, y, this.pressure(ev)); }
      // Where iPadOS expects the pencil to be next: drawn at the tip so the ink keeps up with the
      // pencil, then replaced by the real points as they arrive (it is never saved).
      a.pred = null;
      const pr = !a.shape && e.getPredictedEvents ? e.getPredictedEvents() : null;
      if (pr && pr.length) {
        const [px, py] = this.toPage(pr[pr.length - 1]);
        if (Math.hypot(px - a.rx, py - a.ry) < 24 / this.scale) a.pred = [r2(px), r2(py), r2(a.sp)];
      }
    } else {
      const [x, y] = this.toPage(e);
      if (a.type === 'tap') { if (Math.hypot(x - a.x0, y - a.y0) > 8 / this.scale) a.moved = true; }
      else if (a.type === 'erase') { this.eraseAlong(a.x, a.y, x, y); a.x = x; a.y = y; }
      else if (a.type === 'lasso') a.pts.push(x, y);
      else if (a.type === 'move') this.selM = [1, 0, 0, 1, x - a.x0, y - a.y0];
      else if (a.type === 'width') {
        const o = a.it0, c = Math.cos(o.rot || 0), sn = Math.sin(o.rot || 0);
        const d = (x - a.x0) * c + (y - a.y0) * sn;             // movement along the box's own width
        const w = r2(clamp(o.w + (a.side === 'wr' ? d : -d), 24, this.nb.w * 1.5));
        if (!a.pushed) { if (Math.abs(d) < 2 / this.scale) return; this.pushHistory(); a.pushed = true; }
        // The opposite side stays where it is.
        this.transformSel(() => Object.assign({}, o, { w, x: a.side === 'wr' ? o.x : r2(o.x + o.w - w) }));
      }
      else if (a.type === 'scale') {
        const l2 = a.vx * a.vx + a.vy * a.vy;
        const k = Math.max(0.05, ((x - a.fx) * a.vx + (y - a.fy) * a.vy) / (l2 || 1));
        this.selM = [k, 0, 0, k, a.fx - k * a.fx, a.fy - k * a.fy];
      } else if (a.type === 'rotate') {
        let t = Math.atan2(y - a.cy, x - a.cx) - a.a0;
        const q = Math.PI / 2, near = Math.round(t / q) * q;   // click to 0 / 90 / 180 / 270 degrees
        if (Math.abs(t - near) < 0.07) t = near;
        const c = Math.cos(t), s = Math.sin(t);
        this.selM = [c, s, -s, c, a.cx - c * a.cx + s * a.cy, a.cy - s * a.cx - c * a.cy];
      }
    }
    this.queueLive();
  }

  addPoint(a, x, y, pr) {
    a.rx = x; a.ry = y;
    const sh = a.shape;
    if (sh) {
      // Still holding after the snap: the pen drags a line's end point, or resizes (and turns) a
      // circle / ellipse around its centre.
      if (sh.k === 'line') { sh.bx = x; sh.by = y; }
      else if (sh.k === 'rect') {
        const b = a.base, k = Math.max(0.05, Math.hypot(x - b.cx, y - b.cy) / a.d0);
        sh.hx = b.hx * k; sh.hy = b.hy * k;
      } else {
        const b = a.base, k = Math.max(0.05, Math.hypot(x - b.cx, y - b.cy) / a.d0);
        sh.rx = b.rx * k; sh.ry = b.ry * k;
        if (b.rx !== b.ry) sh.rot = b.rot + Math.atan2(y - b.cy, x - b.cx) - a.a0;
      }
      a.snapped = shapePts(sh);
      return;
    }
    if (Math.hypot(x - a.ax, y - a.ay) > 8 / this.scale) { a.ax = x; a.ay = y; this.armHold(a); }
    const k = 1 - clamp(this.prefs.stabilize, 0, 0.9);  // stabiliser: ink trails the pen slightly
    a.sx += (x - a.sx) * k; a.sy += (y - a.sy) * k; a.sp += (pr - a.sp) * k;
    const p = a.s.p, n = p.length;
    if (Math.hypot(a.sx - p[n - 3], a.sy - p[n - 2]) < 0.4) return;
    p.push(r2(a.sx), r2(a.sy), r2(a.sp));
  }

  armHold(a) {
    clearTimeout(a.timer);
    if (!this.prefs.holdSnap) return;
    a.timer = setTimeout(() => {
      if (this.act !== a || a.shape) return;
      const sh = recognizeShape(a.s.p.concat([r2(a.rx), r2(a.ry), r2(a.sp)]));
      if (!sh) return;
      a.shape = sh; a.snapped = shapePts(sh); a.base = Object.assign({}, sh);
      if (sh.k === 'ell' || sh.k === 'rect') {
        a.d0 = Math.max(4, Math.hypot(a.rx - sh.cx, a.ry - sh.cy));
        a.a0 = Math.atan2(a.ry - sh.cy, a.rx - sh.cx);
      }
      this.queueLive();
    }, 200);
  }

  cancelAct() {
    const a = this.act;
    this.act = null;
    if (!a) return;
    clearTimeout(a.timer);
    if (a.type === 'move' || a.type === 'scale' || a.type === 'rotate' || a.type === 'width') { this.selM = null; this.placeSelBar(); }
    if (a.type === 'width' && a.pushed) this.changed();
    if (a.type === 'erase' && a.changed) this.changed();
    this.paintLive();
  }

  endAct() {
    const a = this.act, page = this.page;
    this.act = null;
    if (a.type === 'stroke') {
      clearTimeout(a.timer);
      const p = a.s.p;
      if (!a.snapped && Math.hypot(a.rx - p[p.length - 3], a.ry - p[p.length - 2]) > 0.05) p.push(r2(a.rx), r2(a.ry), r2(a.sp));
      let snapped = a.snapped;
      if (!snapped && a.tool === 'pen' && this.prefs.scribbleErase && isScribble(p)) {
        const hit = new Set(page.strokes.filter((s) => scribbleHits(p, s)));
        if (hit.size) {
          this.pushHistory();
          page.strokes = page.strokes.filter((s) => !hit.has(s));
          this.clearLive(); this.renderMain(); this.changed();
          return;
        }
      }
      a.s.p = snapped || simplify(a.s);
      this.pushHistory();
      page.strokes.push(a.s);
      drawStroke(this.ctxOf(this.main), a.s);
      this.clearLive(); this.changed(a.s);
      return;
    }
    if (a.type === 'tap') {
      if (!a.moved && !a.typing) this.textAt(a.x0, a.y0);
    } else if (a.type === 'erase') {
      if (a.changed) this.changed();
    } else if (a.type === 'lasso') {
      const poly = a.pts;
      if (poly.length >= 8 && pathLength(poly, 2) > 10) {
        const pb = ptsBox(poly, 2), set = new Set();
        for (const s of page.strokes) {
          const b = strokeBox(s);
          if (b.x1 < pb.x0 || b.x0 > pb.x1 || b.y1 < pb.y0 || b.y0 > pb.y1) continue;
          let inside = 0;
          for (let i = 0; i < s.p.length; i += 3) if (inPolygon(s.p[i], s.p[i + 1], poly)) inside++;
          if (inside / (s.p.length / 3) >= 0.6) set.add(s);
        }
        for (const it of page.items || []) {
          const w = it.k === 'text' ? Math.min(it.w, textWidth(it) + 2 * TEXT_PAD) : it.w, h = itemH(it);
          let inside = 0;
          for (let gx = 1; gx <= 3; gx++) for (let gy = 1; gy <= 3; gy++) {
            const [px, py] = itemPt(it, it.x + (w * gx) / 4, it.y + (h * gy) / 4);
            if (inPolygon(px, py, poly)) inside++;
          }
          if (inside >= 5) set.add(it);
        }
        if (set.size) this.select(set);
      } else {
        const hit = this.objectAt(poly[0], poly[1]);              // a tap selects what is under it
        if (hit) this.select(new Set([hit]));
      }
    } else if (a.type === 'width') {
      if (a.pushed) this.changed();
      this.placeSelBar(); this.queueLive();
    } else if (a.type === 'move' && a.editOnTap !== undefined && (!this.selM || Math.hypot(this.selM[4], this.selM[5]) < 6 / this.scale)) {
      // A tap with the text tool (a pencil tap always wobbles a little): nothing moves.
      this.selM = null;
      if (a.editOnTap) {
        const it = [...this.sel][0];
        this.dropSelection(); this.renderMain(); this.queueLive();
        if (it) this.openText(it);
      } else { this.placeSelBar(); this.queueLive(); }
    } else if (a.type === 'move' || a.type === 'scale' || a.type === 'rotate') {
      const M = this.selM;
      this.selM = null;
      if (M && (M[0] !== 1 || M[1] !== 0 || M[2] !== 0 || M[3] !== 1 || M[4] || M[5])) {
        const k = Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2]));   // resizing scales line width too
        this.pushHistory();
        this.transformSel((s) => {
          if (!s.p) return transformItem(s, M, k);
          const q = s.p.slice();
          for (let i = 0; i < q.length; i += 3) {
            const x = q[i], y = q[i + 1];
            q[i] = r2(M[0] * x + M[2] * y + M[4]); q[i + 1] = r2(M[1] * x + M[3] * y + M[5]);
          }
          return Object.assign({}, s, { p: q, w: Math.max(0.2, r2(s.w * k)) });
        });
        this.changed();
      }
      this.placeSelBar();
    }
    this.queueLive();
  }

  eraseAlong(x0, y0, x1, y1) {
    const a = this.act, page = this.page, size = this.prefs.eraserSize, len = Math.hypot(x1 - x0, y1 - y0);
    let next = null;
    if (this.prefs.eraserMode !== 'stroke') {
      // Precise: stamp the eraser circle along its path, cutting out whatever lies under it.
      const R = size / 2, steps = Math.max(1, Math.ceil(len / Math.max(R * 0.5, 0.5)));
      let list = page.strokes;
      for (let k = 0; k <= steps; k++) {
        const t = k / steps, x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t;
        let out = null;
        for (let i = 0; i < list.length; i++) {
          const parts = cutStroke(list[i], x, y, R);
          if (parts) { if (!out) out = list.slice(0, i); for (const q of parts) out.push(q); }
          else if (out) out.push(list[i]);
        }
        if (out) next = list = out;
      }
    } else {
      // Whole strokes: only the inner part of the circle counts, so it has to really pass over the ink.
      const r = size * 0.3, steps = Math.max(1, Math.ceil(len / Math.max(r, 1)));
      let hit = null;
      for (const s of page.strokes) {
        for (let k = 0; k <= steps; k++) {
          const t = k / steps;
          if (strokeNear(s, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, r)) { (hit || (hit = new Set())).add(s); break; }
        }
      }
      if (hit) next = page.strokes.filter((s) => !hit.has(s));
    }
    if (!next) return;
    if (!a.changed) { this.pushHistory(); a.changed = true; }
    page.strokes = next;
    this.renderMain();
  }

  /* ---------------- selection (lasso) ---------------- */

  buildSelBar() {
    this.selBar.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.editBtn = this.btn(this.selBar, 'pencil-line|type', 'Edit text', () => {
      const it = [...this.sel][0];
      this.clearSelection(); this.openText(it);
    });
    this.btn(this.selBar, 'copy', 'Copy', () => { this.copySel(); this.host.notice('Copied — paste on any page or notebook'); });
    this.btn(this.selBar, 'scissors', 'Cut', () => { this.copySel(); this.deleteSel(); });
    this.btn(this.selBar, 'copy-plus|files', 'Duplicate', () => this.pasteStrokes(this.selObjects(), 14, 14));
    this.btn(this.selBar, 'trash-2|trash', 'Delete', () => this.deleteSel());
  }

  selObjects() {
    const pick = (o) => this.sel.has(o);
    return (this.page.items || []).filter(pick).concat(this.page.strokes.filter(pick));
  }

  /* What a lasso tap at (x, y) selects, top layer first: ink, then text, then pictures. */
  objectAt(x, y) {
    const items = this.page.items || [], strokes = this.page.strokes, m = 6 / this.scale;
    for (let i = strokes.length - 1; i >= 0; i--) if (strokeNear(strokes[i], x, y, m)) return strokes[i];
    for (let i = items.length - 1; i >= 0; i--) if (items[i].k === 'text' && itemHit(items[i], x, y, m)) return items[i];
    for (let i = items.length - 1; i >= 0; i--) if (items[i].k === 'img' && itemHit(items[i], x, y, 0)) return items[i];
    return null;
  }

  computeSelBox() {
    let b = null;
    for (const s of this.sel) {
      const q = boxOf(s);
      b = b ? { x0: Math.min(b.x0, q.x0), y0: Math.min(b.y0, q.y0), x1: Math.max(b.x1, q.x1), y1: Math.max(b.y1, q.y1) } : Object.assign({}, q);
    }
    this.selBox = b;
  }

  /* Selection frame in page coordinates (with any drag in progress applied): corners in the order
     top-left, top-right, bottom-right, bottom-left; `top` is the top-edge midpoint, `rot` the
     rotate handle above it. */
  selFrame() {
    const b = this.selBox, M = this.selM || [1, 0, 0, 1, 0, 0], pad = 6 / this.scale;
    const tf = (x, y) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]];
    const x0 = b.x0 - pad, y0 = b.y0 - pad, x1 = b.x1 + pad, y1 = b.y1 + pad;
    const corners = [tf(x0, y0), tf(x1, y0), tf(x1, y1), tf(x0, y1)];
    const top = tf((x0 + x1) / 2, y0), bot = tf((x0 + x1) / 2, y1);
    const ux = top[0] - bot[0], uy = top[1] - bot[1], ul = Math.hypot(ux, uy) || 1, d = 26 / this.scale;
    return { corners, top, rot: [top[0] + (ux / ul) * d, top[1] + (uy / ul) * d] };
  }

  /* A single selected text box also has a handle on its left and right edge: dragging one makes the
     box narrower or wider, and the text rewraps to fit (the corners still scale the text itself). */
  textSides() {
    if (this.sel.size !== 1 || this.selM) return null;
    const it = [...this.sel][0];
    if (it.k !== 'text') return null;
    const pad = 6 / this.scale, cy = it.y + itemH(it) / 2;
    return { it, wl: itemPt(it, it.x - pad, cy), wr: itemPt(it, it.x + it.w + pad, cy) };
  }

  /* 0-3 for a corner (resize), 'rot' for the rotate handle, 'wl' / 'wr' for a text box's sides, or null. */
  selHandleAt(x, y) {
    if (!this.selBox) return null;
    const f = this.selFrame(), r = 18 / this.scale, sides = this.textSides();
    if (sides) for (const h of ['wl', 'wr']) if (Math.hypot(x - sides[h][0], y - sides[h][1]) < r) return h;
    if (Math.hypot(x - f.rot[0], y - f.rot[1]) < r) return 'rot';
    for (let i = 0; i < 4; i++) if (Math.hypot(x - f.corners[i][0], y - f.corners[i][1]) < r) return i;
    return null;
  }

  inSelBox(x, y) {
    const b = this.selBox, m = 8 / this.scale;
    return !!b && x >= b.x0 - m && x <= b.x1 + m && y >= b.y0 - m && y <= b.y1 + m;
  }

  select(set) {
    this.sel = set; this.selM = null;
    this.computeSelBox();
    this.renderMain(); this.queueLive(); this.placeSelBar();
  }

  dropSelection() {
    this.sel = new Set(); this.selBox = null; this.selM = null;
    this.selBar.style.display = 'none';
  }

  clearSelection() {
    if (!this.sel.size) return;
    this.dropSelection();
    this.renderMain(); this.queueLive();
  }

  transformSel(fn) {
    const next = new Set(), map = (o) => {
      if (!this.sel.has(o)) return o;
      const n = fn(o); next.add(n); return n;
    };
    this.page.strokes = this.page.strokes.map(map);
    if (this.page.items) this.page.items = this.page.items.map(map);
    this.sel = next;
    this.computeSelBox();
  }

  placeSelBar() {
    const bar = this.selBar, b = this.selBox;
    const busy = this.act && (this.act.type === 'move' || this.act.type === 'scale' || this.act.type === 'rotate' || this.act.type === 'width');
    if (!b || !this.sel.size || busy) { bar.style.display = 'none'; return; }
    bar.style.display = 'flex';
    const one = this.sel.size === 1 ? [...this.sel][0] : null;
    this.editBtn.style.display = one && one.k === 'text' ? '' : 'none';
    const cw = this.stage.clientWidth, ch = this.stage.clientHeight, bw = bar.offsetWidth || 150, bh = bar.offsetHeight || 40;
    const x = this.tx + ((b.x0 + b.x1) / 2) * this.scale - bw / 2;
    // Below the selection (the rotate handle sits above it); above if there is no room below.
    let y = this.ty + b.y1 * this.scale + 18;
    if (y + bh > ch - 6) y = this.ty + b.y0 * this.scale - bh - 44;
    bar.style.left = clamp(x, 6, Math.max(6, cw - bw - 6)) + 'px';
    bar.style.top = clamp(y, 6, Math.max(6, ch - bh - 6)) + 'px';
  }

  copySel() {
    this.host.setClipboard(this.selObjects().map((s) => {
      if (s.p) return Object.assign({}, s, { p: s.p.slice() });
      const data = s.k === 'img' && s.src.startsWith(PIC) && this.nb.pics && this.nb.pics[s.src.slice(PIC.length)];
      return data ? Object.assign({}, s, { data }) : Object.assign({}, s);
    }));
    this.refreshState();
  }

  deleteSel() {
    if (!this.sel.size) return;
    this.pushHistory();
    this.page.strokes = this.page.strokes.filter((s) => !this.sel.has(s));
    if (this.page.items) this.page.items = this.page.items.filter((s) => !this.sel.has(s));
    this.dropSelection();
    this.renderMain(); this.queueLive(); this.changed();
  }

  paste() {
    const clip = this.host.getClipboard();
    if (!clip || !clip.length) return;
    // Drop the copy in the middle of what is currently visible.
    let b = null;
    for (const s of clip) { const q = boxOf(s); b = b ? { x0: Math.min(b.x0, q.x0), y0: Math.min(b.y0, q.y0), x1: Math.max(b.x1, q.x1), y1: Math.max(b.y1, q.y1) } : Object.assign({}, q); }
    const big = this.nb.board ? Infinity : 1;           // on a page, keep it on the paper
    const vx = clamp((this.stage.clientWidth / 2 - this.tx) / this.scale, 0, this.nb.w * big);
    const vy = clamp((this.stage.clientHeight / 2 - this.ty) / this.scale, 0, this.nb.h * big);
    this.pasteStrokes(clip, vx - (b.x0 + b.x1) / 2, vy - (b.y0 + b.y1) / 2);
  }

  /* Pastes strokes and items (text, pictures), shifted by dx, dy, and selects them. */
  pasteStrokes(objs, dx, dy) {
    if (!objs.length) return;
    this.closeText();
    const copies = objs.map((s) => {
      if (!s.p) {
        const { data, ...it } = s;               // a copied picture brings its data along
        if (data) (this.nb.pics || (this.nb.pics = {}))[it.src.slice(PIC.length)] = data;
        return Object.assign(it, { x: r2(s.x + dx), y: r2(s.y + dy) });
      }
      const q = s.p.slice();
      for (let i = 0; i < q.length; i += 3) { q[i] = r2(q[i] + dx); q[i + 1] = r2(q[i + 1] + dy); }
      return Object.assign({}, s, { p: q });
    });
    this.pushHistory();
    this.sel = new Set();
    const page = this.page;
    page.strokes = page.strokes.concat(copies.filter((c) => c.p));
    const items = copies.filter((c) => !c.p);
    if (items.length) page.items = (page.items || []).concat(items);
    if (this.prefs.tool !== 'lasso') { this.prefs.tool = 'lasso'; this.host.savePrefs(); this.refreshToolbar(); }
    this.select(new Set(copies));
    this.changed();
  }

  /* ---------------- history ---------------- */

  /* Undo entries are snapshots: { page, strokes, items } for what is on one page, or { pages, focus }
     for the list of pages (adding, deleting, moving, importing). Strokes and items are never changed
     in place, so a snapshot is just a copy of the arrays. */
  pushHistory(page = this.page) {
    this.record({ page, strokes: page.strokes.slice(), items: page.items ? page.items.slice() : null });
  }

  pushPages(focus = this.page) { this.record({ pages: this.nb.pages.slice(), focus }); }

  record(h) {
    this.undoStack.push(h);
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
  }

  undo() { this.stepHistory(this.undoStack, this.redoStack); }
  redo() { this.stepHistory(this.redoStack, this.undoStack); }

  stepHistory(from, to) {
    if (this.act) return;
    this.closeText();
    let h;
    while ((h = from.pop())) {
      if (h.pages) {
        to.push({ pages: this.nb.pages.slice(), focus: this.page });
        this.nb.pages = h.pages.slice();
        const i = this.nb.pages.indexOf(h.focus);
        this.showPage(i >= 0 ? i : Math.min(this.pageIndex, this.nb.pages.length - 1), true);
        this.changed();
        return;
      }
      const i = this.nb.pages.indexOf(h.page);
      if (i < 0) continue;                                 // page was deleted since
      to.push({ page: h.page, strokes: h.page.strokes.slice(), items: h.page.items ? h.page.items.slice() : null });
      h.page.strokes = h.strokes;
      if (h.items) h.page.items = h.items; else delete h.page.items;
      this.baseDirty(h.page);
      this.showPage(i);
      this.changed();
      return;
    }
    this.refreshState();
  }

  showPage(i, force) {
    this.dropSelection();
    if (i !== this.pageIndex) this.goTo(i);
    else if (force) { this.render(); this.clearLive(); }
    else { this.renderMain(); this.paintLive(); }
    if (this.ov) this.buildOverview();
  }

  /* added: a stroke that was just written. It goes straight onto the page's snapshot too (ink is the
     top layer, so drawing it on top is exactly what a full redraw would give); anything else, like
     erasing or moving, redraws the snapshot a moment later. */
  changed(added) {
    this.host.changed();
    const b = added && this.bases.get(this.page);
    const fits = (q) => !b.box || (q.x0 >= b.box.x0 && q.y0 >= b.box.y0 && q.x1 <= b.box.x1 && q.y1 <= b.box.y1);
    if (b && !b.dirty && b.c.width && fits(strokeBox(added))) {
      const ctx = b.c.getContext('2d');
      ctx.setTransform(b.k, 0, 0, b.k, -b.ox * b.k, -b.oy * b.k); ctx.dark = this.dark;
      drawStroke(ctx, added);
    } else this.baseDirty(this.page);
    this.refreshState();
    this.psThumbSoon();
  }

  /* ---------------- pages ---------------- */

  /* dir (+1 / -1) slides the neighbouring page in; without it the page just changes. */
  goTo(i, dir) {
    this.stopGlide();
    if (i < 0 || i >= this.nb.pages.length || this.act) return;
    if (this.turnState) this.finishTurn();
    if (dir && i === this.pageIndex + dir) { this.turn(dir, 0); return; }
    this.closeText();
    this.dropSelection();
    this.pageIndex = i;
    this.ty = this.newPageTy();
    this.applyTransform();
    this.render(); this.clearLive(); this.refreshState();
    this.scheduleBases();
  }

  /* Slides from the current page (already dragged `from` px by a finger) to the next (dir 1) or
     previous (dir -1) page. The page is switched once it has fully arrived. */
  turn(dir, from) {
    const i = this.pageIndex + dir;
    if (i < 0 || i >= this.nb.pages.length || this.act) return;
    this.closeText(); this.dropSelection(); this.clearLive();
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!this.viewEl.animate || reduce) { this.goTo(i); return; }
    this.showSides(true);
    const D = this.nb.w * this.scale + PAGE_GAP, to = -dir * D;
    const dur = clamp((Math.abs(to - from) / D) * 280, 90, 280);
    const an = this.viewEl.animate([{ transform: this.slideCss(from) }, { transform: this.slideCss(to) }],
      { duration: dur, easing: 'cubic-bezier(.25,.8,.3,1)', fill: 'forwards' });
    this.turnState = { i, an };
    an.onfinish = () => this.finishTurn();
  }

  finishTurn() {
    const t = this.turnState;
    if (!t) return;
    this.turnState = null;
    t.an.onfinish = null;
    this.viewEl.style.transform = 'none';
    t.an.cancel();
    this.goTo(t.i);                                   // the new page is exactly where its neighbour was
    this.showSides(false);
  }

  addPage() {
    this.pushPages();
    this.nb.pages.splice(this.pageIndex + 1, 0, { id: uid(), tpl: this.page.tpl, strokes: [] });
    this.turn(1, 0);
    this.changed();
  }

  clearPage() {
    if (!this.page.strokes.length) return;
    this.pushHistory();
    this.page.strokes = [];
    this.dropSelection(); this.renderMain(); this.clearLive(); this.changed();
  }

  deletePage() {
    this.closeText();
    this.pushPages();
    const pages = this.nb.pages, tpl = this.page.tpl;
    pages.splice(this.pageIndex, 1);
    if (!pages.length) pages.push({ id: uid(), tpl, strokes: [] });
    this.dropSelection();
    this.pageIndex = Math.min(this.pageIndex, pages.length - 1);
    this.render(); this.clearLive(); this.changed();
    this.host.notice('Page deleted — Undo brings it back');
  }

  /* ---------------- imported PDF pages ---------------- */

  bgKey(bg) { return bg.src + '#' + bg.n; }

  pdfDoc(src) {
    let d = this.pdfDocs.get(src);
    if (!d) {
      d = Promise.resolve().then(() => this.host.loadPdf(src));
      this.pdfDocs.set(src, d);
      d.catch(() => this.pdfDocs.delete(src));
    }
    return d;
  }

  /* A PDF page is scaled to fit the notebook page and centred. */
  bgFit(vw, vh) {
    const nb = this.nb, s = Math.min(nb.w / vw, nb.h / vh), w = vw * s, h = vh * s;
    return { x: (nb.w - w) / 2, y: (nb.h - h) / 2, w, h, s };
  }

  /* Renders a whole PDF page at `ppu` pixels per page unit, on white. */
  async bgCanvas(bg, ppu) {
    const doc = await this.pdfDoc(bg.src), pg = await doc.getPage(bg.n);
    const vp1 = pg.getViewport({ scale: 1 }), fit = this.bgFit(vp1.width, vp1.height);
    const vp = pg.getViewport({ scale: fit.s * ppu });
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(vp.width)); c.height = Math.max(1, Math.ceil(vp.height));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await pg.render({ canvasContext: ctx, viewport: vp }).promise;
    return { canvas: c, fit };
  }

  /* Cached render. Returns the render, null while loading (onReady runs once it arrives), or
     {error} if the PDF could not be opened. Keeps at most `limit` renders. */
  bgCached(cache, bg, ppu, limit, onReady) {
    const key = this.bgKey(bg), wkey = key + '@' + ppu;
    if (cache.has(key)) {
      const v = cache.get(key);
      if (v && v.canvas) { cache.delete(key); cache.set(key, v); }   // mark recently used
      else if (v === null && onReady) this.bgWaiters.set(wkey, onReady);
      return v;
    }
    cache.set(key, null);
    if (onReady) this.bgWaiters.set(wkey, onReady);
    this.bgCanvas(bg, ppu).then((r) => {
      cache.set(key, r);
      while (cache.size > limit) {
        const [k, v] = cache.entries().next().value;
        if (v && v.canvas) v.canvas.width = 0;                       // free iOS canvas memory now
        cache.delete(k);
      }
    }, (e) => {
      console.error(e);
      cache.set(key, { error: e });
      if (!this.bgWarned) { this.bgWarned = true; this.host.notice('Could not open PDF ' + bg.src + ' (' + e.message + ')'); }
    }).then(() => {
      const w = this.bgWaiters.get(wkey);
      if (w) { this.bgWaiters.delete(wkey); w(); }
    });
    return null;
  }

  drawBg(ctx, bg) {
    const hi = this.bgHi;
    if (hi && hi.key === this.bgHiKey(bg)) {
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(hi.canvas, 0, 0); ctx.restore();
      return;
    }
    const low = this.bgCached(this.bgLow, bg, 1.5, 6, () => { if (this.page.bg === bg) this.renderMain(); });
    if (low && low.canvas) { const f = low.fit; ctx.drawImage(low.canvas, f.x, f.y, f.w, f.h); }
    if (!low || low.canvas) this.renderBgHi(bg);
  }

  bgHiKey(bg) {
    const v = this.rv;
    return this.bgKey(bg) + '|' + [v.tx, v.ty, v.s, v.k, v.mx, v.my, this.main.width, this.main.height].join(',');
  }

  /* Renders exactly the visible part of the PDF page at screen resolution, so it stays as sharp as
     the ink at any zoom. Runs in the background; the low-res copy shows meanwhile. */
  renderBgHi(bg) {
    const key = this.bgHiKey(bg);
    if (this.bgPending === key) return;
    this.bgPending = key;
    const token = ++this.bgToken, v = this.rv, W = this.main.width, H = this.main.height;
    if (this.bgTask) { try { this.bgTask.cancel(); } catch (e) { /* already finished */ } this.bgTask = null; }
    clearTimeout(this.bgTimer);
    this.bgTimer = setTimeout(async () => {
      const c = document.createElement('canvas');
      try {
        const doc = await this.pdfDoc(bg.src), pg = await doc.getPage(bg.n);
        if (token !== this.bgToken) return;
        const vp1 = pg.getViewport({ scale: 1 }), fit = this.bgFit(vp1.width, vp1.height);
        const S = v.k * v.s * fit.s;
        const ox = v.k * (v.mx + v.tx + v.s * fit.x), oy = v.k * (v.my + v.ty + v.s * fit.y);
        const vp = pg.getViewport({ scale: S, offsetX: ox, offsetY: oy });
        c.width = W; c.height = H;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(ox, oy, vp1.width * S, vp1.height * S);
        this.bgTask = pg.render({ canvasContext: ctx, viewport: vp });
        await this.bgTask.promise;
        if (token !== this.bgToken) { c.width = 0; return; }
        if (this.bgHi) this.bgHi.canvas.width = 0;
        this.bgHi = { key, canvas: c };
        this.bgPending = null;
        if (this.page.bg === bg && this.rv === v) this.renderMain();
      } catch (e) {
        c.width = 0;
        if (token === this.bgToken) this.bgPending = null;
      }
    }, 50);
  }

  async importPdf(src) {
    try {
      const doc = await this.pdfDoc(src), n = doc.numPages;
      if (!n) throw new Error('the PDF has no pages');
      const pages = this.nb.pages, cur = this.page;
      const fresh = pages.length === 1 && !cur.strokes.length && !cur.bg;   // brand-new notebook: replace its blank page
      const add = [];
      for (let i = 1; i <= n; i++) add.push({ id: uid(), tpl: 'blank', strokes: [], bg: { src, n: i } });
      const at = fresh ? 0 : this.pageIndex + 1;
      this.pushPages();
      pages.splice(at, fresh ? 1 : 0, ...add);
      this.closeOverview();
      this.goTo(at, 1);
      this.changed();
      this.host.notice(`Imported ${n} page${n === 1 ? '' : 's'} from ${src.split('/').pop()}`);
    } catch (e) {
      console.error(e);
      this.host.notice('PDF import failed: ' + e.message);
    }
  }

  async importPdfFile(file) {
    try {
      let name = file.name || 'Pasted.pdf';
      if (!/\.pdf$/i.test(name)) name += '.pdf';
      const src = await this.host.storeFile(name, await file.arrayBuffer());
      await this.importPdf(src);
    } catch (e) { console.error(e); this.host.notice('PDF import failed: ' + e.message); }
  }

  pickDevicePdf() {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'application/pdf,.pdf';
    inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.addEventListener('change', () => { if (inp.files && inp.files[0]) this.importPdfFile(inp.files[0]); inp.remove(); });
    inp.click();
  }

  async pickVaultPdf() {
    const src = await this.host.pickPdf();
    if (src) this.importPdf(src);
  }

  /* ---------------- pages sidebar ---------------- */

  /* A column of page thumbnails beside the page, two to a row (adapted from HandNote's page sidebar,
     MIT licence, © 2026 Yanzhe Shao). Tap a page to go to it; ⌄ under a page opens what you can do
     with it; hold a page (or drag it with the mouse) to move it. On a wide screen the page moves
     aside to make room; on a narrow one, or in full screen, the sidebar lies over it. */
  toggleOverview() { if (this.ov) this.closeOverview(); else this.openOverview(); }

  openOverview(selecting) {
    if (this.nb.board) return;
    if (this.ov) {
      if (selecting && !this.ov.selecting) { this.ov.selecting = true; this.ov.picked = new Set(this.nb.pages.map((_, i) => i)); this.buildOverview(); }
      return;
    }
    this.closeText(); this.clearSelection(); this.closePops();
    const root = el('div', 'inknote-sidebar', this.root);
    const head = el('div', 'inknote-ps-head', root);
    const title = el('div', 'inknote-ps-title', head);
    const close = this.btn(head, 'x', 'Close pages', () => this.closeOverview());
    close.classList.add('inknote-ps-close');
    const bar = el('div', 'inknote-ps-bar', root);
    const grid = el('div', 'inknote-ps-list', root);
    const marker = el('div', 'inknote-ps-marker', grid);
    const foot = el('div', 'inknote-ps-selbar', root);
    this.ov = {
      el: root, title, bar, grid, marker, foot, io: null, drag: null, marked: false, thumbTimer: 0,
      selecting: !!selecting, picked: new Set(selecting ? this.nb.pages.map((_, i) => i) : []),
    };
    // While a page is being dragged the list must not scroll under the finger.
    grid.addEventListener('touchmove', (e) => { if (this.ov && this.ov.drag && this.ov.drag.on && e.cancelable) e.preventDefault(); }, { passive: false });
    grid.addEventListener('scroll', () => this.closeMenu(), { passive: true });
    this.placeOverview();
    this.buildOverview();
    this.revealCurrent();
  }

  closeOverview() {
    const ov = this.ov;
    if (!ov) return;
    this.closeMenu();
    if (ov.drag) this.psEnd(ov.drag, true);
    clearTimeout(ov.thumbTimer);
    if (ov.io) ov.io.disconnect();
    ov.el.remove();
    this.ov = null;
    this.placeOverview();
  }

  /* Beside the page when there is room for both, otherwise over it. Moving the page aside makes the
     stage narrower, and layout() keeps a page that was zoomed to fit fitted to the new width. */
  placeOverview() {
    const ov = this.ov, over = !!ov && (this.focusMode || this.root.clientWidth < 900);
    this.root.classList.toggle('has-sidebar', !!ov && !over);
    if (!ov) return;
    ov.el.classList.toggle('is-over', over);
    ov.el.style.top = (this.focusMode ? 0 : this.toolbar.offsetHeight) + 'px';
  }

  buildOverview() {
    const ov = this.ov, nb = this.nb, n = nb.pages.length;
    if (ov.drag) this.psEnd(ov.drag, true);
    if (this.menuPop && ov.el.contains(this.menuPop.anchor)) this.closeMenu();   // its buttons are about to go
    const marks = nb.pages.filter((p) => p.mark).length;
    if (ov.marked && !marks) ov.marked = false;
    const k = ov.picked.size, filtered = ov.marked && !ov.selecting;
    ov.title.textContent = ov.selecting ? (k ? `${k} of ${n} selected` : 'Select pages') : `Pages · ${n}`;
    // "All pages ⌄" / "Bookmarks only ⌄": which pages the list shows, and selecting several pages.
    ov.bar.textContent = '';
    ov.bar.hidden = ov.selecting;
    if (!ov.selecting) {
      const pill = el('button', 'inknote-ps-filter', ov.bar);
      pill.textContent = filtered ? `Bookmarks only · ${marks}` : `All pages · ${n}`;
      this.host.setIcon(el('span', 'inknote-ps-chev', pill), 'chevron-down');
      onTap(pill, () => this.menu([
        { title: `All pages · ${n}`, checked: !filtered, click: () => { ov.marked = false; ov.grid.scrollTop = 0; this.buildOverview(); } },
        { title: `Bookmarks only · ${marks}`, checked: filtered, disabled: !marks, click: () => { ov.marked = true; ov.grid.scrollTop = 0; this.buildOverview(); } },
        '-',
        { title: 'Select pages…', icon: 'check-square|square-check', click: () => { ov.selecting = true; ov.picked.clear(); this.buildOverview(); } },
      ], pill));
    }
    // Choosing several pages: export them together or delete them.
    ov.foot.textContent = '';
    ov.foot.hidden = !ov.selecting;
    if (ov.selecting) {
      const act = (text, fn, cls) => { const b = el('button', 'inknote-action' + (cls ? ' ' + cls : ''), ov.foot); b.textContent = text; onTap(b, fn); return b; };
      act(k === n ? 'Select none' : 'Select all', () => { ov.picked = new Set(k === n ? [] : nb.pages.map((_, i) => i)); this.buildOverview(); });
      act('Cancel', () => { ov.selecting = false; ov.picked.clear(); this.buildOverview(); });
      const ex = act('Export PDF', () => this.exportPdf([...ov.picked].sort((a, b) => a - b)), 'is-primary');
      const del = act('Delete', () => this.deletePages([...ov.picked]), 'is-danger');
      ex.disabled = del.disabled = !k;
    }
    if (ov.io) ov.io.disconnect();
    for (const c of [...ov.grid.querySelectorAll('.inknote-ps-cell')]) c.remove();
    // Thumbnails are drawn only once scrolled into view, so long notebooks open at once.
    ov.io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((list) => {
        for (const en of list) if (en.isIntersecting) { ov.io.unobserve(en.target); this.psThumb(en.target); }
      }, { root: ov.grid, rootMargin: '200px' })
      : null;
    nb.pages.forEach((page, i) => {
      if (filtered && !page.mark) return;
      const cell = el('div', 'inknote-ps-cell' + (i === this.pageIndex ? ' is-current' : '') + (ov.picked.has(i) ? ' is-picked' : ''), ov.grid);
      cell.dataset.index = String(i);
      const box = el('div', 'inknote-ps-box', cell);
      box.setAttribute('role', 'button');
      box.setAttribute('aria-label', `Page ${i + 1}`);
      box._page = page;
      box.addEventListener('pointerdown', (e) => this.psDown(e, cell, box, i));
      box.addEventListener('contextmenu', (e) => e.preventDefault());
      const foot = el('div', 'inknote-ps-foot', cell);
      el('span', 'inknote-ps-num', foot).textContent = String(i + 1);
      if (ov.selecting) el('div', 'inknote-check', cell);
      else {
        const more = el('button', 'inknote-ps-more', foot);
        more.setAttribute('aria-label', `Page ${i + 1} options`);
        this.host.setIcon(more, 'chevron-down');
        onTap(more, () => this.pageMenu(i, more));
        // Bookmark flag in the corner of the page: red when the page is bookmarked.
        const flag = el('button', 'inknote-ps-flag' + (page.mark ? ' is-on' : ''), cell);
        flag.setAttribute('aria-label', page.mark ? 'Remove bookmark' : 'Bookmark this page');
        this.host.setIcon(flag, 'bookmark');
        flag.addEventListener('pointerdown', (e) => e.stopPropagation());
        onTap(flag, () => this.toggleMark(page));
      }
      if (ov.io) ov.io.observe(box); else this.psThumb(box);
    });
    if (filtered && !ov.grid.querySelector('.inknote-ps-cell')) el('div', 'inknote-ps-cell inknote-ps-empty', ov.grid).textContent = 'No bookmarked pages';
    if (!ov.selecting && !filtered) {
      const add = el('button', 'inknote-ps-cell inknote-ps-add', ov.grid);
      add.setAttribute('aria-label', 'Add page at the end');
      this.host.setIcon(el('span', 'inknote-ps-box inknote-ps-addbox', add), 'plus');
      el('span', 'inknote-ps-num', add).textContent = 'Add page';
      onTap(add, () => { this.insertPage(nb.pages.length); ov.grid.scrollTop = ov.grid.scrollHeight; });
    }
  }

  /* Draws a page's thumbnail into its box, as large as fits (portrait or landscape). */
  psThumb(box) {
    const nb = this.nb, W = 88, H = 120, f = Math.min(W / nb.w, H / nb.h);
    let c = box.querySelector('canvas');
    if (!c) c = el('canvas', 'inknote-ps-canvas', box);
    c.style.width = Math.round(nb.w * f) + 'px'; c.style.height = Math.round(nb.h * f) + 'px';
    this.drawThumb(c, box._page);
  }

  /* The thumbnail of the page being written on catches up a moment after each change. */
  psThumbSoon() {
    const ov = this.ov;
    if (!ov) return;
    clearTimeout(ov.thumbTimer);
    ov.thumbTimer = setTimeout(() => {
      if (this.ov !== ov) return;
      if (this.act) { this.psThumbSoon(); return; }
      for (const box of ov.grid.querySelectorAll('.inknote-ps-box')) if (box._page === this.page && box.querySelector('canvas')) this.psThumb(box);
    }, 600);
  }

  /* The page changed (turned, added, deleted, moved): frame the new current page. */
  psCurrent() {
    const ov = this.ov;
    if (!ov || ov.drag) return;
    const cells = [...ov.grid.querySelectorAll('.inknote-ps-cell[data-index]')];
    if (cells.some((c) => c.querySelector('.inknote-ps-box')._page !== this.nb.pages[+c.dataset.index]) ||
      (!ov.marked && cells.length !== this.nb.pages.length)) { this.buildOverview(); return; }
    for (const c of cells) c.classList.toggle('is-current', +c.dataset.index === this.pageIndex);
    this.revealCurrent();
  }

  revealCurrent() {
    const g = this.ov && this.ov.grid, c = g && g.querySelector('.inknote-ps-cell.is-current');
    if (!c) return;
    if (c.offsetTop < g.scrollTop || c.offsetTop + c.offsetHeight > g.scrollTop + g.clientHeight) g.scrollTop = Math.max(0, c.offsetTop - g.clientHeight / 2 + c.offsetHeight / 2);
  }

  /* ⌄ under a page. */
  pageMenu(i, anchor) {
    const pages = this.nb.pages, page = pages[i], n = pages.length;
    this.menu([
      { title: page.mark ? 'Remove bookmark' : 'Bookmark this page', icon: 'bookmark', click: () => this.toggleMark(page) },
      '-',
      { title: 'Insert page before', icon: 'arrow-up-to-line', click: () => this.insertPage(i) },
      { title: 'Insert page after', icon: 'arrow-down-to-line', click: () => this.insertPage(i + 1) },
      '-',
      { title: 'Copy page', icon: 'copy', click: () => { pageClip = copyPage(page); this.host.notice('Page copied — paste it from the ⌄ menu of any page'); } },
      { title: 'Paste page after', icon: 'clipboard-paste', disabled: !pageClip, click: () => this.insertPage(i + 1, copyPage(pageClip)) },
      { title: 'Duplicate page', icon: 'copy-plus|copy', click: () => this.insertPage(i + 1, copyPage(page)) },
      { title: 'Move to first', icon: 'chevrons-up', disabled: i === 0, click: () => this.movePage(i, 0) },
      { title: 'Move to last', icon: 'chevrons-down', disabled: i === n - 1, click: () => this.movePage(i, n - 1) },
      '-',
      { title: 'Export page as PDF', icon: 'file-down', click: () => this.exportPdf([i]) },
      { title: 'Export page as PNG', icon: 'image', click: () => this.exportPng(i) },
      '-',
      { title: 'Clear page', icon: 'eraser', danger: true, confirm: 'Tap again to clear', disabled: !page.strokes.length && !(page.items && page.items.length), click: () => this.clearPageAt(i) },
      { title: 'Delete page', icon: 'trash-2', danger: true, confirm: 'Tap again to delete', click: () => this.deletePages([i]) },
    ], anchor);
  }

  /* Puts a page (a new blank one with the same paper as its neighbour, unless given) at position
     `at`, and goes to it. */
  insertPage(at, page) {
    const pages = this.nb.pages, ref = pages[Math.max(0, Math.min(at, pages.length) - 1)] || this.page;
    this.pushPages();
    pages.splice(at, 0, page || { id: uid(), tpl: ref.bg ? 'blank' : ref.tpl, strokes: [] });
    if (at <= this.pageIndex) this.pageIndex++;            // the page on screen moved down one
    this.changed();
    this.goTo(at);
    if (this.ov) this.buildOverview();
  }

  movePage(from, to) {
    const pages = this.nb.pages, cur = this.page;
    if (from === to || to < 0 || to >= pages.length) return;
    this.pushPages();
    pages.splice(to, 0, pages.splice(from, 1)[0]);
    this.pageIndex = pages.indexOf(cur);
    this.changed(); this.refreshState();
    if (this.ov) this.buildOverview();
  }

  clearPageAt(i) {
    const page = this.nb.pages[i];
    this.pushHistory(page);
    page.strokes = []; delete page.items;
    this.baseDirty(page);
    if (page === this.page) { this.dropSelection(); this.renderMain(); this.clearLive(); }
    this.changed();
    if (this.ov) this.buildOverview();
  }

  /* Press on a thumbnail. A short tap goes to the page (or picks it, while selecting); holding it
     (or dragging it with the mouse) picks it up to move. The rest of the press is followed on the
     window, with touch events as a second way to hear the finger lift: on iPad a thumbnail can
     lose its pointer events, which used to leave a page stuck to the finger. */
  psDown(e, cell, box, i) {
    const ov = this.ov;
    if (!ov || ov.drag || e.button > 0) return;
    this.closeMenu();
    const mouse = e.pointerType === 'mouse', canMove = !ov.selecting && !ov.marked && this.nb.pages.length > 1;
    const d = { id: e.pointerId, from: i, to: i, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, cell, box, on: false, timer: 0, off: [], ghost: null, scroll: 0 };
    ov.drag = d;
    cell.classList.add('is-pressed');
    if (!mouse && canMove) d.timer = setTimeout(() => this.psLift(d), 320);
    const on = (target, type, fn) => { target.addEventListener(type, fn, true); d.off.push(() => target.removeEventListener(type, fn, true)); };
    on(window, 'pointermove', (ev) => {
      if (ev.pointerId !== d.id) return;
      d.x = ev.clientX; d.y = ev.clientY;
      if (d.on) { if (ev.cancelable) ev.preventDefault(); this.psDragTo(d); return; }
      if (Math.hypot(d.x - d.x0, d.y - d.y0) > 8) {
        if (mouse && canMove) this.psLift(d);
        else this.psEnd(d, true);                          // a finger moving before the hold: a scroll
      }
    });
    on(window, 'pointerup', (ev) => { if (ev.pointerId === d.id) this.psEnd(d, false); });
    on(window, 'pointercancel', (ev) => { if (ev.pointerId === d.id) this.psEnd(d, true); });
    on(window, 'touchend', (ev) => { if (!mouse && !ev.touches.length) this.psEnd(d, false); });
    on(window, 'touchcancel', (ev) => { if (!mouse && !ev.touches.length) this.psEnd(d, true); });
    on(document, 'visibilitychange', () => { if (document.hidden) this.psEnd(d, true); });
  }

  /* The page comes up under the finger, ready to move. */
  psLift(d) {
    const ov = this.ov;
    if (!ov || ov.drag !== d || d.on) return;
    d.on = true;
    d.cell.classList.remove('is-pressed');
    d.cell.classList.add('is-dragging');
    ov.el.classList.add('is-moving');
    const g = d.ghost = d.cell.cloneNode(true);
    g.className = 'inknote-ps-cell inknote-ps-ghost';
    const src = d.box.querySelector('canvas'), dst = g.querySelector('canvas');
    if (src && dst) { dst.width = src.width; dst.height = src.height; if (src.width) dst.getContext('2d').drawImage(src, 0, 0); }
    this.root.appendChild(g);
    if (navigator.vibrate) try { navigator.vibrate(8); } catch (err) { /* not supported */ }
    this.psDragTo(d);
  }

  /* Follows the finger: the ghost page moves with it, a line shows where the page will land, and the
     list scrolls when the finger nears its top or bottom. */
  psDragTo(d) {
    const ov = this.ov, rr = this.root.getBoundingClientRect(), g = ov.grid, gr = g.getBoundingClientRect();
    d.ghost.style.left = d.x - rr.left - 48 + 'px';
    d.ghost.style.top = d.y - rr.top - 64 + 'px';
    let best = null, bd = Infinity, after = false;
    for (const c of g.querySelectorAll('.inknote-ps-cell[data-index]')) {
      const r = c.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const dist = Math.hypot(d.x - cx, (d.y - cy) * 1.4);
      if (dist < bd) { bd = dist; best = c; after = d.x > cx; }
    }
    if (!best) return;
    let to = +best.dataset.index + (after ? 1 : 0);
    if (to > d.from) to--;                                 // counted without the page being moved
    d.to = clamp(to, 0, this.nb.pages.length - 1);
    const r = best.getBoundingClientRect(), m = ov.marker;
    m.style.display = d.to === d.from ? 'none' : 'block';
    m.style.left = (after ? r.right + 4 : r.left - 4) - gr.left - 1.5 + 'px';
    m.style.top = r.top - gr.top + g.scrollTop + 4 + 'px';
    cancelAnimationFrame(d.scroll);
    const dir = d.y < gr.top + 48 ? -1 : d.y > gr.bottom - 48 ? 1 : 0;
    if (dir) {
      const step = () => { if (ov.drag !== d) return; g.scrollTop += dir * 10; this.psDragTo(d); };
      d.scroll = requestAnimationFrame(step);
    }
  }

  /* The press is over: drop the page where the line was, or (a short tap) open the page. */
  psEnd(d, cancel) {
    const ov = this.ov;
    if (!ov || ov.drag !== d) return;
    ov.drag = null;
    clearTimeout(d.timer); cancelAnimationFrame(d.scroll);
    for (const f of d.off) f();
    d.cell.classList.remove('is-pressed', 'is-dragging');
    ov.el.classList.remove('is-moving');
    ov.marker.style.display = 'none';
    if (d.ghost) d.ghost.remove();
    if (cancel) return;
    if (d.on) { if (d.to !== d.from) this.movePage(d.from, d.to); return; }
    if (ov.selecting) {
      if (ov.picked.has(d.from)) ov.picked.delete(d.from); else ov.picked.add(d.from);
      this.buildOverview();
    } else if (d.from !== this.pageIndex) this.goTo(d.from);
  }

  drawThumb(c, page) {
    const nb = this.nb, k = (Math.min(2, window.devicePixelRatio || 1) * 150) / nb.w;
    c.width = Math.round(nb.w * k); c.height = Math.round(nb.h * k);
    const ctx = c.getContext('2d');
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.dark = this.dark;
    drawTemplate(ctx, nb, page);
    if (page.bg) {
      const r = this.bgCached(this.bgThumb, page.bg, k, 400, () => { if (c.isConnected) this.drawThumb(c, page); });
      if (r && r.canvas) ctx.drawImage(r.canvas, r.fit.x, r.fit.y, r.fit.w, r.fit.h);
    }
    this.drawContent(ctx, page, null, null, () => { if (c.isConnected) this.drawThumb(c, page); });
  }

  deletePages(list) {
    if (!list.length) return;
    const pages = this.nb.pages, n = list.length;
    const drop = new Set(list.map((i) => pages[i])), tpl = this.page.tpl, cur = this.page;
    this.pushPages();
    this.nb.pages = pages.filter((p) => !drop.has(p));
    if (!this.nb.pages.length) this.nb.pages.push({ id: uid(), tpl, strokes: [] });
    const keep = this.nb.pages.indexOf(cur);
    this.pageIndex = keep >= 0 ? keep : Math.min(this.pageIndex, this.nb.pages.length - 1);
    this.dropSelection(); this.render(); this.clearLive(); this.changed();
    if (this.ov) { this.ov.picked.clear(); this.ov.selecting = false; this.buildOverview(); }
    this.host.notice(`Deleted ${n} page${n === 1 ? '' : 's'} — Undo brings ${n === 1 ? 'it' : 'them'} back`);
  }

  /* ---------------- text boxes ---------------- */

  inTextEditor(t) { return !!this.textEd && this.textEd.ta === t; }

  /* Text tool tap: edit the text box under the pencil, or start a new one there. */
  textHit(x, y) {
    const items = this.page.items || [];
    for (let i = items.length - 1; i >= 0; i--) if (items[i].k === 'text' && itemHit(items[i], x, y, 4 / this.scale)) return items[i];
    return null;
  }

  textAt(x, y) {
    const hit = this.textHit(x, y);
    if (hit) { this.openText(hit); return; }
    const p = this.prefs, size = p.textSize, nb = this.nb;
    // On a page the box stops at the paper's right edge; on a whiteboard, at the screen's.
    const right = nb.board ? (this.stage.clientWidth - this.tx) / this.scale : nb.w, x0 = nb.board ? x : clamp(x, 4, nb.w - 64);
    this.openText({ k: 'text', x: r2(x0 - TEXT_PAD), y: r2(y - size * 0.8 - TEXT_PAD), w: r2(clamp(right - x0 - 16, 60, 320)), size, c: p.penColor, text: '', rot: 0 });
  }

  openText(orig) {
    this.closeText();
    this.clearSelection();
    const ta = el('textarea', 'inknote-textedit', this.stage);
    ta.value = orig.text;
    ta.setAttribute('aria-label', 'Text box');
    this.textEd = { ta, orig, item: orig, page: this.page };
    ta.addEventListener('input', () => this.placeText());
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); this.closeText(); }
    });
    // Hiding the keyboard (or tapping outside the notebook) finishes the text box.
    ta.addEventListener('blur', () => setTimeout(() => {
      if (this.textEd && this.textEd.ta === ta && document.activeElement !== ta) this.closeText();
    }, 150));
    this.placeText();
    this.renderMain();
    ta.focus({ preventScroll: true });
    try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) { /* not focusable yet */ }
  }

  placeText() {
    const t = this.textEd;
    if (!t) return;
    const it = t.item, s = this.scale, ta = t.ta;
    ta.style.left = this.tx + it.x * s + 'px';
    ta.style.top = this.ty + it.y * s + 'px';
    ta.style.width = it.w * s + 'px';
    ta.style.fontSize = it.size * s + 'px';
    ta.style.padding = TEXT_PAD * s + 'px';
    ta.style.color = this.dark ? darkInk(it.c) : it.c;
    ta.style.transform = it.rot ? `rotate(${it.rot}rad)` : '';
    ta.style.height = '0px';
    ta.style.height = Math.max(ta.scrollHeight, (2 * TEXT_PAD + it.size * TEXT_LH) * s) + 'px';
  }

  /* Colour / size changes while typing apply to the text box. */
  restyleText(props) {
    const t = this.textEd;
    if (!t) return;
    t.item = Object.assign({}, t.item, props);
    this.placeText();
    t.ta.focus({ preventScroll: true });
  }

  /* Puts the typed text on the page (an emptied box is removed). silent: just close. */
  closeText(silent) {
    const t = this.textEd;
    if (!t) return;
    this.textEd = null;
    const text = t.ta.value.replace(/\s+$/, '');
    t.ta.remove();
    if (silent) return;
    const page = t.page, items = page.items || [], i = items.indexOf(t.orig);
    const next = text ? Object.assign({}, t.item, { text }) : null;
    if (next && i < 0) next.w = Math.min(next.w, r2(textWidth(next) + 2 * TEXT_PAD + 2));   // a new box hugs its words
    const same = i >= 0 && next && next.text === t.orig.text && next.c === t.orig.c && next.size === t.orig.size;
    if (!same && (i >= 0 || next)) {
      this.pushHistory(page);
      const out = items.slice();
      if (i < 0) out.push(next); else if (next) out[i] = next; else out.splice(i, 1);
      page.items = out;
      this.changed();
    }
    if (page === this.page) this.renderMain();
  }

  /* ---------------- pictures ---------------- */

  /* Decoded picture for a vault path (null while it loads; onReady runs once it has). */
  image(src, onReady) {
    let e = this.imgs.get(src);
    if (!e) {
      e = { img: null, failed: false, url: null, waiters: new Set() };
      this.imgs.set(src, e);
      const inside = src.startsWith(PIC);
      Promise.resolve().then(() => (inside ? null : this.host.readFile(src))).then((buf) => new Promise((res, rej) => {
        if (inside) {
          const data = this.nb.pics && this.nb.pics[src.slice(PIC.length)];
          if (!data) throw new Error('picture not found in this notebook');
          e.url = data;
        } else e.url = URL.createObjectURL(new Blob([buf], { type: MIME[src.split('.').pop().toLowerCase()] || '' }));
        const im = new Image();
        im.onload = () => res(im);
        im.onerror = () => rej(new Error('cannot read ' + src));
        im.src = e.url;
      })).then((im) => { e.img = im; }, (err) => {
        console.error(err);
        e.failed = true;
        if (!this.imgWarned) { this.imgWarned = true; this.host.notice('Picture missing' + (inside ? '' : ': ' + src)); }
      }).then(() => {
        const w = [...e.waiters];
        e.waiters.clear();
        for (const f of w) f();
      });
    }
    if (!e.img && !e.failed && onReady) e.waiters.add(onReady);
    return e.img;
  }

  loadImage(src) {
    return new Promise((res) => {
      const im = this.image(src, () => res(this.imgs.get(src).img));
      if (im || this.imgs.get(src).failed) res(im);
    });
  }

  pickDeviceImage() {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*';
    inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.addEventListener('change', () => { if (inp.files && inp.files[0]) this.insertImageFile(inp.files[0]); inp.remove(); });
    inp.click();
  }

  /* A picture from the vault is copied into the notebook too, so the notebook never depends on it. */
  async pickVaultImage() {
    const src = await this.host.pickImage();
    if (!src) return;
    try {
      const name = src.split('/').pop(), type = MIME[name.split('.').pop().toLowerCase()] || '';
      await this.insertImageFile(new File([await this.host.readFile(src)], name, { type }));
    } catch (e) { console.error(e); this.host.notice('Could not insert the picture: ' + e.message); }
  }

  /* Photos are shrunk to at most MAX_PIC pixels across, then stored inside the notebook: no file is
     added to the vault. */
  async insertImageFile(file) {
    try {
      const pic = await shrinkImage(file);
      const data = await dataUrl(new Blob([pic.buffer], { type: pic.type }));
      const id = picId(data);
      (this.nb.pics || (this.nb.pics = {}))[id] = data;
      await this.insertImage(PIC + id, pic.w, pic.h);
    } catch (e) { console.error(e); this.host.notice('Could not insert the picture: ' + e.message); }
  }

  async insertImage(src, w, h) {
    if (!w) {
      const im = await this.loadImage(src);
      if (!im) return;
      w = im.naturalWidth; h = im.naturalHeight;
    }
    // At most 0.75 (96 dpi pixels to points), and on a page, a good part of the page; on a whiteboard,
    // a good part of the screen.
    const nb = this.nb, aw = nb.board ? this.stage.clientWidth / this.scale : nb.w, ah = nb.board ? this.stage.clientHeight / this.scale : nb.h;
    const k = Math.min(0.75, (aw * 0.6) / w, (ah * 0.45) / h);
    const iw = r2(w * k), ih = r2(h * k);
    let cx = (this.stage.clientWidth / 2 - this.tx) / this.scale, cy = (this.stage.clientHeight / 2 - this.ty) / this.scale;
    if (!nb.board) { cx = clamp(cx, iw / 2, nb.w - iw / 2); cy = clamp(cy, ih / 2, nb.h - ih / 2); }
    const it = { k: 'img', x: r2(cx - iw / 2), y: r2(cy - ih / 2), w: iw, h: ih, src, rot: 0 };
    this.closeText();
    this.pushHistory();
    this.page.items = (this.page.items || []).concat([it]);
    // Selected straight away, so it can be moved, resized or turned.
    if (this.prefs.tool !== 'lasso') { this.prefs.tool = 'lasso'; this.host.savePrefs(); this.refreshToolbar(); }
    this.select(new Set([it]));
    this.changed();
  }

  /* ---------------- export ---------------- */

  /* A whiteboard as one ordinary page, just big enough for everything on it, for exporting. Its edges
     are on the grid, so the squares line up as they do on screen. */
  boardSheet() {
    const nb = this.nb, src = this.page, s = nb.spacing, m = 24;
    const b = contentBox(src) || { x0: 0, y0: 0, x1: nb.w, y1: nb.h };
    const x0 = Math.floor((b.x0 - m) / s) * s, y0 = Math.floor((b.y0 - m) / (3 * s)) * 3 * s;
    const w = Math.ceil((b.x1 + m - x0) / s) * s, h = Math.ceil((b.y1 + m - y0) / (3 * s)) * 3 * s;
    const page = {
      id: src.id, tpl: src.tpl,
      strokes: src.strokes.map((st) => {
        const q = st.p.slice();
        for (let i = 0; i < q.length; i += 3) { q[i] = r2(q[i] - x0); q[i + 1] = r2(q[i + 1] - y0); }
        return Object.assign({}, st, { p: q });
      }),
    };
    if (src.items) page.items = src.items.map((it) => Object.assign({}, it, { x: r2(it.x - x0), y: r2(it.y - y0) }));
    return Object.assign({}, nb, { board: false, w, h, pages: [page] });
  }

  async exportPdf(list) {
    const nb = this.nb.board ? this.boardSheet() : this.nb;
    list = !this.nb.board && list && list.length ? list : nb.pages.map((_, i) => i);
    try {
      const images = new Map();
      if (list.some((i) => nb.pages[i].bg)) this.host.notice('Exporting…');
      for (const i of list) {
        const bg = nb.pages[i].bg;
        if (!bg) continue;
        const r = await this.bgCanvas(bg, 200 / 72);                   // imported pages at 200 dpi
        const blob = await new Promise((res) => r.canvas.toBlob(res, 'image/jpeg', 0.88));
        images.set(i, { bytes: new Uint8Array(await blob.arrayBuffer()), w: r.canvas.width, h: r.canvas.height, fit: r.fit });
        r.canvas.width = 0;
      }
      const pics = new Map();
      for (const i of list) {
        for (const it of nb.pages[i].items || []) {
          if (it.k !== 'img' || pics.has(it.src)) continue;
          const im = await this.loadImage(it.src);
          if (im) pics.set(it.src, await jpegOf(im));
        }
      }
      const bytes = await buildPdf(nb, list, images, pics);
      const all = list.length === nb.pages.length;
      await this.host.saveFile(all ? '.pdf' : ` - pages ${pageRanges(list)}.pdf`, bytes.buffer, 'application/pdf');
    } catch (e) { console.error(e); this.host.notice('PDF export failed: ' + e.message); }
  }

  async exportPng(i = this.pageIndex) {
    try {
      const nb = this.nb.board ? this.boardSheet() : this.nb, page = nb.pages[this.nb.board ? 0 : i];
      const k = Math.min(3, Math.sqrt(16e6 / (nb.w * nb.h))), c = document.createElement('canvas');   // iPad's largest canvas
      c.width = Math.round(nb.w * k); c.height = Math.round(nb.h * k);
      const ctx = c.getContext('2d');
      ctx.scale(k, k);
      drawTemplate(ctx, nb, page);
      if (page.bg) {
        const r = await this.bgCanvas(page.bg, k);
        ctx.drawImage(r.canvas, r.fit.x, r.fit.y, r.fit.w, r.fit.h);
        r.canvas.width = 0;
      }
      for (const it of page.items || []) if (it.k === 'img') await this.loadImage(it.src);
      this.drawContent(ctx, page);
      const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
      await this.host.saveFile(this.nb.board ? '.png' : ` - page ${i + 1}.png`, await blob.arrayBuffer(), 'image/png');
    } catch (e) { console.error(e); this.host.notice('PNG export failed: ' + e.message); }
  }
}

function decodeImage(url) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error('this file is not a picture that can be opened here'));
    im.src = url;
  });
}

function canvasJpeg(c, q) {
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('could not compress the picture'))), 'image/jpeg', q));
}

/* Small PNG / JPEG / GIF files are kept as they are; anything big (camera photos) is scaled down to
   MAX_PIC pixels and saved as JPEG — usually 200–500 KB instead of several MB. */
async function shrinkImage(file) {
  const base = (file.name || 'Picture').replace(/\.[^.]*$/, '') || 'Picture';
  const url = URL.createObjectURL(file);
  try {
    const im = await decodeImage(url), W = im.naturalWidth, H = im.naturalHeight;
    if (!W || !H) throw new Error('the picture is empty');
    const k = Math.min(1, MAX_PIC / Math.max(W, H)), type = file.type || '';
    const small = { 'image/png': 1.5e6, 'image/jpeg': 1e6, 'image/gif': 1e6 }[type];
    if (k === 1 && small && file.size < small) {
      return { name: base + '.' + ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif' })[type], type, buffer: await file.arrayBuffer(), w: W, h: H };
    }
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(W * k)); c.height = Math.max(1, Math.round(H * k));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(im, 0, 0, c.width, c.height);
    const blob = await canvasJpeg(c, 0.85), out = { name: base + '.jpg', type: 'image/jpeg', buffer: await blob.arrayBuffer(), w: c.width, h: c.height };
    c.width = 0;
    return out;
  } finally { URL.revokeObjectURL(url); }
}

function dataUrl(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(new Error('could not read the picture'));
    r.readAsDataURL(blob);
  });
}

/* A decoded picture as JPEG bytes for the PDF (transparent parts become white). */
async function jpegOf(im) {
  const W = im.naturalWidth, H = im.naturalHeight, k = Math.min(1, MAX_PIC / Math.max(W, H, 1));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(W * k)); c.height = Math.max(1, Math.round(H * k));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(im, 0, 0, c.width, c.height);
  const out = { bytes: new Uint8Array(await (await canvasJpeg(c, 0.9)).arrayBuffer()), w: c.width, h: c.height };
  c.width = 0;
  return out;
}

/* [0,1,2,4,6,7] -> "1-3, 5, 7-8" */
function pageRanges(list) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
    out.push(j > i ? `${list[i] + 1}-${list[j] + 1}` : `${list[i] + 1}`);
    i = j;
  }
  return out.join(', ');
}

/* ------------------------------------------------------------------ */
/* Obsidian plugin shell                                               */
/* ------------------------------------------------------------------ */

const VIEW_TYPE = 'inknote-view';
const EXT = 'inknote';

class ConfirmModal extends obsidian.Modal {
  constructor(app, text, done) { super(app); this.text = text; this.done = done; this.answer = false; }
  onOpen() {
    this.contentEl.createEl('p', { text: this.text });
    new obsidian.Setting(this.contentEl)
      .addButton((b) => b.setButtonText('Cancel').onClick(() => this.close()))
      .addButton((b) => b.setButtonText('Delete').setWarning().onClick(() => { this.answer = true; this.close(); }));
  }
  onClose() { this.done(this.answer); }
}

class NewNotebookModal extends obsidian.Modal {
  constructor(app, plugin, folder, board) { super(app); this.plugin = plugin; this.folder = folder; this.board = !!board; }
  onOpen() {
    const s = this.plugin.settings;
    let board = this.board, name = board ? 'Untitled whiteboard' : 'Untitled notebook', template = s.template, landscape = s.landscape;
    let named = false, nameInput = null, orient = null;
    const submit = () => { this.close(); this.plugin.createNotebook(this.folder, name, { template, landscape, board }); };
    this.titleEl.setText(board ? 'New whiteboard' : 'New notebook');
    new obsidian.Setting(this.contentEl).setName('Kind')
      .setDesc('A notebook has pages; a whiteboard is one page with no edges.')
      .addDropdown((d) => d.addOptions({ nb: 'Notebook', board: 'Whiteboard' }).setValue(board ? 'board' : 'nb').onChange((v) => {
        board = v === 'board';
        this.titleEl.setText(board ? 'New whiteboard' : 'New notebook');
        if (!named && nameInput) { name = board ? 'Untitled whiteboard' : 'Untitled notebook'; nameInput.setValue(name); }
        if (orient) orient.settingEl.style.display = board ? 'none' : '';
      }));
    new obsidian.Setting(this.contentEl).setName('Name').setDesc('Created in: ' + (this.folder.path === '/' ? 'vault root' : this.folder.path))
      .addText((t) => {
        nameInput = t;
        t.setValue(name).onChange((v) => { name = v; named = true; });
        t.inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
        setTimeout(() => { t.inputEl.focus(); t.inputEl.select(); }, 0);
      });
    new obsidian.Setting(this.contentEl).setName('Page style')
      .addDropdown((d) => d.addOptions(TEMPLATES).setValue(template).onChange((v) => { template = v; }));
    orient = new obsidian.Setting(this.contentEl).setName('Orientation')
      .addDropdown((d) => d.addOptions({ p: 'Portrait', l: 'Landscape' }).setValue(landscape ? 'l' : 'p').onChange((v) => { landscape = v === 'l'; }));
    if (board) orient.settingEl.style.display = 'none';
    new obsidian.Setting(this.contentEl).addButton((b) => b.setButtonText('Create').setCta().onClick(submit));
  }
  onClose() { this.contentEl.empty(); }
}

class FilePickModal extends obsidian.FuzzySuggestModal {
  constructor(app, exts, placeholder, done) { super(app); this.exts = exts; this.done = done; this.setPlaceholder(placeholder); }
  getItems() { return this.app.vault.getFiles().filter((f) => this.exts.includes(f.extension.toLowerCase())); }
  getItemText(f) { return f.path; }
  onChooseItem(f) { this.done(f.path); }
  // Obsidian closes the modal before reporting the choice, so report "nothing chosen" a moment later.
  onClose() { setTimeout(() => this.done(null), 0); }
}

class InknoteView extends obsidian.TextFileView {
  constructor(leaf, plugin) {
    super(leaf); this.plugin = plugin; this.broken = null; this.editor = null;
    this.shown = null;   // the file whose notebook is on screen; null while one is still loading
  }
  getViewType() { return VIEW_TYPE; }
  getIcon() { return 'pencil'; }
  getDisplayText() { return this.file ? this.file.basename : 'Notebook'; }

  async onOpen() {
    this.contentEl.empty();
    this.contentEl.addClass('inknote-content');
    this.errorEl = this.contentEl.createDiv({ cls: 'inknote-error' });
    this.errorEl.hide();
    this.editor = new Editor(this.contentEl, this.makeHost());
  }

  // Keep the editor object around: Obsidian may still ask for the data to save while closing.
  async onClose() { if (this.editor) this.editor.destroy(); }

  getViewData() {
    // If the file could not be parsed, hand its original text back untouched.
    return this.broken !== null ? this.broken : serializeNotebook(this.editor.nb);
  }

  setViewData(data, clear) {
    try {
      const nb = parseNotebook(data, this.plugin.settings);
      this.broken = null;
      this.errorEl.hide(); this.editor.root.style.display = '';
      const opening = this.shown !== this.file;   // a different notebook than the one on screen
      this.editor.load(nb, opening ? this.plugin.getPos(this.file) || { page: 0 } : null);
      this.shown = this.file;
    } catch (e) {
      this.broken = data;
      this.editor.root.style.display = 'none';
      this.errorEl.setText('This notebook file could not be read (' + e.message + '). It has been left untouched.');
      this.errorEl.show();
    }
  }

  clear() {}

  // Closing this notebook (or switching to another file in this tab): forget which one is shown,
  // so the next one's loading screen can't save over anything.
  async onUnloadFile(file) {
    this.shown = null;
    return super.onUnloadFile(file);
  }

  makeHost() {
    const plugin = this.plugin, view = this, app = plugin.app;
    const pick = (exts, placeholder) => new Promise((res) => {
      let settled = false;
      new FilePickModal(app, exts, placeholder, (p) => { if (!settled) { settled = true; res(p); } }).open();
    });
    return {
      prefs: plugin.settings,
      savePrefs: () => plugin.saveSettingsSoon(),
      changed: () => view.requestSave(),
      setIcon: (target, names) => {
        for (const n of names.split('|')) { obsidian.setIcon(target, n); if (target.firstChild) return; }
      },
      menu: (items, evt) => {
        const m = new obsidian.Menu();
        for (const it of items) {
          if (it === '-') { m.addSeparator(); continue; }
          m.addItem((i) => {
            i.setTitle(it.title).onClick(it.click);
            if (it.icon) i.setIcon(it.icon);
            if (it.checked) i.setChecked(true);
          });
        }
        m.showAtMouseEvent(evt);
      },
      notice: (t) => new obsidian.Notice(t),
      confirm: (t) => new Promise((res) => new ConfirmModal(app, t, res).open()),
      // PDF pages behind the ink are rendered with the pdf.js copy that ships inside Obsidian.
      readFile: async (src) => {
        const f = app.vault.getAbstractFileByPath(src);
        if (!(f instanceof obsidian.TFile)) throw new Error('file not found: ' + src);
        return app.vault.readBinary(f);
      },
      loadPdf: async (src) => {
        const f = app.vault.getAbstractFileByPath(src);
        if (!(f instanceof obsidian.TFile)) throw new Error('file not found: ' + src);
        const lib = await obsidian.loadPdfJs();
        const data = new Uint8Array(await app.vault.readBinary(f));
        return lib.getDocument({ data }).promise;
      },
      pickPdf: () => pick(['pdf'], 'Choose a PDF to add to this notebook'),
      pickImage: () => pick(PIC_EXTS, 'Choose a picture to put on this page'),
      // PDFs and pictures from the device or the clipboard are saved into the vault (attachment folder) first.
      storeFile: async (name, buffer) => {
        name = (name || '').replace(/[\\/:*?"<>|#^[\]]/g, '').trim() || 'Imported';
        const dot = name.lastIndexOf('.'), base = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
        const from = view.file ? view.file.path : '';
        let path;
        if (app.fileManager.getAvailablePathForAttachment) {
          path = await app.fileManager.getAvailablePathForAttachment(name, from);
        } else {
          const dir = view.file && view.file.parent && view.file.parent.path !== '/' ? view.file.parent.path + '/' : '';
          path = obsidian.normalizePath(dir + name);
          for (let i = 1; app.vault.getAbstractFileByPath(path); i++) path = obsidian.normalizePath(`${dir}${base} ${i}${ext}`);
        }
        const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
        if (folder && !app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
        await app.vault.createBinary(path, buffer);
        return path;
      },
      uiColorChanged: () => {
        for (const l of app.workspace.getLeavesOfType(VIEW_TYPE)) if (l.view && l.view.editor) l.view.editor.applyUiColor();
      },
      setPos: (pos) => { if (view.file && view.shown === view.file) plugin.setPos(view.file, pos); },
      getClipboard: () => plugin.clipboard,
      setClipboard: (s) => { plugin.clipboard = s; },
      saveFile: async (suffix, buffer, mime) => {
        const f = view.file;
        const dir = f.parent && f.parent.path !== '/' ? f.parent.path + '/' : '';
        const path = obsidian.normalizePath(dir + f.basename + suffix);
        const existing = app.vault.getAbstractFileByPath(path);
        if (existing instanceof obsidian.TFile) await app.vault.modifyBinary(existing, buffer);
        else await app.vault.createBinary(path, buffer);
        new obsidian.Notice('Saved ' + path);
        // On iPad/iPhone also offer the share sheet (AirDrop, Files, Mail…).
        if (obsidian.Platform.isMobile && navigator.canShare) {
          try {
            const file = new File([buffer], path.split('/').pop(), { type: mime });
            if (navigator.canShare({ files: [file] })) await navigator.share({ files: [file] });
          } catch (e) { /* share cancelled or unavailable — the file is in the vault either way */ }
        }
      },
    };
  }
}

class InknoteSettingTab extends obsidian.PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const c = this.containerEl, s = this.plugin.settings, save = () => this.plugin.saveSettingsSoon();
    c.empty();
    const toggle = (key, name, desc) => new obsidian.Setting(c).setName(name).setDesc(desc)
      .addToggle((t) => t.setValue(!!s[key]).onChange((v) => { s[key] = v; save(); }));

    new obsidian.Setting(c).setName('New notebooks').setHeading();
    new obsidian.Setting(c).setName('Default page style')
      .addDropdown((d) => d.addOptions(TEMPLATES).setValue(s.template).onChange((v) => { s.template = v; save(); }));
    new obsidian.Setting(c).setName('Default grid size')
      .addDropdown((d) => {
        SPACINGS.forEach(([v, title], i) => d.addOption(String(i), title));
        d.setValue(String(Math.max(0, SPACINGS.findIndex(([v]) => Math.abs(v - s.spacing) < 0.1))))
          .onChange((v) => { s.spacing = SPACINGS[+v][0]; save(); });
      });
    new obsidian.Setting(c).setName('Default paper')
      .addDropdown((d) => d.addOptions({ white: 'White', cream: 'Cream' }).setValue(s.paper).onChange((v) => { s.paper = v; save(); }));

    new obsidian.Setting(c).setName('Toolbar').setHeading();
    const ui = new obsidian.Setting(c).setName('Toolbar colour').setDesc('The colour of the tool in hand and the size slider. Reset uses Obsidian\'s accent colour.');
    const applyUi = () => { for (const l of this.app.workspace.getLeavesOfType(VIEW_TYPE)) if (l.view && l.view.editor) l.view.editor.applyUiColor(); };
    if (ui.addColorPicker) ui.addColorPicker((cp) => cp.setValue(s.uiColor || '#6d5ae6').onChange((v) => { s.uiColor = v; save(); applyUi(); }));
    ui.addExtraButton((b) => b.setIcon('rotate-ccw').setTooltip('Use Obsidian\'s accent colour').onClick(() => { s.uiColor = ''; save(); applyUi(); this.display(); }));

    new obsidian.Setting(c).setName('Pencil').setHeading();
    new obsidian.Setting(c).setName('Stroke stabilisation').setDesc('Higher is smoother but the ink trails the pencil a little more.')
      .addSlider((sl) => sl.setLimits(0, 0.8, 0.05).setValue(s.stabilize).setDynamicTooltip().onChange((v) => { s.stabilize = v; save(); }));
    toggle('pressure', 'Pressure sensitivity', 'Press harder for thicker lines.');
    toggle('fingerDraw', 'Draw with finger', 'Off: only the pencil draws; fingers scroll, zoom and turn pages.');
    toggle('scribbleErase', 'Scribble to erase', 'Scribbling back and forth over ink with the pen erases it.');
    toggle('holdSnap', 'Hold to straighten', 'Pause at the end of a stroke to snap it to a straight line or circle.');
  }
}

class InknotePlugin extends obsidian.Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULT_PREFS, (await this.loadData()) || (await this.legacySettings()));
    this.clipboard = null;
    this.saveSettingsSoon = obsidian.debounce(() => this.saveData(this.settings), 500, true);

    this.registerView(VIEW_TYPE, (leaf) => new InknoteView(leaf, this));
    try {
      this.registerExtensions([EXT], VIEW_TYPE);
    } catch (e) {
      // The plugin's old name ("Inkbook") opens the same files; only one of them can.
      new obsidian.Notice('Inknote: turn off the old Inkbook plugin (Settings → Community plugins), then reload Obsidian.', 0);
    }
    this.addRibbonIcon('pencil', 'New ink notebook', () => this.promptNew());
    this.addCommand({ id: 'new-notebook', name: 'New notebook', callback: () => this.promptNew() });
    this.addCommand({ id: 'new-whiteboard', name: 'New whiteboard', callback: () => this.promptNew(null, true) });
    this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => {
      if (file instanceof obsidian.TFolder) {
        menu.addItem((i) => i.setTitle('New ink notebook').setIcon('pencil').onClick(() => this.promptNew(file)));
        menu.addItem((i) => i.setTitle('New ink whiteboard').setIcon('presentation').onClick(() => this.promptNew(file, true)));
      }
    }));
    this.addSettingTab(new InknoteSettingTab(this.app, this));
    // A notebook in full-screen writing covers everything; leave it when another tab takes over.
    this.registerEvent(this.app.workspace.on('active-leaf-change', (leaf) => {
      for (const l of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
        const ed = l.view && l.view.editor;
        if (l !== leaf && ed && ed.focusMode) ed.setFocus(false);
      }
    }));
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      const all = this.settings.positions;
      if (all && all[oldPath]) { all[file.path] = all[oldPath]; delete all[oldPath]; this.saveSettingsSoon(); }
    }));
  }

  /* First run after the rename from Inkbook: start from the old plugin's settings and saved
     positions, if it left any. Read only; the old folder is not changed. */
  async legacySettings() {
    try {
      const path = obsidian.normalizePath(this.app.vault.configDir + '/plugins/inkbook/data.json');
      if (!(await this.app.vault.adapter.exists(path))) return null;
      const data = JSON.parse(await this.app.vault.adapter.read(path));
      if (data && typeof data === 'object') { setTimeout(() => this.saveData(this.settings), 0); return data; }
    } catch (e) { /* no usable old settings */ }
    return null;
  }

  /* Where each notebook was left (page, zoom, scroll), kept in the plugin's data, newest last. */
  getPos(file) { const all = this.settings.positions; return file && all ? all[file.path] : null; }

  setPos(file, pos) {
    const all = this.settings.positions || (this.settings.positions = {}), old = all[file.path];
    if (old && old.page === pos.page && old.s === pos.s && old.tx === pos.tx && old.ty === pos.ty) return;
    delete all[file.path];
    all[file.path] = pos;
    const keys = Object.keys(all);
    for (let i = 0; i < keys.length - 300; i++) delete all[keys[i]];
    this.saveSettingsSoon();
  }

  promptNew(folder, board) {
    if (!folder) {
      const active = this.app.workspace.getActiveFile();
      folder = this.app.fileManager.getNewFileParent(active ? active.path : '');
    }
    new NewNotebookModal(this.app, this, folder, board).open();
  }

  async createNotebook(folder, name, opts) {
    name = (name || '').replace(/[\\/:*?"<>|#^[\]]/g, '').trim() || 'Untitled notebook';
    const dir = folder.path === '/' ? '' : folder.path + '/';
    let path = obsidian.normalizePath(`${dir}${name}.${EXT}`);
    for (let i = 1; this.app.vault.getAbstractFileByPath(path); i++) path = obsidian.normalizePath(`${dir}${name} ${i}.${EXT}`);
    const file = await this.app.vault.create(path, serializeNotebook(newNotebook(this.settings, opts)));
    await this.app.workspace.getLeaf(true).openFile(file);
  }
}

module.exports = InknotePlugin;
// Exposed for the browser test harness (dev/index.html).
InknotePlugin.Editor = Editor;
InknotePlugin.internals = { DEFAULT_PREFS, parseNotebook, serializeNotebook, newNotebook, buildPdf, isScribble, recognize, recognizeShape, simplify, cutStroke, piece };
