// 逃げる側の作戦。知れることとできることは、bot.js の Bot が全部。
import { HEAD_START, HIDE, SPEED, WARP_MIN_AGE } from "./rules.js";
import { FAR, PER_SECOND } from "./nav.js";
import { HORIZON, TURN } from "./pursuit.js";
import { DASH_GAIN, ITEM, far, seconds } from "./bot.js";

// 待つ場所の選び方。どれも、相手からの遠さ何秒ぶんに数えるか
const TRAVEL = 90; // これより遠くへは一度に移らない。遠さもここまでしか数えない
const TRAFFIC_COST = 60; // 追う側がよく通る所
const TRAP_COST = 20; // 見つかる前にマップの外へ出られない所
const VARIETY = 30; // いちばん良い所からこの差までは同じくらい良いとみなし、読まれないよう無作為に選ぶ
const DOORSTEP_COST = 60; // 出てきた相手に、気付く間もなく触られる所
const DOORSTEP = 5; // 出入口からこれより近い所 (秒)
const OLD = 60; // 追う側の居場所の手がかりを、道を選ぶのに使う長さ (秒)
const CALM = 10; // 追う側がこれより近いあいだは、急がないメニューを開かない (秒)
const REFUGE = 3; // ワープで逃げ込む先は、これより遠いこと (秒)
const FLEE = 14; // 追われているときに考える逃げ先の遠さ (秒)

const doorsteps = new WeakMap(); // 地図 -> マスごとの、いちばん近い出入口から来る相手までの距離
const doorstepOf = (nav) => {
  if (!doorsteps.has(nav)) doorsteps.set(nav, Uint16Array.from(nav.spots, ({ m }, s) => nav.exits.reduce((a, e) => (nav.mapOf[e.to] === m ? Math.min(a, e.beyond[s]) : a), FAR)));
  return doorsteps.get(nav);
};

export class Runner {
  constructor(bot) {
    this.bot = bot;
    this.settled = false; // 待つ場所を選んだ
    this.safe = false; // 追う側が来ても、ワープで逃げられる
    this.fled = null; // 逃げ込もうとしているマス
    this.known = bot.t; // ここまでの「居場所を知られた」には、もう応じた
    this.doorstep = doorstepOf(bot.nav);
    const n = bot.nav.spots.length;
    this.own = new Uint16Array(n); this.threat = new Uint16Array(n); this.one = new Uint16Array(n);
    this.open = new Int32Array(n); this.mark = new Int32Array(n); this.stamp = 0;
  }

  think() {
    const { bot } = this;
    if (bot.running && this.#items()) return;
    if (!bot.stuck) this.#run();
  }

  /** 追う側が 30 秒前にいた所へ飛ぶワープを、いつでも使える逃げ道として用意しておき、追う側が来たら使う */
  #items() {
    const { bot } = this, { t, level } = bot, enemy = bot.visible[0], gap = enemy ? far(bot, enemy) : Infinity;
    if (!level.sharp) return gap < 14 && bot.use(ITEM.acid, enemy.id);
    const calm = this.#calm();
    if (calm && bot.unread) return bot.readScans();
    const id = (enemy ?? bot.latest)?.id ?? bot.opponents[0], scan = bot.scans.get(id), age = scan ? t - scan.t : Infinity;
    const awake = !enemy || t >= enemy.frozenUntil, refuge = this.#refuge(scan);
    this.safe = refuge && !bot.unread && age > WARP_MIN_AGE + 500 && bot.items[ITEM.warp] > 0; // 追う側が来るころには、ワープで逃げられる
    if (bot.alarm && awake && this.safe && bot.nextScan - t > 1_000 && bot.use(ITEM.warp, id)) return true;
    if (enemy) return awake && gap < (enemy.dashing ? 22 : 13) && bot.use(ITEM.acid, id);
    const clue = bot.latest;
    if (bot.alarm) return !(clue?.node !== undefined && t - clue.t < 3_000) && !bot.pointing && bot.use(ITEM.pointer, id);
    return calm && !refuge && (!scan || age > WARP_MIN_AGE) && bot.items[ITEM.warp] > 0 && bot.nextScan - t > WARP_MIN_AGE + 10_000 && bot.use(ITEM.drone, id);
  }

  /** 足を止めてメニューを開いても、追う側が届かない */
  #calm() {
    const { bot } = this;
    return !bot.alarm && this.#recent(8_000).every((c) => bot.nav.dist(c.node, bot.spot) > seconds(CALM));
  }

  /** スキャンした場所が、逃げ込む先になるだけ、ここから離れている */
  #refuge(scan) {
    const { nav, node } = this.bot;
    return !!scan && scan.m !== null && nav.areaDistances(node).subarray(nav.areaBase[scan.m], nav.areaBase[scan.m + 1]).reduce((a, b) => Math.min(a, b), FAR) > seconds(REFUGE);
  }

  #run() {
    const { bot } = this, { t, nav, pursuit, node } = bot;
    const exposed = bot.exposed > this.known; // 居場所を知られたら、すぐ移る
    this.known = t;
    const threats = t < HEAD_START ? [] : this.#recent(8_000); // 追う側が動きだすまでは、落ち着いて遠くを選ぶ
    if (!threats.length) {
      if (bot.level.sharp && t > HEAD_START - bot.level.think * 2) this.#hide(); // ドローンはいつ来るか分からないので、使えるときは使っておく
      this.fled = null;
      if (!exposed && (bot.moving || this.settled)) return; // 居場所を知られるか、相手が来るまで動かない
      this.settled = this.#retreat(exposed ? bot.m : null, exposed && this.safe);
      return;
    }
    this.settled = false;
    const { visible } = bot, { own, threat } = this;
    const haste = visible.some((q) => q.dashing) ? DASH_GAIN : 1, dash = visible.some((q) => bot.canDash(q));
    // 相手が全員止まっているあいだは、見えなくなっても、そのぶん先に動ける
    const frozen = threats.reduce((a, c) => Math.min(a, Math.max(0, (c.frozenUntil ?? 0) - t)), Infinity) / 1000;
    nav.distances(node, own);
    this.#threats(threats, seconds(frozen) * haste);
    const age = (t - threats.reduce((a, c) => Math.max(a, c.t), 0)) / 1000;
    // 薄くなっても近ければ見え、足は遅くなる。視界を切り、相手が来るまでに気付かれない所まで離れられるときだけ隠れる
    if (!visible.length && threat[bot.spot] / haste > seconds(age)) this.#hide();
    const pace = bot.hidden ? SPEED.hide / SPEED.normal : 1, count = this.#race(0.95 * pace / haste, seconds(FLEE));

    // 先回りされずに着ける場所ごとに、着いたときに相手がいる所を見積もり、そこから両者が最善を尽くして何秒もつかを比べる
    const rest = (s) => (Math.min(threat[s], seconds(40)) / haste - own[s] * 0.4) / PER_SECOND, most = HORIZON * TURN * 2;
    const score = (s) => {
      const walked = own[s] / pace * haste; // 着くまでに相手が進む距離 (遅れを含む)
      let c = s;
      while (threat[c] > walked) {
        let nearer = c;
        for (const b of nav.before[c]) if (threat[b] < threat[nearer]) nearer = b;
        if (nearer === c) break;
        c = nearer;
      }
      return Math.min(HORIZON, own[s] / seconds(TURN) + pursuit.turns(s, c, dash)) * TURN * 2 + rest(s);
    };
    let goal = null, best = -Infinity;
    for (let i = 0; i < count; i++) {
      const s = this.open[i];
      if (most + rest(s) <= best || nav.spots[s].door || s === bot.spot) continue; // どんなに長くもっても、いまの一番に届かない
      const v = score(s);
      if (v > best) { best = v; goal = s; }
    }
    if (goal === null) return this.#cornered(threats);
    // 似たような行き先のあいだで迷わないよう、はっきり良くなるまで変えない。着いた所には留まらない
    if (this.fled !== null && this.fled !== bot.spot && this.mark[this.fled] === this.stamp && best - score(this.fled) < 1) goal = this.fled;
    this.fled = goal;
    bot.plan = "逃げる";
    bot.go(...this.#trace(goal));
  }

  /** 相手のだれかが各マスに着くまでの距離 */
  #threats(clues, delay = 0) {
    const { threat, one, bot } = this;
    threat.fill(FAR);
    for (const c of clues) { this.#reach(c, one); for (let i = 0; i < threat.length; i++) if (one[i] < threat[i]) threat[i] = one[i]; }
    if (delay) for (let i = 0; i < threat.length; i++) threat[i] = Math.min(FAR, threat[i] + delay);
  }

  /** 手がかりから全部のマスへの距離。マップしか分からなければ、その出口から測る */
  #reach({ node, m }, out) {
    const { nav } = this.bot;
    if (node !== undefined) return nav.distances(node, out);
    out.fill(FAR).fill(0, nav.spotBase[m], nav.spotBase[m + 1]);
    for (const { cost, beyond } of nav.exitsOf[m]) for (let s = 0; s < out.length; s++) out[s] = Math.min(out[s], cost + beyond[s]);
  }

  /** 相手に先回りされずに行けるマスを open に並べ、数を返す */
  #race(edge, limit) {
    const { own, threat, open, mark, bot } = this, { around, spots } = bot.nav, stamp = ++this.stamp;
    let count = 0;
    mark[bot.spot] = stamp; open[count++] = bot.spot;
    for (let i = 0; i < count; i++) for (const s of around[open[i]]) {
      if (mark[s] === stamp || own[s] > limit || own[s] >= threat[s] * edge) continue;
      mark[s] = stamp; open[count++] = s;
    }
    return count;
  }

  /** race で通れたマスだけをたどる、goal までの道 */
  #trace(goal) {
    const { own, mark, stamp, bot } = this, { before } = bot.nav, way = [goal];
    for (let s = goal; s !== bot.spot;) {
      let from = s;
      for (const b of before[s]) if (mark[b] === stamp && own[b] < own[from]) from = b;
      if (from === s) break;
      if (from !== bot.spot) way.push(from);
      s = from;
    }
    return way.reverse();
  }

  /** どこへ行っても先回りされるときは、いちばん長くもつ隣へ動く */
  #cornered(threats) {
    const { bot } = this, { nav, node } = bot, foe = threats[0];
    let best = -Infinity, goal = node;
    for (let i = 0; i < 8; i++) for (let n = node, k = 1; k <= 6; k++) {
      n = nav.beside[n * 8 + i];
      if (n < 0 || nav.isDoor[n]) break;
      const v = far({ x: nav.xOf[n], y: nav.yOf[n] }, foe) - k * 0.2;
      if (v > best) { best = v; goal = n; }
    }
    this.fled = null;
    bot.plan = "追い詰められた";
    bot.approach(goal);
  }

  /** 次の定時のスキャンまでに使い直せないなら、その直前まで取っておく。スキャンのあと 30 秒は、ワープでも逃げられない */
  #hide() {
    const { bot } = this, wait = bot.nextScan - bot.t;
    if (bot.t < bot.hideReady || (wait > bot.level.think * 2 && wait < HIDE.time + HIDE.cool)) return;
    bot.skill();
  }

  /** 相手の位置まで分かっている、ms 以内の手がかり */
  #recent(ms) { return [...this.bot.memory.values()].filter((c) => c.node !== undefined && !c.warped && this.bot.t - c.t < ms); }

  /** 追われていないうちに、相手から遠く、見つかっても別のマップへ逃げられる場所へ移る。相手に先回りされる道は通らない。leave: 離れたいマップ。行ける場所があったかを返す */
  #retreat(leave = null, stay = false) {
    if (stay) leave = null;
    const { bot, own, open } = this, { nav, pursuit, node, t } = bot, clues = [...bot.memory.values()].map((c) => bot.spread(c));
    nav.distances(node, own);
    this.#threats([...bot.memory.values()].filter((c) => !c.warped && (c.node !== undefined || c.m !== bot.m) && t - c.t < OLD * 1_000), seconds(Math.max(0, HEAD_START - t) / 1000));
    const count = this.#race(0.95, seconds(TRAVEL));
    let outside = false; // 離れたいマップから出られるなら、必ず出る
    for (let i = 0; i < count && leave !== null; i++) outside ||= nav.spots[open[i]].m !== leave;
    const spots = [];
    let best = -Infinity;
    for (let i = 0; i < count; i++) {
      const s = open[i], { m, area, door } = nav.spots[s];
      if (door || area < 0 || (outside && m === leave) || (stay && m !== bot.m) || own[s] < seconds(4)) continue;
      const score = clues.reduce((a, d) => Math.min(a, d[area]), seconds(TRAVEL)) - seconds(TRAFFIC_COST) * Math.min(1, pursuit.risk[s] * 10) - seconds(TRAP_COST) * pursuit.trap[s] - seconds(DOORSTEP_COST) * Math.max(0, 1 - this.doorstep[s] / seconds(DOORSTEP));
      spots.push({ s, area, score });
      best = Math.max(best, score);
    }
    if (!spots.length) return stay ? this.#retreat(bot.m) : false;
    const pick = (list) => list[Math.floor(bot.random() * list.length)];
    const good = spots.filter((a) => a.score >= best - seconds(VARIETY)), area = pick([...new Set(good.map((a) => a.area))]); // 広い区画に偏らないよう、先に区画を選ぶ
    bot.plan = "待つ場所へ移る";
    bot.go(...this.#trace(pick(good.filter((a) => a.area === area)).s));
    return true;
  }
}
