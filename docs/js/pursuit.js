// 追いかけっこの表。両者が最善を尽くしたときに何手で捕まるかを、捕まった形から逆にたどって全部の組で求める。
// 表は 1 組 1 バイト。HORIZON なら、その手数のあいだは逃げ切れる。
import { SPEED } from "./rules.js";
import { CELL, PER_SECOND } from "./nav.js";
import { onScreen } from "./world.js";

/** 1 手の秒数。逃げる側がマスをひとつ進む時間 */
export const TURN = CELL / SPEED.normal;
export const HORIZON = 28; // 約 15 秒。ダッシュ 1 回分
const LONG = 60; // マップから出られるかを見る手数。約 32 秒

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
    this.#chain();
    const run = this.next.map((to) => ({ to })), dash = (k) => (k % 4 ? 2 : 1); // 4 手で 7 マス = 1.75 倍
    this.normal = this.#solve(run, () => 1);
    this.dash = this.#solve(run, dash);
    // 別のマップへ出られたら逃げ切り、とした表
    const out = this.next.map((to, i) => ({ to, out: to.some((j) => this.mapOf[j] !== this.mapOf[i]) }));
    this.leave = { normal: this.#solve(out, () => 1, LONG), dash: this.#solve(out, dash, LONG) };
    this.#rate();
  }

  /** マスのつながりを 1 手ずつに分ける。船やエレベーターは、乗っている手数だけ間にマスをはさむ */
  #chain() {
    const { nav } = this, { spots, spotOf, links } = nav, next = spots.map((_, i) => new Set([i])), done = new Set();
    this.mapOf = spots.map((s) => s.m);
    for (const nodes of nav.live) for (const n of nodes) {
      const a = spotOf[n];
      for (let i = 0; i < 8; i++) { const j = nav.beside[n * 8 + i]; if (j >= 0 && (nav.xOf[j] === nav.xOf[n] || nav.yOf[j] === nav.yOf[n])) next[a].add(spotOf[j]); }
      for (const l of links.get(n) ?? []) {
        const b = spotOf[l.to], turns = Math.max(1, Math.round(l.cost / PER_SECOND / TURN)), key = `${a} ${b} ${turns}`;
        if (done.has(key)) continue;
        done.add(key);
        let last = a;
        for (let k = 1; k < turns; k++) { next[last].add(next.length); last = next.length; next.push(new Set()); this.mapOf.push(spots[a].m); }
        next[last].add(b);
      }
    }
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
    const { size: n, next, nav } = this, flow = next.map((to) => new Float64Array(to.length));
    const stops = nav.areas.map((a) => a.spot), isStop = new Uint8Array(n);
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
    const { size: n, next, leave } = this, at = this.nav.spots, places = at.length, flow = this.#traffic();
    const sees = (a, b) => a.m === b.m && onScreen(this.nav.world.maps[a.m], a, b); // a の画面に b が入る
    const from = at.map(() => []);
    next.forEach((to, a) => to.forEach((b, k) => { if (b < places && a !== b && flow[a][k]) from[b].push([a, flow[a][k]]); }));
    const byMap = Map.groupBy(at.keys(), (i) => at[i].m);
    this.risk = Float64Array.from(at, (r, i) => {
      let risk = 0;
      for (const c of byMap.get(r.m)) if (sees(at[c], r)) for (const [b, f] of from[c]) {
        if (b >= places || !sees(at[b], r)) risk += f;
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

  /** 逃げる側がマス r、追う側がマス c にいるとき、捕まるまでの手数 */
  turns(r, c, dashing) { return (dashing ? this.dash : this.normal)[r * this.size + c]; }
}
