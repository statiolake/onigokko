// マップの地形と、その上の「歩ける・跳べる・移動できる」だけを扱う。画面も通信も知らない。
// 座標は半マス単位。人の当たり判定は横2×縦1で、(x, y) はその左の半マス。
import { PLACES } from "./places.js";

/** [dx, dy]。添字はテンキーの向き */
export const DIRS = { 1: [-1, 1], 2: [0, 1], 3: [1, 1], 4: [-1, 0], 6: [1, 0], 7: [-1, -1], 8: [0, -1], 9: [1, -1] };
export const dirOf = (dx, dy) => 5 + Math.sign(dx) - 3 * Math.sign(dy);

/** 画面に入る広さ (半マス) */
export const VIEW = { w: 80, h: 60 };
const edge = (at, view, size) => (size <= view ? (size - view) / 2 : Math.max(0, Math.min(size - view, at + 1 - view / 2)));
/** at にいる人を映す画面の左上 [x, y]。マップの端では止まり、画面より小さいマップは中央に置く。scale: 画面の広さの倍率 */
export const cameraAt = (m, at, scale = 1) => [edge(at.x, VIEW.w * scale, m.W), edge(at.y, VIEW.h * scale, m.H)];
/** from にいる人の画面に to が入るか */
export function onScreen(m, from, to, scale = 1) {
  const [x, y] = cameraAt(m, from, scale);
  return to.x + 1 >= x && to.x + 1 <= x + VIEW.w * scale && to.y + 1 >= y && to.y + 1 <= y + VIEW.h * scale;
}

const EXIT_BIT = { 2: 1, 4: 2, 6: 4, 8: 8 };

export class World {
  constructor(data) {
    Object.assign(this, data);
    this.maps.forEach((m, id) => { if (m) { m.id = id; m.W = m.w * 2; m.H = m.h * 2; m.events = eventsOf(PLACES[id] ?? {}); } });
  }

  solid(m, x, y) {
    if (x < 0 || y < 0 || x >= m.W || y >= m.H) return true;
    const quarter = (y & 1 ? 0 : 4) | (x & 1 ? 0 : 1); // 右下0 左下1 右上2 左上3 のうちの1つを下で選ぶ
    const bit = quarter === 0 ? 1 : quarter === 1 ? 2 : quarter === 4 ? 4 : 8;
    return (this.#pass(m, x, y) >> 4 & bit) !== 0;
  }

  #pass(m, x, y) { return m.pass[(x >> 1) * m.h + (y >> 1)]; }

  standable(m, x, y) { return !this.solid(m, x, y) && !this.solid(m, x + 1, y); }

  /** 向き限定のチップ (柵や段差) が (x,y)→(x+dx,y+dy) の縦横移動を止めるか */
  #fenced(m, x, y, dx, dy) {
    const d = dirOf(dx, dy), back = 10 - d;
    for (const cx of dx ? [dx > 0 ? x + 1 : x] : [x, x + 1]) {
      const nx = cx + dx, ny = y + dy;
      if (cx >> 1 === nx >> 1 && y >> 1 === ny >> 1) continue;
      if (this.#pass(m, cx, y) & EXIT_BIT[d] || this.#pass(m, nx, ny) & EXIT_BIT[back]) return true;
    }
    return false;
  }

  canStep(m, x, y, dx, dy) {
    if (!this.standable(m, x + dx, y + dy)) return false;
    if (!dx || !dy) return !this.#fenced(m, x, y, dx, dy);
    // 斜めは、縦横どちらの角も抜けられるときだけ
    return this.standable(m, x + dx, y) && this.standable(m, x, y + dy)
      && !this.#fenced(m, x, y, dx, 0) && !this.#fenced(m, x + dx, y, 0, dy);
  }

  /** (dx,dy) へまっすぐ進めないとき、横へ within 歩まで寄れば進めるなら、寄る向きの 1 歩 [dx, dy]。両側へ同じだけなら、どちらとも決めない */
  aside(m, x, y, dx, dy, within) {
    const open = [[0 - dy, dx], [dy, 0 - dx]].map((side) => ({ side, x, y }));
    for (let k = 0; k < within; k++) {
      const found = [];
      for (const o of [...open]) {
        const [sx, sy] = o.side;
        if (!this.canStep(m, o.x, o.y, sx, sy)) { open.splice(open.indexOf(o), 1); continue; }
        o.x += sx; o.y += sy;
        if (this.canStep(m, o.x, o.y, dx, dy)) found.push(o.side);
      }
      if (found.length) return found.length === 1 ? found[0] : null;
    }
    return null;
  }

  counter(m, x, y) { return x >= 0 && y >= 0 && x < m.W && y < m.H && (this.#pass(m, x, y) & 0x100) !== 0; }

  static hits(box, x, y) { return x + 1 >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]; }

  /** (x,y) に踏み込んだとき起きる接触イベント。元いた場所で既に触れていたものは起きない */
  touched(m, x, y, fromX, fromY) {
    return m.events.find((e) => e.on === "touch" && World.hits(e.box, x, y) && !World.hits(e.box, fromX, fromY));
  }

  /** 決定キーで調べられるイベント。足元、目の前、カウンター越しの順に探す */
  facing(m, x, y, dir) {
    const [dx, dy] = DIRS[dir], acts = m.events.filter((e) => e.on === "act");
    const at = (n) => acts.find((e) => World.hits(e.box, x + dx * n, y + dy * n));
    return at(0) ?? at(1) ?? (this.counter(m, dx > 0 ? x + 2 : x + dx, y + dy) ? at(2) ?? at(3) : undefined);
  }

  /** target の周りで立てる、いちばん近い場所 */
  nearestStandable(mapId, x, y) {
    const m = this.maps[mapId];
    for (let r = 0; r < 20; r++)
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++)
        if (Math.max(Math.abs(dx), Math.abs(dy)) === r && this.standable(m, x + dx, y + dy)) return [x + dx, y + dy];
    throw new Error(`マップ${mapId} の (${x},${y}) の近くに立てる場所がない`);
  }
}

/** 置いてあるものを、起き方 (on: touch / act) と範囲 (box) のそろった一覧にする */
function eventsOf({ doors = [], ledges = [], elevator, signs = [], folk = [] }) {
  return [
    ...doors.map(([x0, y0, x1, y1, ...to]) => ({ on: "touch", box: [x0, y0, x1, y1], door: to })),
    ...ledges.map(([x0, y0, x1, y1, ...jump]) => ({ on: "act", box: [x0, y0, x1, y1], jump })),
    ...(elevator ? [{ on: "act", box: elevator.box, floor: elevator.floor }] : []),
    ...signs.map(({ box, tile, on = "act", talk }) => ({ on, box, talk, tile, at: tile === undefined ? null : [box[0], box[3]] })),
    ...folk.map(({ x, y, on = "act", ...who }) => ({ on, box: [x, y - 1, x + 1, y], at: [x, y], ...who })),
  ];
}

export const FLOORS = [5, 4, 3, 2, 1];
export const FERRY_WAIT = 3_000;
export const elevatorExit = (floor) => [21 + floor, 51, 15];
export const elevatorWait = (from, to) => Math.abs(from - to) * 500;

/** そのイベントで行ける先 [{ to: [マップ, x, y], wait: ミリ秒 }]。段差の飛び越えは含まない */
export function exitsOf(e) {
  if (e.door) return [{ to: e.door, wait: 0 }];
  if (e.ferry) return [{ to: e.ferry.to, wait: FERRY_WAIT }];
  if (e.floor) return FLOORS.filter((f) => f !== e.floor).map((f) => ({ to: elevatorExit(f), wait: elevatorWait(e.floor, f) }));
  return [];
}
