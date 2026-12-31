// CPU。人が画面と音で知れることだけを頼りに動き、壁や出口も人と同じ規則で通る。
// 知れること: 画面に映る相手、出口に入るところ、スキャン結果 (マップ名まで)、同じマップに相手がいると変わる BGM、使ったアイテムの答え。
import { DASH, HEAD_START, HIDE, SPEED, WARP_MIN_AGE } from "./rules.js";
import { PER_SECOND } from "./nav.js";
import { HORIZON, Pursuit, TURN } from "./pursuit.js";
import { dirOf } from "./world.js";

/** think: 考え直す間隔。notice: ハイディングで薄くなった相手に気付ける近さ (半マス)。items: アイテムを使う間隔 (0 は使わない)。sharp: 手持ちの全部を惜しまず使う */
export const LEVELS = {
  easy: { name: "よわい", speed: 0.8, think: 900, sight: 0.6, notice: 6, items: 0, sharp: false },
  normal: { name: "ふつう", speed: 0.92, think: 500, sight: 1, notice: 16, items: 60_000, sharp: false },
  hard: { name: "つよい", speed: 1, think: 250, sight: 1, notice: 28, items: 750, sharp: true },
};
const ITEM = { acid: 25, warp: 26, radar: 27, drone: 28, pointer: 29 };
const SIGHT = { x: 40, y: 30 }; // 人の画面に入る範囲 (半マス)
const STILL = 0.6; // 薄い相手がじっとしているときの、気付きにくさ
const LEAVE_SIGHT = 2; // 見えていた相手が、次に見るまでに出口へ着ける時間 (秒)
const JUMP_HEIGHT = 2;
const FRESH = 60_000; // 一度見た区画を、もう一度見る価値が戻るまで
const UNKNOWN = 120; // これより遠い所は、距離を測らずひとまとめにする (秒)
// 待つ場所の選び方。どれも、相手からの遠さ何秒ぶんに数えるか
const TRAVEL = 90; // これより遠くへは一度に移らない。遠さもここまでしか数えない
const TRAFFIC_COST = 60; // 追う側がよく通る所
const TRAP_COST = 60; // 見つかる前にマップの外へ出られない所
const VARIETY = 40; // いちばん良い所からこの差までは同じくらい良いとみなし、読まれないよう無作為に選ぶ
const DASH_GAIN = SPEED.dash / SPEED.normal;
const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const seconds = (n) => n * PER_SECOND;

const scratch = new WeakMap(); // Nav ごとに使い回す作業用の配列
const arrays = (nav) => {
  if (!scratch.has(nav)) scratch.set(nav, { threat: new Int32Array(nav.size), own: new Int32Array(nav.size), parent: new Int32Array(nav.size), trail: new Int32Array(nav.size), pursuit: new Pursuit(nav) });
  return scratch.get(nav);
};

export class Bot {
  constructor(game, player) {
    this.game = game;
    this.p = player;
    this.level = LEVELS[player.cpu];
    if (!this.level) throw new Error(`知らない CPU の強さ ${player.cpu}`);
    arrays(game.nav); // 追いかけっこの表は、試合の時計が進む前に作っておく
    this.nextItem = this.level.sharp ? HEAD_START : this.level.items;
    this.memory = new Map(); // 相手 id -> 手がかり { t, m, x, y, hidden, checked }。マップしか分からなければ x がない
    this.dashSeen = new Map(); // 相手 id -> ダッシュしているのを最後に見た時刻
    this.veiled = -Infinity; // 相手がハイディング中だと最後に分かった時刻
    this.droneAt = -Infinity;
    this.visible = [];
    this.alarm = false; // 同じマップに、隠れていない相手がいる (BGM で分かる)
    this.searched = new Float64Array(game.nav.areas.length).fill(-Infinity); // 区画ごとの、最後に見た時刻
    this.reset();
  }

  /** 強制移動や役の交代のあと、いまの場所から考え直す */
  reset() {
    this.path = [];
    this.goal = null; // 向かっている場所。探すときは区画の番号、逃げるときは道の節
    this.step = null;
    this.thinkAt = this.game.t + this.game.random() * this.level.think;
    this.settled = false; // 待つ場所を選んだ
  }

  tick(dt) {
    const { game, p } = this;
    const stuck = game.stuck(p);
    if (game.t >= this.thinkAt && (!this.step || this.step.kind === "walk")) {
      this.thinkAt = game.t + this.level.think;
      this.#look(); // 動けないあいだも、相手がどこへ行くかは見ている
      const chaser = p.role === "chaser", acted = this.level.items && game.running && (chaser ? this.#chaserItems() : this.#runnerItems());
      if (!acted && !stuck) { if (chaser) this.#chase(); else this.#run(); }
    }
    if (game.stuck(p)) { p.mv = 0; return; }
    this.#walk(dt);
  }

  // ---- 移動 ----
  get #node() {
    const { p, game } = this;
    return this.step ? this.step.node : game.nav.node(p.m, p.x, p.y);
  }

  #follow(path) { this.path = path; }

  #walk(dt) {
    const { game, p } = this;
    const speed = (game.dashing(p) ? SPEED.dash : game.hidden(p) ? SPEED.hide : SPEED.normal) * this.level.speed;
    let left = dt;
    while (left > 0) {
      if (!this.step) {
        const next = this.path.shift();
        if (!next) { p.mv = 0; return; }
        const to = game.nav.place(next.node), dx = to.x - p.x, dy = to.y - p.y;
        const time = next.kind === "walk" ? 1000 * Math.hypot(dx, dy) / speed
          : next.kind === "jump" ? 400
          : next.kind === "warp" ? 1000 / speed
          : 1000 * game.nav.links.get(game.nav.node(p.m, p.x, p.y)).find((l) => l.to === next.node).cost / PER_SECOND;
        this.step = { ...next, to, fromX: p.x, fromY: p.y, time, spent: 0 };
        if (next.kind !== "warp" && next.kind !== "ride") p.d = dirOf(dx, dy);
      }
      const s = this.step, use = Math.min(left, s.time - s.spent);
      s.spent += use; left -= use;
      const k = s.time ? s.spent / s.time : 1;
      p.mv = s.kind === "ride" ? 0 : 1;
      if (s.kind === "walk" || s.kind === "jump") { p.x = s.fromX + (s.to.x - s.fromX) * k; p.y = s.fromY + (s.to.y - s.fromY) * k; }
      p.z = s.kind === "jump" ? JUMP_HEIGHT * 4 * k * (1 - k) : 0;
      if (s.spent >= s.time) { p.m = s.to.map; p.x = s.to.x; p.y = s.to.y; p.z = 0; this.step = null; this.#passDoor(s); }
    }
  }

  /** 扉を踏んだら、人と同じく必ず移る。扉の上では止まれない */
  #passDoor(step) {
    if (step.kind !== "walk" || this.path[0]?.kind === "warp") return;
    const door = this.game.nav.doorAt(step.node);
    if (door) this.path = [{ node: door.to, kind: "warp" }];
  }

  // ---- 見る・聞く・覚える ----
  #sees(o) {
    const { p, level } = this;
    return o.m === p.m && Math.abs(o.x - p.x) <= SIGHT.x * level.sight && Math.abs(o.y - p.y) <= SIGHT.y * level.sight;
  }

  /** 薄い相手も、見えていたなら目で追える。見失っていたら、近づかないと気付けない */
  #notices(q, tracking) {
    if (!this.#sees(q)) return false;
    return !this.game.hidden(q) || tracking || far(this.p, q) <= this.level.notice * (q.mv ? 1 : STILL);
  }

  #learn(q, clue) { this.memory.set(q.id, { t: this.game.t, ...clue }); this.goal = null; }

  #look() {
    const { game, p } = this, { areas } = game.nav, before = new Set(this.visible), others = game.opponents(p);
    this.visible = [];
    for (const q of others) {
      const last = this.memory.get(q.id);
      if (this.#notices(q, before.has(q))) {
        this.visible.push(q);
        if (game.dashing(q)) this.dashSeen.set(q.id, game.t);
        this.#learn(q, { m: q.m, x: q.x, y: q.y, hidden: game.hidden(q) });
      } else if (before.has(q) && q.m !== last.m) this.#sawLeave(q, last);
      else if (q.scan && q.scan.t > (last?.t ?? -Infinity) && q.scan !== this.read?.get(q.id)) {
        (this.read ??= new Map()).set(q.id, q.scan);
        if (q.scan.hidden) this.veiled = q.scan.t;
        else if (!(last?.m === q.scan.m && last.x !== undefined && q.scan.t - last.t < 8_000)) this.#learn(q, { t: q.scan.t, m: q.scan.m });
      }
    }
    this.visible.sort((a, b) => far(p, a) - far(p, b));
    for (const id of this.memory.keys()) if (!others.some((q) => q.id === id)) this.memory.delete(id);

    this.alarm = others.some((q) => q.m === p.m && !game.hidden(q));
    if (this.alarm && !this.visible.length && ![...this.memory.values()].some((c) => c.m === p.m)) this.#learn(others.find((q) => !this.visible.includes(q)), { m: p.m });
    this.#aim();

    // 相手が薄くなっているかもしれないうちは、近くまで行った区画だけを「見た」ことにする
    const faint = game.t - this.veiled < HIDE.time || [...this.memory.values()].some((c) => c.hidden && game.t - c.t < HIDE.time);
    const absent = !this.alarm && !faint; // BGM が変わらないなら、このマップにはいない
    areas.forEach((a, i) => { if (a.m === p.m && (absent || (this.#sees(a) && (!faint || far(p, a) <= this.level.notice)))) this.searched[i] = game.t; });
  }

  /** 目の前で出口に入った相手は、その出口の先にいるとわかる */
  #sawLeave(q, last) {
    const { game } = this, { nav } = game, { own } = arrays(nav);
    nav.search([this.#nodeOf(last)], { limit: seconds(LEAVE_SIGHT), dist: own });
    const lo = nav.base[q.m], m = game.world.maps[q.m];
    let door = -1;
    for (let i = lo; i < lo + m.W * m.H; i++) if (own[i] >= 0 && (door < 0 || own[i] < own[door])) door = i;
    if (door < 0) { last.checked = true; this.veiled = game.t; return; } // ワープで消えた。飛んだ先で隠れるはず
    const { map, x, y } = nav.place(door);
    this.#learn(q, { m: map, x, y });
  }

  /** ポインターの矢印が指す向きから、画面の外の相手のいそうな区画を見積もる */
  #aim() {
    const { game, p } = this, { pointer } = p, { areas } = game.nav;
    if (!pointer || game.t >= pointer.until) return;
    const q = game.get(pointer.id);
    if (q.m !== p.m || game.hidden(q) || this.visible.includes(q)) return;
    const angle = Math.atan2(q.y - p.y, q.x - p.x), last = this.memory.get(q.id);
    let best = Infinity, guess = null;
    for (const a of areas) {
      if (a.m !== p.m || this.#sees(a)) continue;
      const off = Math.abs(Math.atan2(Math.sin(Math.atan2(a.y - p.y, a.x - p.x) - angle), Math.cos(Math.atan2(a.y - p.y, a.x - p.x) - angle)));
      const score = off * 60 + (last?.m === p.m && last.x !== undefined ? far(a, last) : far(a, p)) * 0.3;
      if (score < best) { best = score; guess = a; }
    }
    if (guess) this.#learn(q, { m: p.m, x: guess.x, y: guess.y });
  }

  #nodeOf({ m, x, y }) {
    const { game } = this;
    return game.nav.node(m, ...game.world.nearestStandable(m, Math.round(x), Math.round(y)));
  }

  /** 手がかりの場所。マップしか分からないなら、そのマップの全部の区画 */
  #sources(clue) {
    return clue.x === undefined ? this.game.nav.areas.filter((a) => a.m === clue.m).map((a) => a.node) : [this.#nodeOf(clue)];
  }

  /** 手がかりの場所から各区画までの距離。手がかりごとに 1 度だけ測る */
  #spread(clue) {
    if (!clue.far) {
      const { nav } = this.game, { threat } = arrays(nav);
      nav.search(this.#sources(clue), { limit: seconds(UNKNOWN), dist: threat });
      clue.far = nav.areas.map((a) => (threat[a.node] < 0 ? seconds(UNKNOWN) : threat[a.node]));
    }
    return clue.far;
  }

  /** 手がかりの場所からマップ m までの距離 */
  #reachOf(clue, m) {
    const spread = this.#spread(clue);
    return this.game.nav.areas.reduce((d, a, i) => (a.m === m ? Math.min(d, spread[i]) : d), Infinity);
  }

  get #latest() { return [...this.memory].sort(([, a], [, b]) => b.t - a.t)[0] ?? []; }

  // ---- 追う ----
  #chaserItems() {
    const { game, p, level } = this, prey = this.visible[0];
    if (prey) {
      if (game.t < prey.frozenUntil) return false;
      const gap = far(p, prey);
      return gap > 8 && gap < (level.sharp ? 55 : 40) && this.#useItem(ITEM.acid, prey);
    }
    const [id, clue] = this.#latest, q = id === undefined ? game.opponents(p)[0] : game.get(id);
    const { scan } = q, age = scan ? game.t - scan.t : Infinity, stale = clue ? game.t - clue.t : Infinity;
    // 30 秒たった位置へ飛ぶほうが、歩くより早いとき
    const here = { t: game.t, m: p.m, x: p.x, y: p.y };
    if (scan && !scan.hidden && age > WARP_MIN_AGE && stale >= age - 3_000 && scan.m !== p.m && p.items[ITEM.warp] && this.#reachOf(here, scan.m) > seconds(8)) return this.#useItem(ITEM.warp, q);
    if (!level.sharp) return stale > 12_000 && this.#useItem(ITEM.drone, q);
    if (this.alarm) return stale > 2_500 && !(p.pointer && game.t < p.pointer.until) && this.#useItem(ITEM.pointer, q);
    if (clue?.m === p.m && !clue.radar && stale < 40_000 && p.items[ITEM.radar]) {
      clue.radar = true;
      if (!this.#useItem(ITEM.radar, q)) return false;
      if (game.opponents(p).some((o) => o.m === p.m && game.hidden(o))) this.#learn(q, { m: p.m, hidden: true, radar: true });
      else clue.checked = true;
      return true;
    }
    // 残りのドローンを、残り時間に割り振る
    const left = game.settings.limit ? HEAD_START + game.settings.limit - game.t : 600_000, pace = left / (p.items[ITEM.drone] + 1) * 0.6;
    // 次のワープに使えるスキャンは、30 秒たつまで上書きしない。もうすぐ全員のスキャンがあるなら待つ
    const worth = stale > 10_000 && (age > WARP_MIN_AGE + 2_000 || clue?.checked) && game.t - this.veiled > 22_000 && game.t - this.droneAt > pace && game.nextScan - game.t > 8_000;
    if (!worth || !this.#useItem(ITEM.drone, q)) return false;
    this.droneAt = game.t;
    return true;
  }

  #chase() {
    const { game, p, level } = this, prey = this.visible[0];
    if (prey) {
      const path = this.#cutOff(prey) ?? game.nav.path(this.#node, this.#nodeOf(prey), seconds(40));
      if (path) {
        this.#follow(path);
        if (path.length > 6 && path.length < 120) this.#dash();
        return;
      }
    }
    const [, clue] = this.#latest;
    if (!clue || clue.checked || (clue.x === undefined && clue.m === p.m)) return this.#hunt(clue);
    if (this.goal !== null && this.path.length) return;
    const path = this.#pathTo(clue);
    if (!path || (this.#sees(clue) && game.t - clue.t > 1_000 && path.length < 12)) { clue.checked = true; return this.#hunt(clue); }
    this.#follow(path);
    this.goal = -1;
    if (level.sharp && path.length > 20) this.#dash();
  }

  /** 相手がどう逃げても早く捕まる場所へ、先回りする道。まっすぐ追うのと変わらなければ null */
  #cutOff(prey) {
    const { game, p } = this, { nav } = game, { own, parent, pursuit } = arrays(nav), target = this.#nodeOf(prey);
    const dash = game.dashing(p) || game.t >= p.dashReady, turn = seconds(TURN) * (dash ? DASH_GAIN : 1);
    const now = pursuit.turns(target, this.#node, dash);
    if (now >= HORIZON) return null;
    parent.fill(-1);
    nav.search([this.#node], { limit: turn * 2, dist: own, parent });
    let best = now, goal = null;
    for (let i = 0; i < pursuit.places; i++) {
      const { node } = pursuit.at[i];
      if (own[node] < turn || nav.doorAt(node)) continue;
      const total = own[node] / turn + pursuit.turns(target, node, dash);
      if (total < best) { best = total; goal = node; }
    }
    return goal === null ? null : this.#trace(parent, goal);
  }

  /** 手がかりの場所への道。マップしか分からないなら、そのマップのいちばん近い区画へ */
  #pathTo(clue) {
    const { nav } = this.game;
    if (clue.x !== undefined) { const goal = this.#nodeOf(clue); return goal === this.#node ? null : nav.path(this.#node, goal); }
    const { own, parent } = arrays(nav);
    parent.fill(-1);
    nav.search([this.#node], { dist: own, parent });
    const goal = this.#sources(clue).reduce((a, b) => (own[b] >= 0 && (own[a] < 0 || own[b] < own[a]) ? b : a));
    return own[goal] > 0 ? this.#trace(parent, goal) : null;
  }

  #dash() { if (this.game.t >= this.p.dashReady) this.game.skill(this.p.id); }

  /** 見失った相手を探す。経った時間で行ける範囲のうち、しばらく見ていない区画へ、近い所から順に向かう */
  #hunt(clue) {
    const { game, searched, p } = this, { nav } = game;
    if (this.goal >= 0 && this.goal !== null && this.path.length && game.t - searched[this.goal] > FRESH / 2) return;
    const { own, parent } = arrays(nav), spread = clue && this.#spread(clue), reach = clue && seconds((game.t - clue.t) / 1000 + 2);
    parent.fill(-1);
    nav.search([this.#node], { limit: seconds(60), dist: own, parent });
    let best = 0;
    this.goal = null;
    const here = this.alarm || (clue?.radar && clue.hidden && clue.m === p.m && game.t - clue.t < HIDE.time); // このマップのどこかにいる
    nav.areas.forEach((a, i) => {
      if (own[a.node] <= 0 || (here && a.m !== p.m) || (clue && spread[i] > reach && reach < seconds(UNKNOWN))) return;
      const stale = Math.max(0.02, Math.min(1, (game.t - searched[i]) / FRESH)), likely = clue ? 0.3 + 0.7 * Math.min(1, spread[i] / reach) : 1;
      const stay = a.m === p.m ? 2 : 1; // いまのマップを見終えてから次へ
      const score = stale * likely * stay * (0.8 + 0.4 * game.random()) / (own[a.node] + seconds(4));
      if (score > best) { best = score; this.goal = i; }
    });
    if (this.goal !== null) this.#follow(this.#trace(parent, nav.areas[this.goal].node));
  }

  #trace(parent, goal) {
    const { nav } = this.game, out = [];
    for (let n = goal; parent[n] >= 0; n = parent[n]) out.push({ node: n, kind: nav.links.get(parent[n])?.find((l) => l.to === n)?.kind ?? "walk" });
    return out.reverse();
  }

  // ---- 逃げる ----
  /** 追う側の昔の位置へ飛ぶワープを、いつでも使える逃げ道として用意しておき、追いつかれる寸前に使う */
  #runnerItems() {
    const { game, p, level } = this, enemy = this.visible[0], gap = enemy ? far(p, enemy) : Infinity;
    if (!level.sharp) return gap < 14 && this.#useItem(ITEM.acid, enemy);
    const [id, clue] = this.#latest, q = enemy ?? (id === undefined ? game.opponents(p)[0] : game.get(id));
    const { scan } = q, age = scan ? game.t - scan.t : Infinity;
    const away = scan && !scan.hidden && scan.m !== (clue?.m ?? p.m) && (!clue || this.#reachOf(clue, scan.m) > seconds(5));
    if (enemy && game.t >= enemy.frozenUntil && gap < (game.dashing(enemy) ? 15 : 9)) {
      if (away && age > WARP_MIN_AGE && this.#useItem(ITEM.warp, q)) { this.#hide(); return true; }
      return this.#useItem(ITEM.acid, enemy);
    }
    if (this.alarm && !enemy && !(clue?.x !== undefined && game.t - clue.t < 3_000) && !(p.pointer && game.t < p.pointer.until)) return this.#useItem(ITEM.pointer, q);
    const spent = !scan || scan.hidden || (age > WARP_MIN_AGE && !away);
    return spent && p.items[ITEM.warp] > 0 && game.nextScan - game.t > WARP_MIN_AGE + 10_000 && this.#useItem(ITEM.drone, q);
  }

  #run() {
    const { game, p, level } = this;
    if (level.sharp && game.nextScan - game.t < level.think * 2) this.#hide(); // スキャンに映らない
    const exposed = p.scan && !p.scan.hidden && p.scan !== this.exposed; // 居場所を知られたら、すぐ移る
    if (exposed) { this.exposed = p.scan; this.path = []; }

    const threats = this.#known(8_000);
    if (!threats.length) {
      this.fled = undefined;
      if (this.path.length || (this.settled && !exposed)) return; // 居場所を知られるか、相手が来るまで動かない
      this.settled = this.#retreat(exposed ? p.m : null);
      return;
    }
    const { nav } = game, { threat, own, parent, trail, pursuit } = arrays(nav), unseen = seconds(30);
    const haste = this.visible.some((q) => game.dashing(q)) ? DASH_GAIN : 1, dash = this.visible.some((q) => this.#canDash(q));
    // 相手が全員止まっているあいだは、そのぶん先に動ける
    const frozen = this.visible.length ? Math.max(0, Math.min(...this.visible.map((q) => q.frozenUntil - game.t))) / 1000 : 0;
    const delay = Math.round(seconds(frozen) * haste);
    trail.fill(-1);
    nav.search(threats.map((c) => this.#nodeOf(c)), { limit: unseen, dist: threat, parent: trail, delay });
    const here = this.#node, age = game.t - Math.max(...threats.map((c) => c.t));
    // 薄くなっても近ければ見え、足は遅くなる。視界を切り、相手が来るまでに気付かれない所まで離れられるときだけ隠れる
    if (!this.visible.length && (threat[here] < 0 || threat[here] / haste - seconds(age / 1000) > 0)) this.#hide();
    const pace = game.hidden(p) ? SPEED.hide / SPEED.normal : 1;
    parent.fill(-1);
    nav.search([here], { limit: seconds(14), dist: own, parent, rival: threat, edge: 0.95 * pace / haste });

    // 先回りされずに着ける場所ごとに、着いたときに相手がいる所を見積もり、そこから両者が最善を尽くして何秒もつかを比べる
    const score = (node) => {
      if (threat[node] < 0) return HORIZON * TURN * 2 + 30 - own[node] / PER_SECOND * 0.4;
      const walked = own[node] / pace * haste; // 着くまでに相手が進む距離 (遅れを含む)
      let c = node;
      while (trail[c] >= 0 && threat[c] > walked) c = trail[c];
      const lasts = Math.min(HORIZON, own[node] / seconds(TURN) + pursuit.turns(node, c, dash));
      return lasts * TURN * 2 + (threat[node] / haste - own[node] * 0.4) / PER_SECOND;
    };
    let goal = null, best = -Infinity;
    for (let i = 0; i < pursuit.places; i++) {
      const { node } = pursuit.at[i];
      if (own[node] <= 0 || nav.doorAt(node)) continue;
      const v = score(node);
      if (v > best) { best = v; goal = node; }
    }
    // 似たような行き先のあいだで迷わないよう、はっきり良くなるまで変えない。着いた所には留まらない
    if (this.fled !== undefined && own[this.fled] > 0 && best - score(this.fled) < 1) goal = this.fled;
    if (goal === null) return this.#cornered(threats);
    this.fled = goal;
    this.#follow(this.#trace(parent, goal));
  }

  /** どこへ行っても先回りされるときは、いちばん長くもつ隣へ動く */
  #cornered(threats) {
    const { nav } = this.game, { own, threat, parent } = arrays(nav), here = this.#node;
    parent.fill(-1);
    nav.search([here], { limit: seconds(1), dist: own, parent });
    let goal = here;
    for (let i = 0; i < nav.size; i++) if (own[i] > 0 && threat[i] - own[i] > threat[goal] - Math.max(0, own[goal]) && !nav.doorAt(i)) goal = i;
    this.#follow(this.#trace(parent, goal));
  }

  /** 相手がいまからダッシュできるか。使い終わるのを見ていれば、冷めるまでは来ない */
  #canDash(q) {
    const { game } = this, seen = this.dashSeen.get(q.id) ?? -Infinity;
    return game.dashing(q) || game.t - seen > DASH.cool;
  }

  /** 次のスキャンまでに使い直せないなら、スキャンのために取っておく、隠れない */
  #hide() {
    const { game, p } = this, wait = game.nextScan - game.t;
    if (!game.running || game.t < p.hideReady || (wait > HIDE.time && wait < HIDE.time + HIDE.cool)) return;
    game.skill(p.id);
  }

  /** 相手の位置まで分かっている、ms 以内の手がかり */
  #known(ms) { return [...this.memory.values()].filter((c) => c.x !== undefined && this.game.t - c.t < ms); }

  /** 追われていないうちに、相手から遠く、見つかっても別のマップへ逃げられる場所へ移る。相手に先回りされる道は通らない。leave: 離れたいマップ。行ける場所があったかを返す */
  #retreat(leave = null) {
    const { game } = this, { nav } = game, { threat, own, parent, pursuit } = arrays(nav), clues = [...this.memory.values()].map((c) => this.#spread(c));
    parent.fill(-1);
    nav.search(this.#known(60_000).map((c) => this.#nodeOf(c)), { limit: seconds(40), dist: threat, delay: Math.round(seconds(Math.max(0, HEAD_START - game.t) / 1000)) });
    nav.search([this.#node], { limit: seconds(TRAVEL), dist: own, parent, rival: threat, edge: 0.95 });
    const areas = nav.areas.map((a, i) => Math.min(seconds(TRAVEL), ...clues.map((d) => d[i])));
    const outside = leave !== null && pursuit.at.some(({ m, node }) => m !== leave && own[node] >= 0); // 離れたいマップから出られるなら、必ず出る
    const spots = pursuit.at.flatMap(({ m, node, area }, i) => (area < 0 || (outside && m === leave) || own[node] < seconds(4) || nav.doorAt(node) ? []
      : [{ node, area, score: areas[area] - seconds(TRAFFIC_COST) * Math.min(1, pursuit.risk[i] * 10) - seconds(TRAP_COST) * pursuit.trap[i] }]));
    if (!spots.length) return false;
    const best = spots.reduce((s, a) => Math.max(s, a.score), -Infinity), pick = (list) => list[Math.floor(game.random() * list.length)];
    const good = spots.filter((a) => a.score >= best - seconds(VARIETY)), area = pick([...new Set(good.map((a) => a.area))]); // 広い区画に偏らないよう、先に区画を選ぶ
    this.#follow(this.#trace(parent, pick(good.filter((a) => a.area === area)).node));
    return true;
  }

  #useItem(item, target) {
    const { game, p } = this;
    if (game.t < this.nextItem || !p.items[item]) return false;
    this.nextItem = game.t + this.level.items;
    game.use(p.id, item, target.id);
    return true;
  }
}
