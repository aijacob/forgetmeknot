// The map of what is known. Each name is a forget-me-not, sized by how much is known about it.
// Petals show who the knowledge came from. A tie that comes up often is drawn as a rope.
import { calm, h, petals } from './core.js';

const css = (el, n) => getComputedStyle(el).getPropertyValue(n).trim();
export class FlowerMap {
  constructor({ onpick, still = false, label = 'Map of names' } = {}) {
    this.onpick = onpick;
    this.still = still;
    this.canvas = h('canvas', { role: 'img', 'aria-label': label });
    this.el = h('div.map', null, this.canvas);
    this.nodes = []; this.links = [];
    this.view = { x: 0, y: 0, k: 1 };
    this.until = Infinity;
    this.hide = new Set();
    this.lit = null;
    this.sprites = new Map();
    this.watch = new ResizeObserver(() => this.size());
    this.watch.observe(this.el);
    this.theme = matchMedia('(prefers-color-scheme: dark)');
    this.repaint = () => { this.colors = null; this.sprites.clear(); this.draw(); };
    this.theme.addEventListener('change', this.repaint);
    addEventListener('fmk-theme', this.repaint);
    document.fonts?.ready.then(() => this.draw());
    this.bind();
  }
  destroy() { this.gone = true; this.watch.disconnect(); this.theme.removeEventListener('change', this.repaint); removeEventListener('fmk-theme', this.repaint); }

  set({ nodes, links }) {
    const old = new Map(this.nodes.map((n) => [n.id, n]));
    this.byId = new Map();
    this.nodes = nodes.map((n, i) => { const o = old.get(n.id); const a = i * 2.39996, d = 34 * Math.sqrt(i); const x = { ...n, r: Math.min(46, 11 + 7.5 * Math.sqrt(n.count - 1)), x: o?.x ?? Math.cos(a) * d * 1.5, y: o?.y ?? Math.sin(a) * d, vx: 0, vy: 0, petals: petals(n.by) }; this.byId.set(n.id, x); return x; });
    // Two files called route.ts need their folder to be told apart
    const base = (n) => n.name.split('/').at(-1), seen = new Map();
    for (const n of this.nodes) if (n.type === 'file') seen.set(base(n), (seen.get(base(n)) ?? 0) + 1);
    for (const n of this.nodes) n.label = n.type !== 'file' ? n.name : seen.get(base(n)) > 1 ? n.name.split('/').slice(-2).join('/') : base(n);
    this.links = links.map((l) => ({ ...l, a: this.byId.get(l.a), b: this.byId.get(l.b) })).filter((l) => l.a && l.b);
    for (const n of this.nodes) n.near = new Set();
    for (const l of this.links) { l.a.near.add(l.b); l.b.near.add(l.a); }
    if (this.w) { this.settle(old.size ? 80 : 420); this.fit(); }
  }
  // Pushes flowers apart, pulls ties together. Done before the first frame, so nothing wobbles on screen.
  settle(steps) {
    const N = this.nodes, wide = Math.max(0.6, Math.min(2.6, (this.w || 900) / (this.h || 480)));
    for (let s = 0; s < steps; s++) {
      const heat = 1 - s / steps;
      for (let i = 0; i < N.length; i++) {
        const a = N[i];
        a.vx -= a.x * 0.016 / wide ** 1.5; a.vy -= a.y * 0.016 * wide ** 0.6;
        for (let j = i + 1; j < N.length; j++) {
          const b = N[j];
          let dx = a.x - b.x, dy = a.y - b.y;
          const d2 = dx * dx + dy * dy + 0.01, room = a.r + b.r + 22;
          if (d2 > 48400) continue;
          let f = 700 / d2;
          if (d2 < room * room) f += (room - Math.sqrt(d2)) * 0.09 / Math.sqrt(d2) * 6;
          dx *= f * 0.5; dy *= f * 0.5;
          a.vx += dx; a.vy += dy; b.vx -= dx; b.vy -= dy;
        }
      }
      for (const l of this.links) {
        const dx = l.b.x - l.a.x, dy = l.b.y - l.a.y, d = Math.hypot(dx, dy) || 1;
        const f = ((d - (l.a.r + l.b.r + 30)) / d) * 0.035 * Math.min(2, 0.6 + l.n * 0.3) / Math.sqrt(Math.max(1, Math.min(l.a.near.size, l.b.near.size)));
        l.a.vx += dx * f; l.a.vy += dy * f; l.b.vx -= dx * f; l.b.vy -= dy * f;
      }
      for (const n of N) { const v = Math.hypot(n.vx, n.vy), cap = 30 * heat + 1; const k = v > cap ? cap / v : 1; n.x += n.vx * k; n.y += n.vy * k; n.vx *= 0.55; n.vy *= 0.55; }
    }
  }
  size() {
    const r = this.el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const first = !this.w;
    this.w = r.width; this.h = r.height;
    const d = Math.min(3, devicePixelRatio || 1);
    this.canvas.width = r.width * d; this.canvas.height = r.height * d; this.dpr = d;
    if (first && this.nodes.length) this.settle(420);
    if (!this.moved) this.fit(); else this.draw();
  }
  shown(n) { return n.first <= this.until && !this.hide.has(n.type); }
  fit() {
    const N = this.nodes.filter((n) => this.shown(n) && (!this.lit || this.still === false || this.lit.has(n.id)));
    if (!this.w || !N.length) return this.draw();
    let a = 1e9, b = 1e9, c = -1e9, d = -1e9;
    for (const n of N) { a = Math.min(a, n.x - n.r); b = Math.min(b, n.y - n.r); c = Math.max(c, n.x + n.r); d = Math.max(d, n.y + n.r + 14); }
    const px = Math.min(48, this.w * 0.07), py = 22;
    const k = Math.min(1.5, (this.w - px * 2) / Math.max(1, c - a), (this.h - py * 2) / Math.max(1, d - b));
    this.view = { k, x: this.w / 2 - ((a + c) / 2) * k, y: this.h / 2 - ((b + d) / 2) * k };
    this.moved = false;
    this.draw();
  }
  at(x, y) { const { k } = this.view; const px = (x - this.view.x) / k, py = (y - this.view.y) / k; let best = null, bd = 1e9; for (const n of this.nodes) { if (!this.shown(n)) continue; const d = Math.hypot(n.x - px, n.y - py) - n.r; if (d < 9 / k && d < bd) { bd = d; best = n; } } return best; }
  bind() {
    const c = this.canvas;
    const pos = (e) => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const points = new Map();
    let drag = null, pinch = 0;
    c.addEventListener('pointerdown', (e) => { if (this.still && e.pointerType === 'touch') { drag = { x: 0, y: 0, n: this.at(...pos(e)), far: 0 }; return; } c.setPointerCapture(e.pointerId); const [x, y] = pos(e); points.set(e.pointerId, [x, y]); drag = { x, y, n: this.at(x, y), far: 0 }; });
    c.addEventListener('pointermove', (e) => {
      const [x, y] = pos(e);
      if (points.has(e.pointerId)) points.set(e.pointerId, [x, y]);
      if (points.size === 2) { const [p, q] = [...points.values()]; const d = Math.hypot(p[0] - q[0], p[1] - q[1]); if (pinch) this.zoom((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, d / pinch); pinch = d; if (drag) drag.far = 99; return; }
      if (drag && points.size) { const dx = x - drag.x, dy = y - drag.y; drag.far += Math.abs(dx) + Math.abs(dy); if (drag.far > 4) { if (drag.n) { drag.n.x += dx / this.view.k; drag.n.y += dy / this.view.k; } else { this.view.x += dx; this.view.y += dy; } this.moved = true; } drag.x = x; drag.y = y; this.draw(); return; }
      const n = this.at(x, y);
      if (n !== this.over) { this.over = n; c.style.cursor = n ? 'pointer' : 'grab'; this.draw(); }
    });
    const up = (e) => { points.delete(e.pointerId); pinch = 0; if (drag && drag.far <= 4 && e.type === 'pointerup') { if (drag.n) this.onpick?.(drag.n); } drag = null; };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('pointerleave', () => { if (this.over) { this.over = null; this.draw(); } });
    // A small map must not steal the page's scroll
    c.addEventListener('wheel', (e) => { if (this.still && !e.ctrlKey && !e.metaKey) return; e.preventDefault(); this.zoom(...pos(e), Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016))); }, { passive: false });
  }
  zoom(x, y, f) { const v = this.view, k = Math.max(0.2, Math.min(5, v.k * f)); v.x = x - ((x - v.x) * k) / v.k; v.y = y - ((y - v.y) * k) / v.k; v.k = k; this.moved = true; this.draw(); }
  pick(id) { this.picked = id ? this.byId?.get(id) : null; this.draw(); }

  /** Lights the names behind an answer, one after the other, and sends a pulse along the ties between them. */
  light(ids) {
    if (!ids) { this.lit = null; return this.fit(); }
    this.lit = new Map(); let k = 0;
    for (const id of ids) if (this.byId?.has(id) && !this.lit.has(id)) this.lit.set(id, k++);
    this.t0 = performance.now();
    this.moved = false;
    this.fit();
    if (calm()) { this.t0 = -1e6; return this.draw(); }
    const run = () => { if (this.gone || !this.lit) return; this.draw(); if (performance.now() - this.t0 < 900 + this.lit.size * 110) requestAnimationFrame(run); };
    run();
  }
  draw() { if (this.queued || this.gone) return; this.queued = true; requestAnimationFrame(() => { this.queued = false; this.paint(); }); }

  sprite(n, scale) {
    const r = Math.max(3, Math.round(n.r * scale * 2) / 2);
    const key = `${n.petals.join()}${r}`;
    let s = this.sprites.get(key);
    if (s) return s;
    if (this.sprites.size > 800) this.sprites.clear();
    const d = this.dpr, c = document.createElement('canvas'), w = Math.ceil((r * 2 + 4) * d);
    c.width = c.height = w;
    const g = c.getContext('2d');
    g.translate(w / 2, w / 2); g.scale(d, d);
    n.petals.forEach((p, i) => { const a = (i / 5) * Math.PI * 2 - Math.PI / 2; g.beginPath(); g.arc(Math.cos(a) * r * 0.5, Math.sin(a) * r * 0.5, r * 0.47, 0, 7); g.fillStyle = this.colors[p]; g.fill(); if (r > 7) { g.lineWidth = Math.max(0.6, r * 0.045); g.strokeStyle = this.colors.bed; g.stroke(); } });
    if (r > 10) { g.strokeStyle = this.colors.vein; g.lineWidth = Math.max(0.6, r * 0.04); g.lineCap = 'round'; for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI * 2 - Math.PI / 2; g.beginPath(); g.moveTo(Math.cos(a) * r * 0.36, Math.sin(a) * r * 0.36); g.lineTo(Math.cos(a) * r * 0.62, Math.sin(a) * r * 0.62); g.stroke(); } }
    g.beginPath(); g.arc(0, 0, r * 0.25, 0, 7); g.fillStyle = this.colors.eye; g.fill();
    if (r > 9) { g.beginPath(); g.arc(0, 0, r * 0.085, 0, 7); g.fillStyle = this.colors.pip; g.fill(); }
    s = { c, w: w / d };
    this.sprites.set(key, s);
    return s;
  }
  paint() {
    if (!this.w || this.gone) return;
    const e = this.el;
    this.colors ??= { user: css(e, '--user'), agent: css(e, '--agent'), repo: css(e, '--repo'), external: css(e, '--external'), eye: css(e, '--eye'), pip: css(e, '--pip'), vein: css(e, '--vein'), bed: css(e, '--bed'), stem: css(e, '--stem'), ink: css(e, '--ink'), second: css(e, '--second'), accent: css(e, '--accent') };
    const C = this.colors, g = this.canvas.getContext('2d'), { x, y, k } = this.view, now = performance.now();
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    const focus = this.over ?? this.picked;
    const strong = (n) => (this.lit ? this.lit.has(n.id) : !focus || n === focus || focus.near.has(n));
    const on = (n) => { if (!this.lit?.has(n.id)) return 0; return Math.max(0, Math.min(1, (now - this.t0 - this.lit.get(n.id) * 110) / 360)); };
    g.lineCap = 'round';
    for (const l of this.links) {
      const { a, b } = l;
      if (!this.shown(a) || !this.shown(b) || l.first > this.until) continue;
      const hot = this.lit ? this.lit.has(a.id) && this.lit.has(b.id) : focus && (a === focus || b === focus);
      const ax = a.x * k + x, ay = a.y * k + y, bx = b.x * k + x, by = b.y * k + y;
      if (Math.max(ax, bx) < 0 || Math.min(ax, bx) > this.w || Math.max(ay, by) < 0 || Math.min(ay, by) > this.h) continue;
      const mx = (ax + bx) / 2 + (by - ay) * 0.1, my = (ay + by) / 2 - (bx - ax) * 0.1;
      const p = (t) => [(1 - t) ** 2 * ax + 2 * t * (1 - t) * mx + t * t * bx, (1 - t) ** 2 * ay + 2 * t * (1 - t) * my + t * t * by];
      g.globalAlpha = hot ? 1 : focus || this.lit ? 0.18 : Math.min(0.95, 0.42 + l.n * 0.14);
      g.strokeStyle = hot ? C.accent : C.stem;
      if (l.n >= 2 && k > 0.35) {
        // two strands turning around each other
        const len = Math.hypot(bx - ax, by - ay), turns = Math.max(2, Math.round(len / 13)), nx = -(by - ay) / len, ny = (bx - ax) / len, amp = Math.min(3.4, 1.7 + l.n * 0.25) * Math.min(1.3, k), N = Math.max(12, Math.round(len / 3));
        g.lineWidth = Math.min(2.2, 1.1 * Math.max(0.8, k));
        for (const side of [1, -1]) { g.beginPath(); for (let i = 0; i <= N; i++) { const t = i / N, [px, py] = p(t), s = Math.sin(t * Math.PI * turns) * amp * side; i ? g.lineTo(px + nx * s, py + ny * s) : g.moveTo(px + nx * s, py + ny * s); } g.stroke(); }
      } else { g.lineWidth = hot ? 1.6 : Math.min(1.6, 0.8 + l.n * 0.25); g.beginPath(); g.moveTo(ax, ay); g.quadraticCurveTo(mx, my, bx, by); g.stroke(); }
      if (hot && this.lit) { const s = this.t0 + Math.max(this.lit.get(a.id), this.lit.get(b.id)) * 110, t = (now - s) / 420; if (t > 0 && t < 1) { const [px, py] = p(this.lit.get(a.id) < this.lit.get(b.id) ? t : 1 - t); g.globalAlpha = 1; g.fillStyle = C.eye; g.beginPath(); g.arc(px, py, 3.2, 0, 7); g.fill(); } }
      if (hot && l.how && !this.lit && k > 0.6) { const [px, py] = p(0.5); g.font = `500 11px "Instrument Sans", system-ui, sans-serif`; g.textAlign = 'center'; g.lineWidth = 4; g.strokeStyle = C.bed; g.strokeText(l.how, px, py + 3); g.fillStyle = C.accent; g.fillText(l.how, px, py + 3); }
    }
    const labels = [];
    for (const n of this.nodes) {
      if (!this.shown(n)) continue;
      const px = n.x * k + x, py = n.y * k + y;
      if (px < -60 || py < -60 || px > this.w + 60 || py > this.h + 60) continue;
      const o = on(n), pop = o ? 1 + 0.16 * Math.sin(o * Math.PI) : 1, s = this.sprite(n, k), w = s.w * pop;
      g.globalAlpha = strong(n) ? 1 : 0.22;
      g.drawImage(s.c, px - w / 2, py - w / 2, w, w);
      if (n === this.picked || n === this.over) { g.globalAlpha = 1; g.strokeStyle = C.accent; g.lineWidth = 2; g.beginPath(); g.arc(px, py, n.r * k + 4, 0, 7); g.stroke(); }
      labels.push([n, px, py + n.r * k + 12]);
    }
    const boxes = this.nodes.filter((n) => this.shown(n)).map((n) => { const px = n.x * k + x, py = n.y * k + y, r = n.r * k * 0.8; return [px - r, py - r, px + r, py + r, n]; });
    g.textAlign = 'center';
    labels.sort((a, b) => (b[0] === focus) - (a[0] === focus) || strong(b[0]) - strong(a[0]) || b[0].count - a[0].count);
    for (const [n, px, py] of labels) {
      if ((focus || this.lit) && !strong(n)) continue;
      const big = n === focus || n.count >= 5;
      g.font = `${big ? 600 : 500} ${big ? 13 : 12}px "Instrument Sans", system-ui, sans-serif`;
      const name = n === focus ? n.name : n.label;
      const w = g.measureText(name).width / 2 + 3, box = [px - w, py - 10, px + w, py + 4];
      if (n !== focus && boxes.some((b) => b[4] !== n && !(big && b[4]?.count < n.count) && b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1])) continue;
      boxes.push(box);
      g.globalAlpha = 1;
      g.lineJoin = 'round'; g.lineWidth = 3.5; g.strokeStyle = C.bed; g.strokeText(name, px, py);
      g.fillStyle = big || n === focus || this.lit ? C.ink : C.second;
      g.fillText(name, px, py);
    }
    g.globalAlpha = 1;
  }
}
