// 追いかけっこの表。地図を粗いマスに分け、両者が最善を尽くしたときに何手で捕まるかを、捕まった形から逆にたどって全部の組で求める。
// 表は 1 組 1 バイト。HORIZON なら、その手数のあいだは逃げ切れる。
import { SPEED } from "./rules.js";
import { PER_SECOND } from "./nav.js";

const CELL = 8; // 粗いマスの一辺 (半マス)
/** 1 手の秒数。逃げる側が粗いマスをひとつ進む時間 */
export const TURN = CELL / SPEED.normal;
export const HORIZON = 28; // 約 15 秒。ダッシュ 1 回分
const LONG = 60; // マップから出られるかを見る手数。約 32 秒
const VIEW = { x: 40, y: 30 };

/** 32 × 32 のブロックごとに、ビットの行列を転置する */
function transpose(from, to, n, W) {
  const a = new Uint32Array(32);
  for (let by = 0; by < n; by += 32) for (let bx = 0; bx < W; bx++) {
    let any = 0;
    for (let i = 0; i < 32; i++) any |= a[i] = by + i < n ? from[(by + i) * W + bx] : 0;
    if (any) for (let j = 16, m = 0x0000ffff; j; j >>= 1, m ^= m << j) for (let k = 0; k < 32; k = (k + j + 1) & ~j) {
      const t = ((a[k] >>> j) ^ a[k + j]) & m;
      a[k + j] ^= t; a[k] ^= t << j;
    }
    for (let i = 0; i < 32; i++) if (bx * 32 + i < n) to[(bx * 32 + i) * W + (by >> 5)] = a[i];
  }
}

export class Pursuit {
  constructor(nav) {
    this.nav = nav;
    this.#coarsen();
    const run = this.next.map((to) => ({ to })), dash = (k) => (k % 4 ? 2 : 1); // 4 手で 7 マス = 1.75 倍
    this.normal = this.#solve(run, () => 1);
    this.dash = this.#solve(run, dash);
    // 別のマップへ出られたら逃げ切り、とした表
    const out = this.next.map((to, i) => ({ to, out: to.some((j) => this.mapOf[j] !== this.mapOf[i]) }));
    this.leave = { normal: this.#solve(out, () => 1, LONG), dash: this.#solve(out, dash, LONG) };
    this.#rate();
  }

  /** 粗いマス。中が壁で分かれていれば、別のマスにする */
  #coarsen() {
    const { nav } = this, { world, steps } = nav;
    this.cell = new Int32Array(nav.size).fill(-1);
    this.at = []; // マス -> 代表の { m, x, y }
    const next = [], stack = [];
    const each = (visit) => { for (const m of world.maps) if (m) for (let y = 0; y < m.H; y++) for (let x = 0; x < m.W; x++) { const i = nav.node(m.id, x, y); if (steps[i] || nav.links.has(i)) visit(m, x, y, i); } };
    const around = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    each((m, x, y, i) => {
      if (this.cell[i] >= 0) return;
      const id = this.at.length, cx = Math.floor(x / CELL), cy = Math.floor(y / CELL), all = [];
      this.cell[i] = id; stack.push([x, y]);
      while (stack.length) {
        const [a, b] = stack.pop();
        all.push([a, b]);
        for (const [dx, dy] of around) {
          const u = a + dx, v = b + dy;
          if (Math.floor(u / CELL) !== cx || Math.floor(v / CELL) !== cy || !world.canStep(m, a, b, dx, dy)) continue;
          const j = nav.node(m.id, u, v);
          if (this.cell[j] < 0) { this.cell[j] = id; stack.push([u, v]); }
        }
      }
      const mx = all.reduce((s, p) => s + p[0], 0) / all.length, my = all.reduce((s, p) => s + p[1], 0) / all.length;
      const [rx, ry] = all.reduce((p, q) => (Math.hypot(q[0] - mx, q[1] - my) < Math.hypot(p[0] - mx, p[1] - my) ? q : p));
      this.at.push({ m: m.id, x: rx, y: ry, node: nav.node(m.id, rx, ry), area: nav.areaAt(m.id, rx, ry) });
      next.push(new Set([id]));
    });
    this.places = this.at.length;
    const chains = new Set(), mapOf = this.mapOf = this.at.map((a) => a.m);
    each((m, x, y, i) => {
      const a = this.cell[i];
      for (const [dx, dy] of around) if (world.canStep(m, x, y, dx, dy)) next[a].add(this.cell[nav.node(m.id, x + dx, y + dy)]);
      for (const l of nav.links.get(i) ?? []) {
        const b = this.cell[l.to], turns = Math.max(1, Math.round(l.cost / PER_SECOND / TURN)), key = `${a} ${b} ${turns}`;
        if (chains.has(key)) continue;
        chains.add(key);
        let last = a; // 船やエレベーターは、乗っている手数だけマスをつなぐ
        for (let k = 1; k < turns; k++) { next[last].add(next.length); last = next.length; next.push(new Set()); mapOf.push(m.id); }
        next[last].add(b);
      }
    });
    this.next = next.map((s) => [...s]);
    this.size = next.length;
  }

  #solve(runner, stepsAt, horizon = HORIZON) {
    const { size: n, next } = this, W = Math.ceil(n / 32), table = new Uint8Array(n * n).fill(horizon);
    let lost = new Uint32Array(n * W), byChaser = new Uint32Array(n * W), spare = new Uint32Array(n * W);
    for (let i = 0; i < n; i++) { lost[i * W + (i >> 5)] |= 1 << (i & 31); table[i * n + i] = 0; }
    const gather = (from, to, and) => { // 行ごとに、次に行けるマスの行をまとめる
      for (let i = 0; i < n; i++) {
        const o = i * W;
        next[i].forEach((j, k) => {
          const q = j * W;
          if (!k) for (let w = 0; w < W; w++) to[o + w] = from[q + w];
          else if (and) for (let w = 0; w < W; w++) to[o + w] &= from[q + w];
          else for (let w = 0; w < W; w++) to[o + w] |= from[q + w];
        });
      }
    };
    for (let k = 1; k < horizon; k++) {
      transpose(lost, byChaser, n, W);
      for (let s = stepsAt(k); s > 0; s--) { gather(byChaser, spare, false); [byChaser, spare] = [spare, byChaser]; }
      transpose(byChaser, spare, n, W);
      const reach = spare; spare = new Uint32Array(n * W);
      gather(reach, spare, true);
      runner.forEach((r, i) => { if (r.out) spare.fill(0, i * W, i * W + W); });
      for (let i = 0; i < n; i++) for (let w = 0, o = i * W; w < W; w++) {
        let fresh = spare[o + w] & ~lost[o + w];
        lost[o + w] |= fresh;
        for (; fresh; fresh &= fresh - 1) table[i * n + w * 32 + 31 - Math.clz32(fresh & -fresh)] = k;
      }
      spare = reach;
    }
    return table;
  }

  /** 追う側が地図を歩き回るときに、マスの境目 (a から b) を通る割合。全部の区画のあいだを最短で歩くとして数える */
  #traffic() {
    const { at, size: n, next, nav } = this, flow = next.map((to) => new Float64Array(to.length));
    const stops = nav.areas.map((a) => this.cell[a.node]), isStop = new Uint8Array(n);
    for (const s of stops) isStop[s] = 1;
    let trips = 0;
    const from = new Int32Array(n), via = new Int32Array(n), load = new Float64Array(n), order = new Int32Array(n);
    for (const s of stops) {
      from.fill(-1); load.fill(0); from[s] = s;
      let end = 0; order[end++] = s;
      for (let h = 0; h < end; h++) next[order[h]].forEach((b, k) => { if (from[b] < 0) { from[b] = order[h]; via[b] = k; order[end++] = b; } });
      for (let h = end - 1; h > 0; h--) {
        const b = order[h];
        if (isStop[b]) { load[b]++; trips++; }
        flow[from[b]][via[b]] += load[b]; load[from[b]] += load[b];
      }
    }
    return flow.map((f) => f.map((v) => v / trips));
  }

  /** 待つ場所の危なさ。risk: 歩き回る追う側の画面に入る割合。trap: 袋小路になる割合 */
  #rate() {
    const { at, places, size: n, next, leave } = this, flow = this.#traffic();
    const sees = (a, b) => a.m === b.m && Math.abs(a.x - b.x) <= VIEW.x && Math.abs(a.y - b.y) <= VIEW.y;
    const from = at.map(() => []);
    next.forEach((to, a) => to.forEach((b, k) => { if (b < places && a !== b && flow[a][k]) from[b].push([a, flow[a][k]]); }));
    const byMap = Map.groupBy(at.keys(), (i) => at[i].m);
    this.risk = Float64Array.from(at, (r, i) => {
      let risk = 0;
      for (const c of byMap.get(r.m)) if (sees(r, at[c])) for (const [b, f] of from[c]) {
        if (b >= places || !sees(r, at[b])) risk += f;
      }
      return risk;
    });
    // 相手がマップに入ってきたとき (BGM で分かる)、外へ出る前に捕まる割合。入口ごとの通りやすさで平均し、相手がダッシュする場合としない場合を半々に見る
    const entries = new Map();
    next.forEach((to, a) => to.forEach((b, k) => { if (b < places && this.mapOf[a] !== this.mapOf[b] && flow[a][k]) { const m = this.mapOf[b]; if (!entries.has(m)) entries.set(m, []); entries.get(m).push([b, flow[a][k]]); } }));
    this.trap = Float64Array.from(at, (r, i) => {
      let sum = 0, bad = 0;
      for (const [c, f] of entries.get(r.m) ?? []) { sum += f; bad += f * ((leave.normal[i * n + c] < LONG) + (leave.dash[i * n + c] < LONG)) / 2; }
      return sum ? bad / sum : 1;
    });
  }

  /** 逃げる側が r、追う側が c (どちらも Nav の節) のとき、捕まるまでの手数 */
  turns(r, c, dashing) { return (dashing ? this.dash : this.normal)[this.cell[r] * this.size + this.cell[c]]; }
}
