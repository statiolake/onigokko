// CPU の道選びと、ワープの着地点に使う地図。試合の前に距離を全部測っておき、試合中は表を引くだけにする。
// 節 (node) は半マス 1 つ、マス (spot) は 8 半マス四方のまとまり、区画 (area) は探すときのひとまとまり。
import { DIRS, World, elevatorExit, exitsOf } from "./world.js";
import { SPEED } from "./rules.js";

const ORTHO = 5, DIAG = 7;
/** 距離の単位: 普通の速さで縦横に 1 歩 = 5。1 秒 = 75 */
export const PER_SECOND = SPEED.normal * ORTHO;
export const FAR = 65535;
const costOf = (ms) => Math.round(ms / 1000 * PER_SECOND);
const STEPS = Object.values(DIRS), COST = STEPS.map(([dx, dy]) => (dx && dy ? DIAG : ORTHO));
export const CELL = 8;
const AREA = { w: 24, h: 18 };
const REACH = 3; // 決定キーが届く遠さ
const NEAR = 1024; // near が 1 度に調べる節の上限の目安

export class Nav {
  constructor(world) {
    this.world = world;
    this.base = [];
    let n = 0;
    for (const m of world.maps) { this.base.push(n); if (m) n += m.W * m.H; }
    this.size = n;
    this.mapOf = new Uint8Array(n);
    this.xOf = new Uint16Array(n);
    this.yOf = new Uint16Array(n);
    this.beside = new Int32Array(n * 8).fill(-1); // 節 × 向き -> 隣の節
    this.behind = new Int32Array(n * 8).fill(-1); // 節 × 向き -> その向きに 1 歩でここへ来る節。柵のそばの斜めは、行きだけ通れることがある
    this.links = new Map(); // 節 -> [{ to, cost, kind }]。kind は warp / jump / ride
    this.isDoor = new Uint8Array(n);
    this.row = new Int32Array(n).fill(-1); // 節 -> そのマップの中での番号
    this.live = world.maps.map(() => []); // マップ -> 立てる節
    for (const m of world.maps) if (m) this.#buildMap(m);
    this.into = new Map(); // 節 -> そこへ跳べる [{ from, cost }]
    for (const [from, list] of this.links) for (const l of list) if (l.kind === "jump") { if (!this.into.has(l.to)) this.into.set(l.to, []); this.into.get(l.to).push({ from, cost: l.cost }); }
    this.work = new Uint16Array(n).fill(FAR);
    this.queues = [ORTHO, DIAG, costOf(400)].map((cost) => ({ cost, node: new Int32Array(n), at: new Int32Array(n), head: 0, tail: 0 }));
    this.#buildSpots();
    this.#buildAreas();
    this.#measure();
    this.#buildLandings();
    this.seen = new Int32Array(n); // near の作業用
    this.from = new Int32Array(n);
    this.stamp = 0;
  }

  node(map, x, y) { return this.base[map] + y * this.world.maps[map].W + x; }
  place(node) { return { map: this.mapOf[node], x: this.xOf[node], y: this.yOf[node] }; }
  /** 半端な座標から、いちばん近い立てる節 */
  nodeNear(map, x, y) {
    const node = this.node(map, Math.round(x), Math.round(y));
    if (this.row[node] >= 0) return node;
    return this.node(map, ...this.world.nearestStandable(map, Math.round(x), Math.round(y)));
  }
  /** その場所を踏むと移る扉。なければ undefined */
  doorAt(node) { return this.isDoor[node] ? this.links.get(node)[0] : undefined; }

  // ---- 組み立て ----
  #link(node, to, cost, kind) {
    if (!this.links.has(node)) this.links.set(node, []);
    this.links.get(node).push({ to, cost, kind });
  }

  #buildMap(m) {
    const { world } = this;
    for (let y = 0; y < m.H; y++) for (let x = 0; x < m.W; x++) {
      const from = this.node(m.id, x, y);
      this.mapOf[from] = m.id; this.xOf[from] = x; this.yOf[from] = y;
      if (!world.standable(m, x, y)) continue;
      STEPS.forEach(([dx, dy], i) => { if (world.canStep(m, x, y, dx, dy)) { const to = this.node(m.id, x + dx, y + dy); this.beside[from * 8 + i] = to; this.behind[to * 8 + i] = from; } });
      const door = m.events.find((e) => e.door && World.hits(e.box, x, y));
      if (door) { this.#link(from, this.node(...door.door), ORTHO, "warp"); this.isDoor[from] = 1; }
      else for (const e of m.events) {
        if (e.on !== "act") continue;
        if (e.jump) {
          const [dx, dy] = e.jump;
          if (World.hits(e.box, x, y) && world.standable(m, x + dx, y + dy)) this.#link(from, this.node(m.id, x + dx, y + dy), costOf(400), "jump");
        } else if ((e.ferry || e.floor) && World.hits([e.box[0] - REACH, e.box[1] - REACH, e.box[2] + REACH, e.box[3] + REACH], x, y) && Object.keys(DIRS).some((d) => world.facing(m, x, y, d) === e)) { // カウンター越しにも話せる
          for (const { to, wait } of exitsOf(e)) this.#link(from, this.node(...to), costOf(wait + 1_000), "ride");
        }
      }
      if (this.links.has(from) || STEPS.some((_, i) => this.beside[from * 8 + i] >= 0)) { this.row[from] = this.live[m.id].length; this.live[m.id].push(from); }
    }
  }

  /** マス。中が壁で分かれていれば別のマスにする。番号はマップごとに連続する */
  #buildSpots() {
    this.spotOf = new Int32Array(this.size).fill(-1); // 節 -> マス
    this.spots = []; // { m, x, y, node, area }。場所はマスの代表
    this.spotBase = [];
    const stack = [], orth = STEPS.flatMap(([dx, dy], i) => (dx && dy ? [] : [i])), cell = (n) => Math.floor(this.yOf[n] / CELL) * 1000 + Math.floor(this.xOf[n] / CELL);
    this.live.forEach((nodes, m) => {
      this.spotBase.push(this.spots.length);
      for (const first of nodes) {
        if (this.spotOf[first] >= 0) continue;
        const id = this.spots.length, all = [];
        this.spotOf[first] = id; stack.push(first);
        while (stack.length) {
          const n = stack.pop();
          all.push(n);
          for (const i of orth) { const j = this.beside[n * 8 + i]; if (j >= 0 && this.spotOf[j] < 0 && cell(j) === cell(first)) { this.spotOf[j] = id; stack.push(j); } }
        }
        const open = all.filter((n) => !this.isDoor[n]), of = open.length ? open : all;
        const mx = all.reduce((s, n) => s + this.xOf[n], 0) / all.length, my = all.reduce((s, n) => s + this.yOf[n], 0) / all.length;
        const off = (n) => Math.hypot(this.xOf[n] - mx, this.yOf[n] - my), node = of.reduce((a, b) => (off(b) < off(a) ? b : a));
        this.spots.push({ m, x: this.xOf[node], y: this.yOf[node], node, area: -1, door: !open.length });
      }
    });
    this.spotBase.push(this.spots.length);
    // マスのつながり。船や段差も 1 本に数える
    const near = this.spots.map(() => new Set());
    for (const nodes of this.live) for (const n of nodes) {
      const a = this.spotOf[n];
      if (this.isDoor[n]) { near[a].add(this.spotOf[this.links.get(n)[0].to]); continue; }
      for (let i = 0; i < 8; i++) { const j = this.beside[n * 8 + i]; if (j >= 0) near[a].add(this.spotOf[j]); }
      for (const l of this.links.get(n) ?? []) near[a].add(this.spotOf[l.to]);
    }
    this.around = near.map((s, a) => { s.delete(a); return Int32Array.from(s); }); // マス -> 次に行けるマス
    this.before = this.spots.map(() => []);
    this.around.forEach((to, a) => { for (const b of to) this.before[b].push(a); });
  }

  /** ワープで着ける節。出発地点から入れて、戻っても来られる所だけにして、閉じ込められたり、だれも追って来られなかったりしないようにする */
  #buildLandings() {
    const [m, x, y] = this.world.starts.runner, home = this.nodeNear(m, x, y), queue = [home], open = new Uint8Array(this.size);
    open[home] = 1;
    for (const n of queue) {
      const steps = this.isDoor[n] ? [] : this.beside.subarray(n * 8, n * 8 + 8), links = (this.links.get(n) ?? []).map((l) => l.to);
      for (const to of [...steps, ...links]) if (to >= 0 && !open[to]) { open[to] = 1; queue.push(to); }
    }
    this.landings = this.live.map((nodes) => nodes.filter((n) => open[n] && !this.isDoor[n] && this.dist(n, this.spotOf[home]) < FAR && this.dist(home, this.spotOf[n]) < FAR)); // マスの一部にだけ入れる所は、CPU の道では行けない
    this.landings[this.world.elevatorMap] = this.landings[elevatorExit(1)[0]]; // 中からは降りられないので、全体マップと同じく 1 階とみなす
  }
  /** マップ m の、ワープで着く節をくじで 1 つ */
  landing(m, random) { const list = this.landings[m]; return list[Math.floor(random() * list.length)]; }

  /** 区画 { m, x, y, node, spot }。中心にいちばん近いマスが代表。番号はマップごとに連続する */
  #buildAreas() {
    this.areas = []; this.areaBase = [];
    this.world.maps.forEach((map, m) => {
      this.areaBase.push(this.areas.length);
      if (!map || m === this.world.elevatorMap) return;
      const found = new Map();
      for (let s = this.spotBase[m]; s < this.spotBase[m + 1]; s++) {
        const { x, y, node, door } = this.spots[s];
        if (door) continue;
        const key = Math.floor(y / AREA.h) * map.W + Math.floor(x / AREA.w), off = Math.hypot(x % AREA.w - AREA.w / 2, y % AREA.h - AREA.h / 2);
        if (!found.has(key)) found.set(key, { best: Infinity, spots: [] });
        const f = found.get(key);
        f.spots.push(s);
        if (off < f.best) { f.best = off; f.area = { m, x, y, node, spot: s }; }
      }
      for (const { area, spots } of found.values()) { for (const s of spots) this.spots[s].area = this.areas.length; this.areas.push(area); }
    });
    this.areaBase.push(this.areas.length);
  }

  /** 同じマップの中で、sources まで歩く距離を work に書く。扉は通り抜けられない */
  #flood(sources, start) {
    const { work, queues, behind, isDoor, into } = this, [orth, diag, jump] = queues;
    for (const q of queues) q.head = q.tail = 0;
    const open = (n, d) => {
      work[n] = d;
      const o = n * 8;
      for (let i = 0; i < 8; i++) {
        const j = behind[o + i];
        if (j < 0 || work[j] !== FAR) continue;
        const q = COST[i] === ORTHO ? orth : diag;
        q.node[q.tail] = j; q.at[q.tail++] = d + q.cost;
      }
      if (into.has(n)) for (const { from } of into.get(n)) if (work[from] === FAR) { jump.node[jump.tail] = from; jump.at[jump.tail++] = d + jump.cost; }
    };
    for (const s of sources) work[s] = start;
    for (const s of sources) open(s, start);
    for (;;) { // 出る値は列ごとに小さい順なので、先頭どうしを比べるだけでよい
      let best = null, d = FAR;
      for (const q of queues) if (q.head < q.tail && q.at[q.head] < d) { d = q.at[q.head]; best = q; }
      if (!best) return;
      const n = best.node[best.head++];
      if (work[n] !== FAR) continue;
      if (isDoor[n]) work[n] = d; else open(n, d);
    }
  }

  #measure() {
    const { live, spots, spotBase, row, work } = this;
    // inside[マップ]: 節 × そのマップのマス -> 距離
    this.inside = live.map((nodes, m) => {
      const from = spotBase[m], width = spotBase[m + 1] - from, table = new Uint16Array(nodes.length * width);
      for (let s = 0; s < width; s++) {
        this.#flood([spots[from + s].node], 0);
        for (let i = 0, k = s; i < nodes.length; i++, k += width) { table[k] = work[nodes[i]]; work[nodes[i]] = FAR; }
      }
      return table;
    });
    // 出口。行き先が同じ扉や船をひとつにまとめる。reach: 節 -> そこから出て、着くまでの距離
    this.exits = []; this.exitsOf = live.map(() => []);
    live.forEach((nodes, m) => {
      const found = new Map();
      for (const n of nodes) for (const l of this.links.get(n) ?? []) if (l.kind !== "jump") {
        const key = `${l.to} ${l.cost}`;
        if (!found.has(key)) found.set(key, { m, to: l.to, cost: l.cost, kind: l.kind, sources: [] });
        found.get(key).sources.push(n);
      }
      for (const e of found.values()) {
        this.#flood(e.sources, e.cost);
        e.reach = Uint16Array.from(nodes, (n) => work[n]);
        for (const n of nodes) work[n] = FAR;
        e.id = this.exits.length; this.exits.push(e); this.exitsOf[m].push(e);
      }
    });
    const { exits } = this, k = exits.length, hop = Array.from({ length: k }, () => new Float64Array(k).fill(Infinity));
    exits.forEach((e, i) => { hop[i][i] = 0; for (const f of this.exitsOf[this.mapOf[e.to]]) { const d = f.reach[row[e.to]]; if (d !== FAR) hop[i][f.id] = Math.min(hop[i][f.id], d); } });
    for (let c = 0; c < k; c++) for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) hop[a][b] = Math.min(hop[a][b], hop[a][c] + hop[c][b]);
    // beyond: その出口を出てから、全部のマスへの距離
    for (const e of exits) {
      e.beyond = new Uint16Array(spots.length).fill(FAR);
      for (const f of exits) {
        const d = hop[e.id][f.id], m = this.mapOf[f.to], from = spotBase[m], width = spotBase[m + 1] - from, o = row[f.to] * width;
        if (d < FAR) for (let s = 0; s < width; s++) e.beyond[from + s] = Math.min(e.beyond[from + s], d + this.inside[m][o + s]);
      }
      e.beyondArea = Uint16Array.from(this.areas, (a) => e.beyond[a.spot]);
    }
  }

  // ---- 引く ----
  /** 節からマスまでの距離 */
  dist(node, spot) {
    const m = this.mapOf[node], from = this.spotBase[m], width = this.spotBase[m + 1] - from, r = this.row[node];
    let d = spot >= from && spot < from + width ? this.inside[m][r * width + spot - from] : FAR;
    for (const e of this.exitsOf[m]) d = Math.min(d, e.reach[r] + e.beyond[spot]);
    return d;
  }

  /** 節から全部のマスへの距離を out に書く */
  distances(node, out = new Uint16Array(this.spots.length)) {
    const m = this.mapOf[node], from = this.spotBase[m], width = this.spotBase[m + 1] - from, r = this.row[node], o = r * width, table = this.inside[m];
    out.fill(FAR);
    for (let s = 0; s < width; s++) out[from + s] = table[o + s];
    for (const { reach, beyond } of this.exitsOf[m]) { const d = reach[r]; if (d !== FAR) for (let s = 0; s < out.length; s++) { const v = d + beyond[s]; if (v < out[s]) out[s] = v; } }
    return out;
  }

  /** 節から全部の区画への距離を out に書く */
  areaDistances(node, out = new Uint16Array(this.areas.length)) {
    const m = this.mapOf[node], from = this.spotBase[m], width = this.spotBase[m + 1] - from, r = this.row[node], o = r * width, table = this.inside[m];
    out.fill(FAR);
    for (let a = this.areaBase[m]; a < this.areaBase[m + 1]; a++) out[a] = table[o + this.areas[a].spot - from];
    for (const { reach, beyondArea } of this.exitsOf[m]) { const d = reach[r]; if (d !== FAR) for (let a = 0; a < out.length; a++) { const v = d + beyondArea[a]; if (v < out[a]) out[a] = v; } }
    return out;
  }

  /** マップのどこかにいる相手から、全部の区画への距離の下限 */
  areaDistancesFromMap(m, out = new Uint16Array(this.areas.length)) {
    out.fill(FAR);
    for (const { cost, beyondArea } of this.exitsOf[m]) for (let a = 0; a < out.length; a++) out[a] = Math.min(out[a], cost + beyondArea[a]);
    return out.fill(0, this.areaBase[m], this.areaBase[m + 1]);
  }

  /** spot への最短の道の次の一歩 { node, kind }。着いているか、道がなければ null */
  next(node, spot) {
    const m = this.mapOf[node], from = this.spotBase[m], width = this.spotBase[m + 1] - from, r = this.row[node];
    if (node === this.spots[spot].node) return null;
    let best = spot >= from && spot < from + width ? this.inside[m][r * width + spot - from] : FAR, exit = null;
    for (const e of this.exitsOf[m]) { const d = e.reach[r] + e.beyond[spot]; if (d < best) { best = d; exit = e; } }
    if (best === FAR) return null;
    if (exit && exit.sources.includes(node) && exit.reach[r] === exit.cost) return { node: exit.to, kind: exit.kind };
    const table = exit ? exit.reach : this.inside[m], w = exit ? 1 : width, s = exit ? 0 : spot - from, here = table[r * w + s];
    for (let i = 0; i < 8; i++) {
      const j = this.beside[node * 8 + i];
      if (j >= 0 && table[this.row[j] * w + s] + COST[i] === here && (!this.isDoor[j] || (exit ? exit.reach[this.row[j]] === exit.cost : j === this.spots[spot].node))) return { node: j, kind: "walk" };
    }
    for (const l of this.links.get(node) ?? []) if (l.kind === "jump" && table[this.row[l.to] * w + s] + l.cost === here) return { node: l.to, kind: "jump" };
    throw new Error(`マス ${spot} への道が節 ${node} で途切れた`);
  }

  /** 同じマップの近い 2 点を結ぶ道 [{ node, kind }]。すぐ近くになければ null */
  near(from, to) {
    const { seen, from: back, beside, isDoor } = this, stamp = ++this.stamp, orth = this.queues[0], diag = this.queues[1];
    orth.head = orth.tail = diag.head = diag.tail = 0;
    const open = (n, d) => {
      for (let i = 0; i < 8; i++) {
        const j = beside[n * 8 + i];
        if (j < 0 || seen[j] === stamp || (isDoor[j] && j !== to)) continue;
        const q = COST[i] === ORTHO ? orth : diag;
        q.node[q.tail] = j * 8 + i; q.at[q.tail++] = d + q.cost;
      }
    };
    seen[from] = stamp; back[from] = -1;
    open(from, 0);
    for (let found = 0; found < NEAR;) {
      const q = orth.head < orth.tail && (diag.head >= diag.tail || orth.at[orth.head] <= diag.at[diag.head]) ? orth : diag;
      if (q.head >= q.tail) return null;
      const code = q.node[q.head], d = q.at[q.head++], n = code >> 3;
      if (seen[n] === stamp) continue;
      seen[n] = stamp; found++;
      const [dx, dy] = STEPS[code & 7];
      back[n] = n - dy * this.world.maps[this.mapOf[n]].W - dx;
      if (n === to) { const out = []; for (let k = n; k !== from; k = back[k]) out.push({ node: k, kind: "walk" }); return out.reverse(); }
      open(n, d);
    }
    return null;
  }
}
