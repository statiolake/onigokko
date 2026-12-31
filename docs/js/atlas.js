// 全体マップ。外のマップは出入口どうしがつながる位置に、建物の中は右下に半分の大きさで並べる。
const SCALE = 3.4; // 1 マスの大きさ (1280×960 の画面で)
const ORIGIN = { x: 28, y: 100 };
const HALF = 8; // チップの半分 (ドット)

/** マップ番号 -> 置き場所 (マス)。size は縮尺、label は名前の代わりに出す字 */
const PLACES = {
  17: { x: 0, y: 0 }, 16: { x: 70, y: 0 }, 15: { x: 110, y: 0 }, 18: { x: 10, y: 50 }, 14: { x: 110, y: 45 },
  19: { x: 180, y: 15 }, 20: { x: 280, y: 15 },
  12: { x: 0, y: 105 }, 1: { x: 40, y: 105 }, 3: { x: 80, y: 105 }, 2: { x: 80, y: 135 }, 4: { x: 130, y: 105 }, 21: { x: 170, y: 150 },
  22: { x: 200, y: 110, size: 0.5, label: "１階" }, 23: { x: 232.5, y: 110, size: 0.5, label: "２階" }, 24: { x: 265, y: 110, size: 0.5, label: "３階" },
  25: { x: 297.5, y: 110, size: 0.5, label: "４階" }, 26: { x: 330, y: 110, size: 0.5, label: "５階" },
  5: { x: 200, y: 140, size: 0.5, label: "一階" }, 6: { x: 228, y: 140, size: 0.5, label: "二階" }, 7: { x: 256, y: 140, size: 0.5, label: "三階" },
  9: { x: 297.5, y: 140, size: 0.5 }, 13: { x: 217, y: 170, size: 0.5 }, 10: { x: 262, y: 170, size: 0.5 }, 11: { x: 293, y: 170, size: 0.5 }, 8: { x: 324, y: 170, size: 0.5 },
};
const GROUPS = [{ text: "デパート", x: 200, y: 106 }, { text: "宿屋", x: 200, y: 136 }];
/** 外のマップの上に書く目印 [マップ, x, y, 字]。同じ番号の船着き場どうしがつながる */
const SIGNS = [
  [12, 32, 31, "デパート"], [12, 14, 48, "荷物置き場"], [4, 3, 55, "宿屋"], [3, 25, 18, "酒場"], [1, 13, 34, "民家"], [2, 39, 25, "民家"], [4, 29, 19, "民家"],
  [13, 60, 3, "船1"], [14, 54, 35, "船1"], [18, 5, 32, "船2"], [19, 35, 20, "船2"], [20, 31, 44, "船3"], [21, 18, 38, "船3"],
];

/** チップを 2×2 に縮めた色 (r, g, b, a は 0〜1) */
function shrink(tiles) {
  const c = new OffscreenCanvas(tiles.width, tiles.height), g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(tiles, 0, 0);
  const src = g.getImageData(0, 0, c.width, c.height).data, w = c.width / HALF, h = c.height / HALF, out = new Float32Array(w * h * 4);
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
    const i = (y * c.width + x) * 4, o = ((y >> 3) * w + (x >> 3)) * 4, a = src[i + 3] / 255 / 64;
    out[o] += src[i] * a; out[o + 1] += src[i + 1] * a; out[o + 2] += src[i + 2] * a; out[o + 3] += a;
  }
  return { out, w };
}

function thumbnail(world, m, chips) {
  const c = new OffscreenCanvas(m.w * 2, m.h * 2), g = c.getContext("2d"), img = g.createImageData(c.width, c.height);
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
    let r = 16, gr = 16, b = 20;
    for (let z = 0; z < 3; z++) for (const layer of m.layers) {
      const v = layer[(x >> 1) * m.h + (y >> 1)];
      if (v < 0 || v % 3 !== z) continue;
      const id = (v - z) / 3, cx = (id % world.tileCols) * 2 + (x & 1), cy = Math.floor(id / world.tileCols) * 2 + (y & 1), o = (cy * chips.w + cx) * 4, k = 1 - chips.out[o + 3];
      r = r * k + chips.out[o]; gr = gr * k + chips.out[o + 1]; b = b * k + chips.out[o + 2];
    }
    img.data.set([r, gr, b, 255], (y * c.width + x) * 4);
  }
  g.putImageData(img, 0, 0);
  return c;
}

const SCAN_LINES = 5; // 1 つのマップに書く、スキャンの行数
const REACH = 32; // 点を押したとみなす近さ

export class Atlas {
  constructor(canvas, world, tiles) {
    Object.assign(this, { canvas, world, tiles });
    canvas.width = 1280; canvas.height = 960;
  }

  /** エレベーターの中は、デパートの1階として示す */
  #at(m, x, y) {
    if (m === this.world.elevatorMap) return this.#at(22, 51, 15);
    const p = PLACES[m], k = SCALE * (p.size ?? 1);
    return [ORIGIN.x + p.x * SCALE + x / 2 * k, ORIGIN.y + p.y * SCALE + y / 2 * k];
  }

  #text(g, text, x, y, color, size = 20) {
    g.font = `${size}px PixelMplus12`; g.lineWidth = 5; g.lineJoin = "round"; g.strokeStyle = "#101014"; g.fillStyle = color;
    g.strokeText(text, x, y); g.fillText(text, x, y);
  }

  #base() {
    const c = new OffscreenCanvas(this.canvas.width, this.canvas.height), g = c.getContext("2d"), chips = shrink(this.tiles);
    g.fillStyle = "#14202c"; g.fillRect(0, 0, c.width, c.height);
    for (const [id, { size = 1 }] of Object.entries(PLACES)) {
      const m = this.world.maps[id], [x, y] = this.#at(Number(id), 0, 0);
      g.drawImage(thumbnail(this.world, m, chips), x, y, m.w * SCALE * size, m.h * SCALE * size);
      g.strokeStyle = "#f3ecd955"; g.lineWidth = 1; g.strokeRect(x, y, m.w * SCALE * size, m.h * SCALE * size);
    }
    g.textBaseline = "middle"; g.textAlign = "center";
    for (const [m, x, y, text] of SIGNS) this.#text(g, text, ...this.#at(m, x * 2 + 1, y * 2 + 1), "#f2c14e");
    for (const [id, { size, label }] of Object.entries(PLACES)) {
      const m = this.world.maps[id], [x, y] = this.#at(Number(id), m.W / 2, 0), h = m.h * SCALE * (size ?? 1);
      this.#text(g, label ?? m.name, x, size ? y + h + 14 : y + 14, "#fff", size ? 20 : 24);
    }
    g.textAlign = "left";
    for (const { text, x, y } of GROUPS) this.#text(g, text, ORIGIN.x + x * SCALE, ORIGIN.y + y * SCALE, "#f2c14e");
    this.#text(g, "全体マップ", ORIGIN.x, 50, "#f2c14e", 36);
    this.#text(g, "輪：現在地　　点線：スキャンされたマップ　　船：同じ番号どうしを行き来する", ORIGIN.x, 900, "#a9bac4", 24);
    return c;
  }

  /**
   * marks: { id?, m, x, y, color, name? }。先頭 (自分か、見ている相手) は輪で強調する
   * scans: { name, color, m, ago }。スキャンされたマップ (不明なら null) を点線で囲み、何秒前かを添える
   */
  draw(marks, now, scans) {
    this.base ??= this.#base();
    this.marks = marks;
    const g = this.canvas.getContext("2d"), [first] = marks;
    g.drawImage(this.base, 0, 0);
    this.#scans(g, scans);
    for (const mark of marks.toReversed()) this.#dot(g, mark, 9);
    g.textAlign = "center"; g.textBaseline = "middle";
    for (const { m, x, y, name, color } of marks) if (name) { const [cx, cy] = this.#at(m, x + 1, y + 1); this.#text(g, name, cx, cy - 22, color); }
    const [x, y] = this.#at(first.m, first.x + 1, first.y + 1), k = (now % 1200) / 1200;
    g.strokeStyle = "#fff"; g.globalAlpha = 1 - k; g.lineWidth = 4; g.beginPath(); g.arc(x, y, 10 + k * 26, 0, 7); g.stroke(); g.globalAlpha = 1;
  }

  #scans(g, scans) {
    const at = Map.groupBy(scans, ({ m }) => (m === this.world.elevatorMap ? 22 : m));
    g.textBaseline = "middle"; g.textAlign = "center";
    const line = ({ name, ago }) => `${name} ${ago ? `${ago}秒前` : "30秒以内"}`;
    for (const [id, list] of at) {
      if (id === null) continue;
      const m = this.world.maps[id], [x, y] = this.#at(id, 0, 0), [right, bottom] = this.#at(id, m.W, m.H), shown = list.length > SCAN_LINES ? list.slice(0, SCAN_LINES - 1) : list;
      g.strokeStyle = "#101014"; g.lineWidth = 7; g.strokeRect(x, y, right - x, bottom - y);
      g.setLineDash([10, 7]); g.strokeStyle = list[0].color; g.lineWidth = 4; g.strokeRect(x, y, right - x, bottom - y); g.setLineDash([]);
      const texts = [...shown.map(line), ...(shown.length < list.length ? [`ほか${list.length - shown.length}人`] : [])], top = (y + bottom) / 2 - (texts.length - 1) * 11;
      texts.forEach((text, i) => this.#text(g, text, (x + right) / 2, top + i * 22, list[0].color));
    }
    const unknown = at.get(null) ?? [];
    g.textAlign = "left";
    for (let i = 0; i < unknown.length; i += 4) this.#text(g, `${i ? "　　　" : "不明："}${unknown.slice(i, i + 4).map(line).join("、")}`, ORIGIN.x, 800 + i / 4 * 26, unknown[0].color, 24);
  }

  /** 画面のその位置にいる人の id。点か名前の近くを押せばよい。いなければ undefined */
  hit({ clientX, clientY }) {
    const box = this.canvas.getBoundingClientRect(), k = this.canvas.width / box.width, px = (clientX - box.left) * k, py = (clientY - box.top) * k;
    let best = REACH, found;
    for (const { id, m, x, y, name } of this.marks) {
      const [cx, cy] = this.#at(m, x + 1, y + 1), d = Math.min(Math.hypot(px - cx, py - cy), name ? Math.hypot(px - cx, py - cy + 22) : Infinity);
      if (id !== undefined && d < best) { best = d; found = id; }
    }
    return found;
  }

  #dot(g, { m, x, y, color }, r) {
    g.beginPath(); g.arc(...this.#at(m, x + 1, y + 1), r, 0, 7);
    g.fillStyle = color; g.fill(); g.lineWidth = 3; g.strokeStyle = "#101014"; g.stroke();
  }
}
