// 全マップをつないだ 1 枚のグラフの上での最短経路。CPU だけが使う。
import { DIRS, World, exitsOf } from "./world.js";
import { SPEED } from "./rules.js";

const ORTHO = 5, DIAG = 7;
/** 距離の単位: 普通の速さで縦横に 1 歩 = 5。1 秒 = 75 */
export const PER_SECOND = SPEED.normal * ORTHO;
const costOf = (ms) => Math.round(ms / 1000 * PER_SECOND);
const STEPS = Object.values(DIRS);
const RING = 2048;
const keyOf = (m, x, y) => Math.floor(y / AREA.h) * m.W + Math.floor(x / AREA.w);
const AREA = { w: 24, h: 18 }; // 探すときのひと区画 (半マス)。1 画面に数区画が入る

export class Nav {
  constructor(world) {
    this.world = world;
    this.base = [];
    let n = 0;
    for (const m of world.maps) { this.base.push(n); if (m) n += m.W * m.H; }
    this.size = n;
    this.steps = new Uint8Array(n); // 8 方向へ歩けるか
    this.links = new Map(); // node -> [{to, cost, kind}]
    for (const m of world.maps) if (m) this.#buildMap(m);
    this.dist = new Int32Array(n);
    this.areas = world.maps.flatMap((m) => (m && m.id !== world.elevatorMap ? this.#areasOf(m) : []));
  }

  node(map, x, y) { return this.base[map] + y * this.world.maps[map].W + x; }

  place(node) {
    let map = this.base.length - 1;
    while (!this.world.maps[map] || this.base[map] > node) map--;
    const i = node - this.base[map], W = this.world.maps[map].W;
    return { map, x: i % W, y: Math.floor(i / W) };
  }

  /** 区画ごとの代表 { m, x, y, node }。中心にいちばん近い、立てる場所 */
  #areasOf(m) {
    const best = new Map();
    for (let y = 0; y < m.H; y++) for (let x = 0; x < m.W; x++) {
      const node = this.node(m.id, x, y);
      if (!this.steps[node] || this.doorAt(node)) continue;
      const key = keyOf(m, x, y);
      const off = Math.hypot(x % AREA.w - AREA.w / 2, y % AREA.h - AREA.h / 2);
      if (!(best.get(key)?.off <= off)) best.set(key, { m: m.id, x, y, node, off, key });
    }
    return [...best.values()];
  }

  /** その場所を含む区画の番号。なければ -1 */
  areaAt(map, x, y) { return this.areas.findIndex((a) => a.m === map && a.key === keyOf(this.world.maps[map], x, y)); }

  #link(node, to, cost, kind) {
    if (!this.links.has(node)) this.links.set(node, []);
    this.links.get(node).push({ to, cost, kind });
  }

  #buildMap(m) {
    const { world } = this;
    for (let y = 0; y < m.H; y++) for (let x = 0; x < m.W; x++) {
      if (!world.standable(m, x, y)) continue;
      const from = this.node(m.id, x, y);
      STEPS.forEach(([dx, dy], i) => { if (world.canStep(m, x, y, dx, dy)) this.steps[from] |= 1 << i; });
      const door = m.events.find((e) => e.door && World.hits(e.box, x, y));
      if (door) this.#link(from, this.node(...door.door), ORTHO, "warp");
      for (const e of m.events) {
        if (e.on !== "act") continue;
        const inside = World.hits(e.box, x, y);
        if (e.jump) {
          const [dx, dy] = e.jump;
          if (inside && world.standable(m, x + dx, y + dy)) this.#link(from, this.node(m.id, x + dx, y + dy), costOf(400), "jump");
        } else if (inside || STEPS.some(([dx, dy]) => World.hits(e.box, x + dx, y + dy))) {
          for (const { to, wait } of exitsOf(e)) this.#link(from, this.node(...to), costOf(wait + 1_000), "ride");
        }
      }
    }
  }

  /**
   * sources (複数可) からの距離を this.dist に書き、goal に着いたか limit を超えたらやめる。
   * parent を渡すと来た道も残す。rival (相手の距離) を渡すと、相手に先回りされる場所を通らない (edge は相手の距離の見積もり倍率)。
   * delay は、出発するまでの遅れ (RING 未満)。
   * 戻り値は goal までの距離 (届かなければ Infinity)
   */
  search(sources, { goal = -1, limit = 1 << 28, parent = null, rival = null, edge = 0.9, dist = this.dist, delay = 0 } = {}) {
    dist.fill(-1);
    const ring = Array.from({ length: RING }, () => []);
    const best = new Map();
    let pending = 0;
    const push = (node, d, from) => {
      if (dist[node] >= 0 || d > limit) return;
      if (rival && d > 0 && rival[node] >= 0 && d >= rival[node] * edge) return;
      const b = best.get(node);
      if (b !== undefined && b <= d) return;
      best.set(node, d); ring[d % RING].push(node); pending++;
      if (parent) parent[node] = from;
    };
    for (const s of sources) push(s, delay, -1);
    for (let d = 0; pending > 0; d++) {
      const bucket = ring[d % RING];
      for (let i = 0; i < bucket.length; i++) {
        const node = bucket[i];
        pending--;
        if (dist[node] >= 0 || best.get(node) !== d) continue;
        dist[node] = d; best.delete(node);
        if (node === goal) return d;
        const links = this.links.get(node);
        // 出口に踏み込むと必ず移るので、その先へは歩けない
        if (links && links[0].kind === "warp" && d > 0) { push(links[0].to, d + links[0].cost, node); continue; }
        const mask = this.steps[node], W = this.#width(node);
        for (let k = 0; k < 8; k++) if (mask & (1 << k)) {
          const [dx, dy] = STEPS[k];
          push(node + dy * W + dx, d + (dx && dy ? DIAG : ORTHO), node);
        }
        if (links) for (const l of links) if (l.kind !== "warp") push(l.to, d + l.cost, node);
      }
      ring[d % RING] = [];
    }
    return Infinity;
  }

  #width(node) {
    if (!(node >= this.lo && node < this.hi)) {
      const { map } = this.place(node), m = this.world.maps[map];
      this.lo = this.base[map]; this.hi = this.lo + m.W * m.H; this.lastW = m.W;
    }
    return this.lastW;
  }

  /** その場所を踏むと移る扉。なければ undefined */
  doorAt(node) { return this.links.get(node)?.find((l) => l.kind === "warp"); }

  /** from から to までの道順 [{node, kind}]。kind は walk / warp / jump / ride */
  path(from, to, limit) {
    const parent = new Int32Array(this.size).fill(-1);
    if (this.search([from], { goal: to, parent, limit }) === Infinity) return null;
    const out = [];
    for (let n = to; n !== from; n = parent[n]) out.push({ node: n, kind: this.links.get(parent[n])?.find((l) => l.to === n)?.kind ?? "walk" });
    return out.reverse();
  }
}
