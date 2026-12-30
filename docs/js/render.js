// マップと人を 640×480 の画面に描く。
const T = 16, VIEW = { w: 640, h: 480 };
const COL = { 2: [0, 0], 4: [0, 1], 6: [0, 2], 8: [0, 3], 1: [3, 0], 3: [3, 1], 7: [3, 2], 9: [3, 3] };
const WALK = [0, 1, 2, 1];

export const loadImage = (src) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error(`画像を読み込めませんでした: ${src}`));
  img.src = src;
});

export class Renderer {
  constructor(canvas, world, tiles, chars) {
    Object.assign(this, { canvas, world, tiles, chars, g: canvas.getContext("2d") });
    canvas.width = VIEW.w; canvas.height = VIEW.h;
    this.g.imageSmoothingEnabled = false;
  }

  tile(id, x, y, now) {
    const frames = this.world.anim[id] ?? 1;
    const n = id + (frames > 1 ? Math.floor(now / 500) % frames : 0), cols = this.world.tileCols;
    this.g.drawImage(this.tiles, (n % cols) * T, Math.floor(n / cols) * T, T, T, x, y, T, T);
  }

  sprite(g, chara, dir, step, x, y) {
    const s = this.world.sprites[chara], [c, r] = COL[dir];
    g.drawImage(this.chars, (c + step) * s.w, s.y + r * s.h, s.w, s.h, Math.round(x - s.w / 2), Math.round(y - s.h), s.w, s.h);
  }

  /** actors: [{ x, y, z, d, mv, chara | tile, alpha, name, color }] */
  draw({ map: m, actors, focus, now, pointer, fade }) {
    const { g } = this, width = m.w * T, height = m.h * T;
    const cam = (at, view, size) => Math.round(size <= view ? (size - view) / 2 : Math.max(0, Math.min(size - view, at - view / 2)));
    const cx = cam((focus.x + 1) * 8, VIEW.w, width), cy = cam((focus.y + 1) * 8, VIEW.h, height);
    g.globalAlpha = 1;
    g.fillStyle = "#101014";
    g.fillRect(0, 0, VIEW.w, VIEW.h);
    const x0 = Math.max(0, Math.floor(cx / T)), x1 = Math.min(m.w - 1, Math.floor((cx + VIEW.w) / T));
    const y0 = Math.max(0, Math.floor(cy / T)), y1 = Math.min(m.h - 1, Math.floor((cy + VIEW.h) / T));
    const tilesAt = (z, ya, yb) => {
      for (let y = ya; y <= yb; y++) for (let x = x0; x <= x1; x++) for (const layer of m.layers) {
        const v = layer[x * m.h + y];
        if (v >= 0 && v % 3 === z) this.tile((v - z) / 3, x * T - cx, y * T - cy, now);
      }
    };
    tilesAt(0, y0, y1);
    const rows = new Map();
    for (const a of [...actors].sort((p, q) => p.y - q.y)) {
      const r = Math.max(y0, Math.min(y1, Math.floor(a.y / 2)));
      if (!rows.has(r)) rows.set(r, []);
      rows.get(r).push(a);
    }
    for (let y = y0; y <= y1; y++) {
      for (const a of rows.get(y) ?? []) this.#actor(a, cx, cy, now);
      tilesAt(1, y, y);
    }
    tilesAt(2, y0, y1);
    g.font = "12px PixelMplus12";
    g.textAlign = "center";
    for (const a of actors) if (a.name) {
      const x = (a.x + 1) * 8 - cx, y = (a.y + 1) * 8 - cy - (a.z ?? 0) * 8 - 22;
      g.globalAlpha = a.alpha;
      g.lineWidth = 3; g.strokeStyle = "#101014"; g.strokeText(a.name, x, y);
      g.fillStyle = a.color; g.fillText(a.name, x, y);
    }
    g.globalAlpha = 1;
    if (pointer) this.#pointer((pointer.x + 1) * 8 - cx, pointer.y * 8 - cy - 8, pointer.angle);
    if (fade > 0) { g.globalAlpha = fade; g.fillStyle = "#fff"; g.fillRect(0, 0, VIEW.w, VIEW.h); g.globalAlpha = 1; }
  }

  #actor(a, cx, cy, now) {
    const { g } = this, y = (a.y + 1) * 8 - cy;
    let x = (a.x + 1) * 8 - cx;
    g.globalAlpha = a.alpha ?? 1;
    if (a.acid) { this.#puddle(x, y, now); x += Math.round(Math.sin(now / 14) * 2.5); } // 痙攣
    if (a.tile !== undefined) this.tile(a.tile, x - 8, y - T, now);
    else {
      g.save();
      g.globalAlpha *= 0.3; g.fillStyle = "#000";
      g.beginPath(); g.ellipse(x, y - 1, 6, 2.5, 0, 0, 7); g.fill();
      g.restore();
      this.sprite(g, a.chara, a.d, a.mv ? WALK[Math.floor(now / 120) % 4] : 1, x, y - (a.z ?? 0) * 8);
    }
    g.globalAlpha = 1;
  }

  /** 足止めされた人の足元 */
  #puddle(x, y, now) {
    const { g } = this;
    g.fillStyle = "#c77dff"; g.strokeStyle = "#4a1a78"; g.lineWidth = 2;
    g.beginPath(); g.ellipse(x, y, 15 + Math.sin(now / 120), 6, 0, 0, 7); g.stroke(); g.fill();
    for (let i = 0; i < 3; i++) { const k = (now / 700 + i / 3) % 1; g.beginPath(); g.arc(x - 9 + i * 9, y - k * 12, 2.5 * (1 - k), 0, 7); g.fill(); }
  }

  #pointer(x, y, angle) {
    const { g } = this;
    g.save();
    g.translate(x, y); g.rotate(angle);
    g.fillStyle = "#ff5a3c"; g.strokeStyle = "#fff"; g.lineWidth = 2;
    g.beginPath(); g.moveTo(40, 0); g.lineTo(24, -8); g.lineTo(24, 8); g.closePath(); g.stroke(); g.fill();
    g.restore();
  }
}
