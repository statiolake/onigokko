// 追う側の作戦。知れることとできることは、bot.js の Bot が全部。
import { ITEMS, HEAD_START, HIDE, WARP_MIN_AGE } from "./rules.js";
import { FAR, PER_SECOND } from "./nav.js";
import { HORIZON, TURN } from "./pursuit.js";
import { DASH_GAIN, ITEM, far, seconds } from "./bot.js";
import { DIRS, onScreen } from "./world.js";

const PLACES = 300; // 相手の居場所の見当を、いくつの「もしも」で持つか
const TRAVEL = 90; // 相手が一度に移る遠さの見込み (秒)
const PATIENCE = 25; // 見つかるのがこれだけ遅れると、価値が e 分の 1 になる (秒)
const GLANCE = 20_000; // 全体マップを見る間隔
const SHARE = 0.12; // 仲間のほうが早く着く所へ、自分も行くことの価値
const LEAD = 8; // いったん向かった所は、仲間がこれだけ早く着けるようになるまで譲らない (秒)
const SHY = 0.25; // 隠れている見込みがこれより低いときに、ドローンを飛ばす
const REST = 0.5; // 向かった先にいなかったときの、続きの探しやすさを見込む割合
const STILL = 0.6; // 薄い相手がじっとしているときの、気付きにくさ
const BRACE = HEAD_START - 1_000; // 追う側が動きだすまでは、隠れても意味がない
const JUMPS = 0.4; // 同じマップに入られた相手が、ワープで逃げる見込み
const SURE = 0.9; // BGM が鳴っているあいだ、だれかがこのマップにいる見込みを、これより下げない
const DOUBT = 0.02; // 見当にない相手が鳴らしている見込み
const SLACK = 7_000; // 逆算した時刻より、これだけ早く隠れることがある
const LEAD_STEPS = 5; // すぐ近くの相手を追うとき、相手の進む先をどこまで見込むか (歩)。次に考えるまでに相手が進むぶんより長くとる
const HIDE_WHEN_LOST = 0.5; // 見失ったときに隠れている見込み

const late = (d) => Math.exp(-d / seconds(PATIENCE)); // 道のり d の先で見つけることの価値

/** 区画どうしの道のり。地図ごとに 1 度だけ作る */
class Roads {
  static #made = new WeakMap();
  static of(bot) {
    if (!Roads.#made.has(bot.nav)) Roads.#made.set(bot.nav, new Roads(bot));
    return Roads.#made.get(bot.nav);
  }
  constructor({ nav, pursuit }) {
    const { areas, spots } = nav, n = areas.length, near = areas.map(() => new Set());
    this.dist = areas.map((a) => nav.areaDistances(a.node)); // 区画 -> 全部の区画への距離
    spots.forEach(({ area }, s) => { if (area >= 0) for (const b of nav.around[s]) for (const c of spots[b].area < 0 ? nav.around[b] : [b]) if (spots[c].area >= 0 && spots[c].area !== area) near[area].add(spots[c].area); });
    this.after = this.dist.map((d) => Float64Array.from(nav.areaBase, (from, m) => late(d.subarray(from, nav.areaBase[m + 1]).reduce((a, b) => Math.min(a, b), FAR)))); // 区画 -> そのあと別のマップへ探しに行く価値
    // 行き先の区画 -> 区画 -> 次に通る区画
    const before = areas.map(() => []), cost = new Float64Array(n);
    near.forEach((to, a) => { for (const b of to) before[b].push(a); });
    this.next = areas.map((_, to) => {
      const next = new Int16Array(n).fill(to), queue = [to];
      cost.fill(Infinity); cost[to] = 0;
      for (const b of queue) for (const a of before[b]) { const d = cost[b] + this.dist[a][b]; if (d < cost[a]) { cost[a] = d; next[a] = b; queue.push(a); } }
      return next;
    });
    // 待つ場所としての良さ (秒)。見つかりにくく、袋小路でないほどよい
    this.open = nav.exitsOf.map((exits) => exits.filter((e) => e.kind === "warp").length >= 2);
    this.charm = new Float64Array(n).fill(-Infinity);
    spots.forEach(({ area }, s) => { if (area >= 0) this.charm[area] = Math.max(this.charm[area], -60 * Math.min(1, pursuit.risk[s] * 10) - 60 * pursuit.trap[s]); });
  }
}

/** 相手 1 人の居場所の見当。「もしも」の相手をたくさん歩かせ、見聞きしたことと食い違うものを捨てていく */
class Hunch {
  constructor(bot, id) {
    this.bot = bot; this.id = id; this.roads = Roads.of(bot);
    this.at = new Int16Array(PLACES); this.next = new Int16Array(PLACES); this.to = new Int16Array(PLACES); // いまの区画、次の区画、行き先
    this.due = new Float64Array(PLACES); // 次の区画に着く時刻
    this.hide = new Float64Array(PLACES).fill(-Infinity); // いつまで隠れているか
    this.habit = Uint8Array.from({ length: PLACES }, () => Math.floor(bot.random() * 4)); // 隠れ方の癖。0: 定時のスキャンにだけ合わせる、1: 使えるときはいつも、2: いつもだが、定時のスキャンに間に合わなくなるなら取っておく、3: 定時のスキャンに間に合うよう、逆算した時刻に
    this.mark = new Int16Array(PLACES); // 最後のスキャンに映ったはずのマップ。隠れていたら -1
    this.alive = new Int32Array(PLACES);
    this.pull = new Float64Array(PLACES); this.spot = new Int16Array(PLACES); this.end = new Float64Array(PLACES); // BGM を鳴らしている重み、そのときの区画、隠れが切れた時刻
    this.track = null;
    this.jumps = 0; // 目の前から扉を通らずに消えた回数
    this.seen = false; this.scan = bot.scans.get(id); this.nextScan = bot.nextScan; this.unread = false;
    const here = this.#here();
    this.#restart(() => here, 0, 0); // はじめは、すぐ隣から逃げだす
  }

  #here() { return this.#areaOf(this.bot.node); }
  #areaOf(node) {
    const { spots, spotOf, areaBase, areas } = this.bot.nav, { m, x, y, area } = spots[spotOf[node]];
    if (area >= 0) return area;
    let best = areaBase[m];
    for (let a = best; a < areaBase[m + 1]; a++) if (far(areas[a], { x, y }) < far(areas[best], { x, y })) best = a;
    return best;
  }

  /** i 番目が t に区画 a を出て、よさそうな所へ向かう。foe: 避けたい追う側の区画。leaving: 離れたいマップ。from: 少し前にいた区画。引き返す行き先は選びにくい */
  #leave(i, a, t, foe, leaving = -1, from = a) {
    const { bot, roads } = this, { areas } = bot.nav, own = roads.dist[a], threat = roads.dist[foe], past = roads.dist[from];
    let best = -Infinity, to = a;
    for (let k = 0; k < 6; k++) {
      const b = Math.floor(bot.random() * areas.length);
      if (own[b] > seconds(TRAVEL)) continue;
      const v = roads.charm[b] + Math.min(TRAVEL, threat[b] / PER_SECOND) - (threat[b] < own[b] ? 60 : 0) - (areas[b].m === leaving ? 60 : 0) - Math.min(60, (past[a] + own[b] - past[b]) / PER_SECOND * 30) + 30 * bot.random();
      if (v > best) { best = v; to = b; }
    }
    this.at[i] = a; this.to[i] = to; this.#head(i, t);
  }
  #head(i, t) {
    const a = this.at[i], b = this.next[i] = this.roads.next[this.to[i]][a];
    this.due[i] = a === this.to[i] ? Infinity : t + this.roads.dist[a][b] / PER_SECOND * (t < this.hide[i] ? 1333 : 1000);
  }

  /** ワープした相手が着いた区画を、くじで 1 つ */
  #landing() { const { nav, random } = this.bot; return this.#areaOf(nav.landing(this.refuge, random)); }

  /** 居場所が分かった所からやり直す。where: 区画を 1 つ返す */
  #restart(where, t, hiding, from) {
    const foe = this.#here();
    for (let i = 0; i < PLACES; i++) {
      if (!this.habit[i] && t > BRACE && t > this.hide[i] + HIDE.cool && this.bot.random() < hiding) this.hide[i] = t + HIDE.time;
      this.#leave(i, where(), t, foe, -1, from);
    }
  }

  /** exposure: 自分が最後にスキャンされた節。相手がワープしたなら、そのマップのどこかにいる */
  update(exposure, exposed) {
    const { bot } = this;
    const droned = exposed !== bot.exposed && bot.nextScan === this.nextScan && bot.opponents.length === 1;
    this.refuge = exposure !== null && bot.t - exposed > WARP_MIN_AGE + 500 ? bot.nav.mapOf[exposure] : -1; // 相手がいま、スキャナワープで飛べるマップ
    if (bot.visible.some((c) => c.id === this.id)) {
      if (!this.seen || bot.t > this.track.t + 2_000) this.track = { t: bot.t, last: this.seen ? this.track.area : undefined, area: this.#areaOf(bot.memory.get(this.id).node) };
      this.seen = true;
      this.#cycle();
      this.#watch(bot.memory.get(this.id).hidden);
      return;
    } // 見えているあいだは、見当は要らない
    const clue = bot.memory.get(this.id);
    if (this.seen) {
      this.seen = false;
      if (clue.warped) this.jumps++;
      const jumped = clue.warped && this.refuge >= 0, area = clue.node === undefined ? this.track.area : this.#areaOf(clue.node); // 見失ってすぐスキャンを読むと、手がかりはマップだけになる
      if (jumped) this.#restart(() => this.#landing(), clue.t, 0);
      else if (area >= 0) this.#restart(() => area, clue.t, clue.warped ? 0 : HIDE_WHEN_LOST, clue.warped ? undefined : this.track.last ?? this.track.area);
    }
    this.#walk();
    if (droned && this.refuge >= 0 && bot.t < this.cameAt + 4_000) for (let i = 0; i < PLACES; i++) if (bot.random() < 0.85) this.#leave(i, this.#landing(), bot.t, this.#here()); // 入ったとたんにドローンが来た。いま飛んだ相手が、次の逃げ道を用意している
    this.#sift(clue);
  }

  /** 同じマップに、隠れずにいる見込み */
  near() {
    const { at, hide } = this, { t, m, nav } = this.bot;
    return at.reduce((n, a, i) => n + (nav.areas[a].m === m && t >= hide[i]), 0) / at.length;
  }

  /** この相手が BGM を鳴らしている見込み。隠れが切れたか、見当の外にいたことも考える。fresh: いま鳴りだした */
  suspect(fresh) {
    const { bot, at, hide, pull, spot, end } = this, { t, m, nav, random } = bot, { areas, areaBase } = nav, { dist } = this.roads, unseen = [];
    for (let a = areaBase[m]; a < areaBase[m + 1]; a++) if (!bot.sees(areas[a])) unseen.push(a);
    let sum = 0;
    for (let i = 0; i < PLACES; i++) {
      const a = at[i];
      pull[i] = 0; spot[i] = a; end[i] = hide[i];
      if (areas[a].m === m) {
        if (t >= hide[i]) pull[i] = 1;
        else if (!bot.sees(areas[a])) { pull[i] = 0.3; end[i] = fresh ? t : t - HIDE.cool * random(); }
      } else if (unseen.length) {
        for (const b of unseen) if (dist[a][b] < dist[a][spot[i]] || spot[i] === a) spot[i] = b;
        pull[i] = DOUBT; end[i] = Math.min(t, hide[i]);
      }
      sum += pull[i];
    }
    return sum / PLACES;
  }

  /** 「もしも」のうち share を、BGM を鳴らしている所へ移す */
  summon(share) {
    const { at, to, hide, habit, mark, pull, spot, end } = this, { t, random } = this.bot;
    const total = pull.reduce((a, b) => a + b, 0), slots = [];
    for (let i = 0; i < PLACES; i++) if (pull[i] < 1) slots.push(i);
    const count = Math.min(PLACES, Math.ceil(share * PLACES)) - (PLACES - slots.length);
    if (!total || count <= 0) return;
    // 重みの累積を等間隔に区切って写す。選び終わるまで元の見当は書き換えない
    const copies = [], step = total / count;
    let j = 0, sum = pull[0], draw = random() * step;
    for (let k = 0; k < count; k++, draw += step) {
      while (sum <= draw && j < PLACES - 1) sum += pull[++j];
      copies.push([spot[j], at[j] === spot[j] ? to[j] : -1, end[j], habit[j], mark[j]]);
    }
    for (const [a, goal, until, h, last] of copies) {
      const k = Math.floor(random() * slots.length), i = slots[k];
      slots[k] = slots[slots.length - 1]; slots.pop();
      hide[i] = until; habit[i] = h; mark[i] = last; at[i] = a;
      if (goal >= 0) { to[i] = goal; this.#head(i, t); }
      else this.#leave(i, a, t, this.#here());
    }
  }

  /** 隠れられるのは 30 秒、そのあと 20 秒は隠れられない */
  #cycle() {
    const { hide, habit } = this, { t, nextScan } = this.bot, wait = nextScan - t;
    if (t <= BRACE) return;
    const cycle = HIDE.time + HIDE.cool, scan = wait < 600, early = wait > cycle, timed = early && (t < HEAD_START + 1_000 || wait % cycle < SLACK);
    const now = [scan, scan || early || wait < HIDE.time, scan || early, scan || timed]; // 癖ごとに、使えるなら隠れるか
    for (let i = 0; i < PLACES; i++) if (now[habit[i]] && t > hide[i] + HIDE.cool) hide[i] = t + HIDE.time;
  }

  /** 見えている相手が隠れているかどうかで、隠れる周期を絞る */
  #watch(hidden) {
    const { alive, hide, habit } = this, { t, random } = this.bot;
    let n = 0;
    for (let i = 0; i < PLACES; i++) if (t < hide[i] === hidden) alive[n++] = i;
    for (let i = 0; i < PLACES; i++) {
      if (t < hide[i] === hidden) continue;
      if (n) { const j = alive[Math.floor(random() * n)]; hide[i] = hide[j]; habit[i] = habit[j]; }
      else hide[i] = hidden ? t + HIDE.time * random() : t - HIDE.cool * random();
    }
  }

  #walk() {
    const { bot, at, next, due, hide, mark } = this, { t } = bot, { areas } = bot.nav;
    for (let i = 0; i < PLACES; i++) while (due[i] <= t) { at[i] = next[i]; this.#head(i, due[i]); }
    if (bot.nextScan !== this.nextScan) {
      this.nextScan = bot.nextScan; this.unread = false;
    }
    this.#cycle();
    if (bot.unread && !this.unread) for (let i = 0; i < PLACES; i++) mark[i] = t < hide[i] ? -1 : areas[at[i]].m;
    this.unread = bot.unread;
  }

  /** 見聞きしたことと食い違う「もしも」を捨て、残ったもので埋める */
  #sift(clue) {
    const { bot, at, hide, mark, alive } = this, { t, m, x, y } = bot, { areas } = bot.nav;
    const scan = bot.scans.get(this.id), shown = scan === this.scan ? null : scan.m ?? -1;
    this.scan = scan;
    const arrow = clue?.pointed && clue.t === t ? Math.atan2(clue.y - y, clue.x - x) : null;
    if (this.m !== m) { this.m = m; this.cameAt = t; this.met = false; this.rang = false; }
    if (this.rang && !bot.alarm) this.#react((i) => t >= hide[i]); // BGM が急にやんだ
    else if (!this.met && t > this.cameAt + 700) { this.met = true; this.#react((i) => t < hide[i]); } // 隠れたままでも、相手には BGM が聞こえる
    this.rang = bot.alarm;
    let n = 0;
    for (let i = 0; i < PLACES; i++) {
      const a = areas[at[i]], here = a.m === m, faint = t < hide[i];
      if (here && !faint && !bot.alarm) continue; // BGM
      if (here) {
        if (faint ? far(a, bot) < bot.level.notice * STILL : bot.sees(a)) continue;
        if (arrow !== null && Math.cos(Math.atan2(a.y - y, a.x - x) - arrow) < 0.9) continue;
      }
      if (shown !== null && mark[i] !== shown) continue;
      alive[n++] = i;
    }
    if (n < PLACES) this.#refill(n, shown ?? -1, shown === null ? null : shown < 0);
    if (shown !== null && shown >= 0) for (let i = 0, foe = this.#here(); i < PLACES; i++) if (this.refuge < 0 || bot.random() < 0.5) this.#leave(i, at[i], t, foe, shown); // 居場所を知られたら移る
  }

  /** 同じマップに入られた相手は、ワープで逃げるか、隠れる */
  #react(which) {
    const { bot, at, hide, refuge } = this, { t, m, nav, random } = bot, foe = this.#here();
    for (let i = 0; i < PLACES; i++) {
      if (nav.areas[at[i]].m !== m || !which(i)) continue;
      if (refuge >= 0 && refuge !== m && random() < JUMPS) this.#leave(i, this.#landing(), t, foe);
      else if (t > BRACE && t > hide[i] + HIDE.cool) hide[i] = t + HIDE.time;
    }
  }

  /** within: いるはずのマップ。分からなければ -1。hidden: 隠れているか。分からなければ null */
  #refill(n, within, hidden) {
    const { bot, at, to, next, due, hide, habit, mark, alive } = this, { t, nav, random } = bot, foe = this.#here();
    const from = within < 0 ? 0 : nav.areaBase[within], size = (within < 0 ? nav.areas.length : nav.areaBase[within + 1]) - from;
    for (let i = 0, k = 0; i < PLACES; i++) {
      if (k < n && alive[k] === i) { k++; continue; }
      if (n > 3) {
        const j = alive[Math.floor(random() * n)];
        at[i] = at[j]; to[i] = to[j]; next[i] = next[j]; due[i] = due[j]; hide[i] = hide[j]; habit[i] = habit[j]; mark[i] = mark[j];
        if (random() < 0.1) this.#leave(i, at[i], t, foe);
      } else { // 見当が外れた。長く見ていない所のどこか
        let a = from + Math.floor(random() * size);
        for (let c = 0; c < 4; c++) { const b = from + Math.floor(random() * size); if (bot.searched[b] < bot.searched[a]) a = b; }
        at[i] = to[i] = next[i] = a; due[i] = Infinity; mark[i] = nav.areas[a].m;
        if (hidden !== null && t < hide[i] !== hidden) hide[i] = hidden ? t + HIDE.time * random() : t - HIDE.cool * random();
      }
    }
  }
}

/** 隠れ始めは1秒刻み、次に隠れるまでの待ち時間は短いほど細かく見積もる。 */
class Rhythm {
  cycle = HIDE.time + HIDE.cool;
  delays = [0, 2, 5, 8, 12];
  odds = this.delays.flatMap(() => Array.from({ length: this.cycle / 1_000 }, (_, i) => i * 1_000 <= HIDE.cool ? 1 : 0.1));
  last = -Infinity;

  watch(bot, scan) {
    if (scan && scan !== this.scan) {
      this.scan = scan;
      this.#learn(scan.t, scan.m === null);
    }
    // BGM が静かなだけでは別のマップにいるかもしれない。
    if (!bot.alarm && !bot.visible.length) return;
    const hidden = !bot.alarm;
    if (hidden === this.hidden && bot.t - this.last < 2_000) return;
    this.last = bot.t;
    this.hidden = hidden;
    this.#learn(bot.t, hidden);
  }

  #phase(t, i) {
    const n = this.cycle / 1_000, period = this.cycle + this.delays[Math.floor(i / n)] * 1_000;
    return (t - HEAD_START + period - i % n * 1_000) % period;
  }

  #learn(t, hidden) {
    if (t < HEAD_START) return;
    let peak = 0;
    for (let i = 0; i < this.odds.length; i++) {
      if ((this.#phase(t, i) < HIDE.time) !== hidden) this.odds[i] *= 0.1;
      peak = Math.max(peak, this.odds[i]);
    }
    // 次に隠れるのが遅れる場合もあるので、外れた候補も少し残す。
    for (let i = 0; i < this.odds.length; i++) this.odds[i] = Math.max(0.01, this.odds[i] / peak);
  }

  ready(t) {
    let total = 0, open = 0;
    for (let i = 0; i < this.odds.length; i++) {
      total += this.odds[i];
      if (this.#phase(t, i) >= HIDE.time) open += this.odds[i];
    }
    return open >= total * 0.7;
  }
}

export class Chaser {
  constructor(bot) {
    this.bot = bot;
    this.port = bot.level.sharp && !bot.running ? undefined : null; // 開幕の行き先。未定なら undefined、終了後は null
    this.goal = null; // 探しに向かっている区画
    this.planAt = -Infinity;
    this.mind = bot.mind ??= { hunches: new Map(), exposed: bot.exposed, exposure: null, droneAt: -Infinity, mapAt: -Infinity }; // 強制移動しても忘れないこと
    this.mass = new Float64Array(bot.nav.areas.length); // 区画ごとの見当の数。veil は、着くころに隠れているもの
    this.veil = new Float64Array(bot.nav.areas.length);
    this.near = new Uint16Array(bot.nav.areas.length);
  }

  think() {
    const { bot } = this;
    this.#recall();
    // 最初の定時スキャンまでは、自分がスキャンされた場所に戻ってワープを待つ
    if (this.guard && bot.t < this.guard.until && bot.m === this.guard.m && !bot.alarm && !bot.visible.length) {
      if (bot.spot !== this.guard.spot) bot.go(this.guard.spot);
      bot.plan = "ワープを待ち伏せ";
      return;
    }

    if (this.#opening()) return;
    if (bot.unread && !bot.visible.length && bot.running) return this.#read();
    if (bot.running && this.#items()) return;
    if (this.#glance()) return;
    if (!bot.stuck) this.#chase();
  }

  /** 最初のハイディングが再び使えるまで、遠くへ逃げる相手の通り道を分担する */
  #opening() {
    const { bot } = this;
    if (this.port === null || !bot.running) return false;
    // 薄い姿が壁越しに見えても、道のりが長ければ船着き場への先回りを続ける
    const chase = bot.visible.some((q) => !q.hidden || bot.nav.dist(bot.node, q.spot) < seconds(3));
    if (chase || bot.t > HEAD_START + HIDE.time + HIDE.cool || bot.m === this.port) {
      this.port = null;
      return false;
    }
    if (this.port === undefined) {
      // 仲間とは番号順に北と島へ分かれる。単独なら最後に相手を見た側へ
      const rank = [...bot.friends.keys()].filter((id) => id < bot.id).length;
      const last = bot.memory.get(bot.opponents[0]);
      const east = bot.friends.size ? rank % 2 === 1 : last?.m === bot.m && last.x > bot.x;
      this.port = east ? 19 : 17;
      this.sentry = rank >= 2; // 両方の道に先頭がいるとき、後続はスキャンされたら待ち伏せに回る
    }
    if (this.sentry && bot.exposed >= HEAD_START) {
      this.guard = { m: bot.m, spot: bot.spot, until: bot.nextScan };
      this.port = null;
      bot.go();
      return true;
    }
    if (bot.alarm && !this.#canFlee()) bot.use(ITEM.acid); // 相手が隠れる前に足を止める
    if (!bot.moving) {
      const { areas, areaBase } = bot.nav;
      const middle = Math.floor((areaBase[this.port] + areaBase[this.port + 1]) / 2);
      bot.go(areas[middle].spot);
      bot.plan = "船で先を急ぐ";
    }
    this.#dash();
    return true;
  }

  /** ときどき全体マップを開き、仲間の居場所を見る */
  #glance() {
    const { bot, mind } = this;
    if (!bot.level.sharp || !bot.running || bot.visible.length || bot.alarm || bot.t < mind.mapAt + GLANCE || !bot.friends.size) return false;
    return this.#read();
  }

  // スキャンを読んだときにも仲間の位置は更新される。
  #read() {
    if (!this.bot.readMap()) return false;
    this.mind.mapAt = this.bot.t;
    return true;
  }

  #recall() {
    const { bot, mind } = this, { hunches } = mind, foes = bot.opponents;
    for (const id of foes) if (!hunches.has(id)) hunches.set(id, new Hunch(bot, id));
    for (const id of hunches.keys()) if (!foes.includes(id)) hunches.delete(id);
    for (const h of hunches.values()) h.update(mind.exposure, mind.exposed);
    if (bot.level.sharp && bot.running && !bot.friends.size && foes.length === 1) {
      (mind.rhythm ??= new Rhythm()).watch(bot, bot.scans.get(foes[0]));
    }
    this.#listen();
    if (bot.exposed !== mind.exposed) { mind.exposed = bot.exposed; mind.exposure = bot.node; }
  }

  /** BGM が鳴っているのに姿が見えなければ、だれかがこのマップにいる。だれなのかは、全員の見当を比べて決める */
  #listen() {
    const { bot, mind } = this, fresh = bot.alarm && mind.quiet === bot.m, some = (list) => 1 - list.reduce((p, v) => p * (1 - v), 1);
    mind.quiet = bot.alarm ? null : bot.m;
    if (!bot.alarm || bot.visible.some((c) => !c.hidden)) return;
    const list = [...mind.hunches.values()].filter((h) => !bot.visible.some((c) => c.id === h.id));
    if (some(list.map((h) => h.near())) >= SURE) return;
    const doubts = list.map((h) => h.suspect(fresh)), any = some(doubts);
    if (!any) return;
    list.forEach((h, i) => h.summon(doubts[i] / any));
  }

  /** 一対一で、相手がワープで別のマップへ逃げられそうなら、足止めを取っておく。 */
  #canFlee() {
    const { bot, mind } = this;
    if (!bot.level.sharp || bot.friends.size || mind.hunches.size !== 1) return false;
    const [foe] = mind.hunches.values();
    return foe.jumps < ITEMS[ITEM.warp].count && mind.exposure !== null && bot.nav.mapOf[mind.exposure] !== bot.m && bot.t - bot.exposed > WARP_MIN_AGE;
  }

  #items() {
    const { bot, mind } = this, { t, level } = bot, prey = bot.visible[0];
    if (prey) {
      if (prey.hidden || t < prey.frozenUntil) return false;
      const gap = far(bot, prey);
      return !this.#canFlee() && gap > 8 && gap < (level.sharp ? 55 : 40) && bot.use(ITEM.acid);
    }
    const about = bot.opponents.map((id) => {
      const scan = bot.scans.get(id), clue = bot.memory.get(id);
      return { id, scan, age: scan ? t - scan.t : Infinity, stale: clue ? t - clue.t : Infinity };
    });
    // 飛び先もドローンの相手もくじ。有力な候補が一つでもあれば試す
    // 残数が減らなければ、その時点で使えたはずの記録はもう当てにしない。
    if (this.warpCount === bot.items[ITEM.warp]) {
      this.failedAt = t;
      this.warpCount = null;
    }
    const jumps = about.filter(({ scan, age }) => scan && scan.m !== null && age > WARP_MIN_AGE + 1_000 && (this.failedAt === undefined || scan.t + WARP_MIN_AGE > this.failedAt));
    const farAway = jumps.some(({ scan, age, stale }) => stale >= age - 3_000 && scan.m !== bot.m && this.#to(scan.m) > seconds(8));
    if (!bot.alarm && farAway) {
      if (!bot.use(ITEM.warp)) return false;
      this.warpCount = bot.items[ITEM.warp];
      return true;
    }
    if (!level.sharp) return about.every((a) => a.stale > 12_000) && bot.use(ITEM.drone);
    if (bot.alarm) return !bot.pointing && bot.use(ITEM.pointer);
    // 残りのドローンを、残り時間に割り振る
    const left = bot.limit ? HEAD_START + bot.limit - t : 600_000, pace = left / (bot.items[ITEM.drone] + 1) * (bot.opponents.length > 1 && bot.items[ITEM.drone] <= 3 ? 0.7 : 0.3);
    if (t - mind.droneAt < pace || bot.nextScan - t < 8_000) return false;
    const useful = about.some(({ id, scan, age, stale }) => stale > 10_000 && (age > WARP_MIN_AGE + 2_000 || scan.m === null) && (this.#shy(id) < SHY || mind.droneAt < 0));
    if (!useful || (mind.rhythm && !mind.rhythm.ready(t)) || !bot.use(ITEM.drone)) return false;
    mind.droneAt = t;
    return true;
  }

  /** 相手がいま隠れている見込み */
  #shy(id) { return this.mind.hunches.get(id).hide.reduce((n, until) => n + (this.bot.t < until), 0) / PLACES; }

  /** マップ m のいちばん近い区画までの距離 */
  #to(m) {
    const { nav, node } = this.bot, d = nav.areaDistances(node);
    return d.subarray(nav.areaBase[m], nav.areaBase[m + 1]).reduce((a, b) => Math.min(a, b), FAR);
  }

  #chase() {
    const prey = this.bot.visible[0];
    if (prey) {
      this.sighting = !prey.mv ? prey : null;
      this.#hound(prey);
      return;
    }
    // 止まっていた相手が回り道で視界から外れたら、最後に見た場所を確かめる。
    const seen = this.sighting, bot = this.bot;
    if (seen && bot.t - seen.t < 15_000 && bot.opponents.includes(seen.id) && !bot.sees(seen) && !bot.memory.get(seen.id)?.warped) {
      bot.go(seen.spot);
      bot.plan = "見失った場所へ";
      return;
    }
    this.sighting = null;
    this.#hunt();
  }

  /** 見えている相手を追う。どう逃げても早く捕まる場所があれば先回りし、なければまっすぐ詰める */
  #hound(prey) {
    const { bot } = this, { nav, node, pursuit } = bot, dash = bot.dashing || bot.t >= bot.dashReady, turn = seconds(TURN) * (dash ? DASH_GAIN : 1);
    this.goal = null;
    const ahead = this.#ahead(prey);
    const gap = nav.dist(node, prey.spot);
    let best = pursuit.turns(prey.spot, bot.spot, dash), goal = null;
    if (best < HORIZON) for (const a of nav.around[bot.spot]) for (const s of nav.around[a]) {
      if (nav.spots[s].door) continue;
      const d = nav.dist(node, s);
      if (d < turn || d > turn * 2) continue;
      const total = d / turn + pursuit.turns(prey.spot, s, dash);
      if (total < best) { best = total; goal = s; }
    }
    bot.plan = goal === null ? "まっすぐ追う" : "先回りする";
    if (goal !== null) bot.go(goal);
    else if (gap > seconds(2) || !bot.approach(ahead)) bot.go(prey.spot);
    if (gap > seconds(0.5) && gap < seconds(10)) this.#dash();
  }

  /** 相手が同じ向きに進み続けたときに着く節。いまいる所を目指すと、着いたあと次に考えるまで足が止まり、追いつけない */
  #ahead(prey) {
    const { nav } = this.bot, last = this.prey;
    this.prey = prey;
    if (!prey.mv || last?.id !== prey.id || last.m !== prey.m || prey.t - last.t > 600) return prey.node;
    const dx = prey.x - last.x, dy = prey.y - last.y, along = ([x, y]) => (x * dx + y * dy) / Math.hypot(x, y);
    if (!dx && !dy) return prey.node;
    const way = Object.values(DIRS).reduce((best, d, i, all) => (along(d) > along(all[best]) ? i : best), 0);
    let node = prey.node;
    for (let k = 0; k < LEAD_STEPS; k++) {
      const next = nav.beside[node * 8 + way];
      if (next < 0 || nav.isDoor[next]) break;
      node = next;
    }
    return node;
  }

  #dash() { if (this.bot.t >= this.bot.dashReady) this.bot.skill(); }

  /** 見えない相手を探す。居場所の見当のうち、早く確かめられて、続きも探しやすい所へ向かう */
  #hunt() {
    const { bot, near } = this, { t, nav } = bot;
    const here = this.goal !== null && nav.dist(bot.node, nav.areas[this.goal].spot) < seconds(0.5); // 立ち止まらないよう、着く前に次を決める
    if (bot.moving && this.goal !== null && !here && t < this.planAt + 1_000 && bot.alarm === this.alarmed) return;
    this.planAt = t; this.alarmed = bot.alarm;
    nav.areaDistances(bot.node, near);
    this.goal = this.#outlook(bot.m, near, here ? null : this.goal).goal;
    bot.plan = "探す";
    if (this.goal === null) return;
    bot.go(nav.areas[this.goal].spot);
    if (bot.level.sharp && near[this.goal] > seconds(2) && (near[this.goal] < seconds(12) || !bot.opponents.some((id) => { const s = bot.scans.get(id); return s && s.m !== null && t - s.t < WARP_MIN_AGE + 2_000; }))) this.#dash();
  }

  /** マップ m の、全部の区画への距離が near の所から探すときの、いちばん良い行き先と価値。keep: 迷わないよう、はっきり良くなるまで変えない行き先 */
  #outlook(m, near, keep = null) {
    const { bot, mass, veil } = this, { t, nav } = bot, { areas, areaBase } = nav, { dist, after, open } = Roads.of(bot), byMap = new Float64Array(areaBase.length), all = new Float64Array(areaBase.length), found = []; // マップごとの見当の数。all は隠れているものも含む
    mass.fill(0); veil.fill(0);
    for (const h of this.mind.hunches.values()) for (let i = 0; i < PLACES; i++) {
      const to = h.to[i], a = h.due[i] === Infinity || h.due[i] + dist[h.next[i]][to] / PER_SECOND * 1000 < t + near[to] / PER_SECOND * 1000 ? to : h.at[i]; // 着くころには、相手も着いている
      if (!mass[a] && !veil[a]) found.push(a);
      const weight = bot.friends.size && open[areas[a].m] ? 3 : 1;
      all[areas[a].m] += weight;
      if (t + near[a] / PER_SECOND * 1000 < h.hide[i]) veil[a] += weight; else { mass[a] += weight; byMap[areas[a].m] += weight; } // 隠れている相手は、入っただけでは分からない
    }
    const mates = [...bot.friends.values()].filter((f) => t - f.t < GLANCE * 2).map((f) => dist[nav.spots[f.spot].area]).filter((d) => d !== undefined);
    const inMap = byMap.reduce((lists) => (lists.push([]), lists), []);
    for (const a of found) inMap[areas[a].m].push(a);
    const value = (g, slack = 0) => {
      const at = areas[g].m, w = after[g];
      let sum = 0;
      if (at !== m) sum = byMap[at]; // 別のマップは、入れば BGM でいるかどうかが分かる
      for (const a of inMap[at]) sum += (at === m && onScreen(nav.world.maps[at], areas[g], areas[a], bot.level.sight) ? mass[a] : 0) + (veil[a] && far(areas[a], areas[g]) < bot.level.notice ? veil[a] : 0);
      let next = 0; // いなかったときの、次の行き先
      for (let k = 0; k < byMap.length; k++) if (k !== at) next = Math.max(next, byMap[k] * w[k]);
      return (sum + REST * next) * late(near[g]) * (mates.some((d) => d[g] + slack < near[g]) ? SHARE : 1);
    };
    const most = REST * byMap.reduce((a, b) => Math.max(a, b));
    let goal = keep, best = keep === null ? 0 : value(keep, seconds(LEAD)) * 1.8;

    for (const g of found) {
      if (bot.alarm && areas[g].m !== m) continue; // 鳴っている間は新しい行き先をこのマップから選ぶ
      if (near[g] === FAR || near[g] < seconds(0.5) || (all[areas[g].m] + most) * late(near[g]) <= best) continue; // どう見ても、いまの一番に届かない
      const v = value(g);
      if (v > best) { best = v; goal = g; }
    }
    return { goal, value: best };
  }
}
