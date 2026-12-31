// CPU の体。見る・聞く・覚える・歩く・メニューを操作する、までを受け持ち、作戦は Runner と Chaser に任せる。
// 作戦に渡すのは、人が画面と音とメニューで知れることだけ。試合の中身 (#game) は、作戦からは見えない。
import { DASH, FREEZE, HEAD_START, HIDE, ITEMS, SCANS_PER_PAGE, SPEED, USABLE, scanAge } from "./rules.js";
import { PER_SECOND } from "./nav.js";
import { Pursuit } from "./pursuit.js";
import { Runner } from "./runner.js";
import { Chaser } from "./chaser.js";
import { dirOf, onScreen } from "./world.js";

/** think: 考え直す間隔。sight: 画面の広さの倍率。notice: 薄くなった相手に気付ける近さ (半マス)。items: アイテムを使う間隔 (0 は使わない)。press: キーを 1 つ押す時間。read: 文章を 1 枚読む時間。sharp: 手持ちの全部を惜しまず使う */
export const LEVELS = {
  easy: { name: "よわい", speed: 0.8, think: 900, sight: 0.6, notice: 6, items: 0, press: 400, read: 1500, sharp: false },
  normal: { name: "ふつう", speed: 0.92, think: 500, sight: 1, notice: 16, items: 60_000, press: 250, read: 900, sharp: false },
  hard: { name: "つよい", speed: 1, think: 250, sight: 1, notice: 28, items: 0, press: 120, read: 450, sharp: true },
};
export const ITEM = { acid: 25, warp: 26, drone: 28, pointer: 29 };
const STILL = 0.6; // 薄い相手がじっとしているときの、気付きにくさ
const JUMP_HEIGHT = 2;
const WAVER = 0.4; // 人の間合いのばらつき。考え直す間隔とキーを打つ速さが、平均を中心にこの幅で揺れる
export const DASH_GAIN = SPEED.dash / SPEED.normal;
export const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const seconds = (n) => n * PER_SECOND;

const pursuits = new WeakMap(); // 地図ごとに 1 つ
export const pursuitOf = (nav) => {
  if (!pursuits.has(nav)) pursuits.set(nav, new Pursuit(nav));
  return pursuits.get(nav);
};

export class Bot {
  #game; #p; #minds; #mind;
  #step = null; // 進行中の 1 歩
  #way = []; // これから通るマス
  #trail = []; // すぐ近くの相手へ詰める、節ごとの道
  #hands = null; // メニューの操作中 { done, act, quit }。このあいだは歩けない
  #heard = new Map(); // 相手 id -> 使ったアイテムの効き目が切れる時刻
  #thinkAt; #lastScan = -Infinity;

  constructor(game, player, minds = { runner: Runner, chaser: Chaser }) {
    this.#game = game; this.#p = player; this.#minds = minds;
    this.level = LEVELS[player.cpu];
    if (!this.level) throw new Error(`知らない CPU の強さ ${player.cpu}`);
    this.nav = game.nav;
    this.pursuit = pursuitOf(game.nav); // 試合の時計が進む前に作っておく
    this.random = game.random;
    this.limit = game.settings.limit;
    this.nextItem = this.level.items;
    this.visible = []; // 画面に見えている相手 (近い順)。{ id, t, m, x, y, node, spot, mv, hidden, dashing, frozenUntil }
    this.memory = new Map(); // 相手 id -> 最後の手がかり。見えたときのもの、またはマップだけの { id, t, m }。作戦が印を書き足してよい
    this.scans = new Map(); // 相手 id -> スキャナーで読んだ記録 { t, m }。隠れていたら m は null
    this.friends = new Map(); // 仲間の id -> 最後に知った居場所 { id, t, m, x, y, node, spot }。画面に見えたか、全体マップを開いたとき
    this.unread = false; // まだ読んでいないスキャンがある
    this.alarm = false; // 同じマップに、隠れていない相手がいる (BGM で分かる)
    this.veiled = -Infinity; // 相手がハイディング中だと最後に分かった時刻
    this.dashSeen = new Map(); // 相手 id -> ダッシュしているのを最後に見た時刻
    this.exposed = -Infinity; // 自分の居場所がスキャンに載った時刻
    this.searched = new Float64Array(this.nav.areas.length).fill(-Infinity); // 区画ごとの、最後に見た時刻
    this.plan = ""; // いま何をしているつもりか。リプレイに残す
    this.reset();
  }

  /** 強制移動のあと、いまの場所から考え直す。開いていたメニューも閉じる */
  reset() {
    const { level } = this;
    this.#step = null; this.#hands = null;
    this.halt();
    this.#thinkAt = this.#game.t + this.random() * level.think;
    this.#mind = new this.#minds[this.#p.role](this);
  }

  /** 役が変わった。踏み出していた 1 歩は終えてから考え直す */
  switchRole() {
    const p = this.#p, s = this.#step;
    if (s?.kind === "walk" || s?.kind === "jump") { p.x = s.x + s.dx; p.y = s.y + s.dy; p.z = 0; this.#came = s.kind; }
    this.reset();
  }

  // ---- 作戦から見えるもの ----
  get t() { return this.#game.t; }
  get id() { return this.#p.id; }
  get nextScan() { return this.#game.nextScan; }
  get running() { return this.#game.running; }
  get node() { return this.#step ? this.#step.node : this.nav.node(this.#p.m, this.#p.x, this.#p.y); }
  get spot() { return this.nav.spotOf[this.node]; }
  get m() { return this.#p.m; }
  get x() { return this.#p.x; }
  get y() { return this.#p.y; }
  get items() { return this.#p.items; }
  get hidden() { return this.#game.hidden(this.#p); }
  get dashing() { return this.#game.dashing(this.#p); }
  get hideReady() { return this.#p.hideReady; }
  get dashReady() { return this.#p.dashReady; }
  get stuck() { return this.#game.stuck(this.#p); }
  get pointing() { return this.#p.pointer !== null && this.t < this.#p.pointer.until; }
  /** メニューを操作しているので、歩けない */
  get busy() { return this.#hands !== null; }
  get moving() { return this.#way.length > 0 || this.#trail.length > 0; }
  /** 残っている相手の id */
  get opponents() { return this.#game.opponents(this.#p).map((q) => q.id); }
  /** いちばん新しい手がかり。なければ undefined */
  get latest() { let best; for (const c of this.memory.values()) if (!best || c.t > best.t) best = c; return best; }

  /** 手がかりから全部の区画への距離 */
  spread(clue) { return clue.spread ??= clue.node === undefined ? this.nav.areaDistancesFromMap(clue.m) : this.nav.areaDistances(clue.node); }

  // ---- 作戦が決めること ----
  halt() { this.#way = []; this.#trail = []; }
  /** マスを順に通って行く */
  go(...spots) { this.#way = spots; this.#trail = []; }
  /** 同じマップのすぐ近くの節へ。遠ければ false */
  approach(node) {
    const trail = this.nav.near(this.node, node);
    if (!trail) return false;
    this.#way = []; this.#trail = trail;
    return true;
  }
  /** ハイディングかダッシュ。キー 1 つで、歩きながら使える */
  skill() { this.#game.skill(this.id); }

  /** アイテム画面を開き、選び、相手を選んで決定する。アシドメールは、同じマップのいちばん近い相手に効く。使えなければ false */
  use(item, target) {
    const { t, level } = this, at = USABLE.indexOf(item), foes = this.opponents;
    if (!this.running || !this.items[item] || this.#hands || t < this.nextItem || (level.items === 0 && !level.sharp)) return false;
    if (ITEMS[item].nearest && !this.alarm) return false; // BGM が変わっていなければ、だれにも効かない
    const pick = ITEMS[item].target && foes.length > 1 ? 1 + turn(foes.indexOf(target), foes.length) : 0; // 相手が 1 人か、選ばないアイテムなら聞かれない
    this.nextItem = t + level.items;
    this.#operate(2 + turn(at, USABLE.length) + pick, 0, () => {
      if (ITEMS[item].target && !this.opponents.includes(target)) return;
      const hit = this.#game.use(this.id, item, target);
      if (item === ITEM.acid && hit) this.#heard.set(hit.id, this.t + FREEZE); // だれに効いたかは、画面に出る
    });
    return true;
  }

  /** スキャナーを開き、全員ぶん読んで閉じる */
  readScans() {
    if (this.#hands) return false;
    const pages = Math.ceil(this.opponents.length / SCANS_PER_PAGE);
    this.unread = false;
    this.#operate(1 + pages * 2, pages, () => { for (const q of this.#game.opponents(this.#p)) if (q.scan) this.#readScan(q); }, () => { this.unread = true; });
    return true;
  }

  /** 全体マップを開き、仲間の居場所を見て閉じる */
  readMap() {
    if (this.#hands) return false;
    this.#operate(2, 1, () => { for (const q of this.#game.allies(this.#p)) this.#meet(q); });
    return true;
  }
  #meet(q) {
    const { nav } = this, node = nav.nodeNear(q.m, q.x, q.y);
    this.friends.set(q.id, { id: q.id, t: this.t, m: q.m, x: q.x, y: q.y, node, spot: nav.spotOf[node] });
  }

  #operate(keys, pages, act, quit = null) {
    const { press, read } = this.level;
    this.#hands = { done: this.t + (keys * press + pages * read) * this.#waver(), act, quit };
  }

  /** スキャナーに出るのは、マップと 30 秒刻みの時刻だけ。音を聞いた時刻と合えば、そちらを使う */
  #readScan(q) {
    const ago = scanAge(this.t - q.scan.t), t = scanAge(this.t - this.#lastScan) === ago ? this.#lastScan : this.t - ago - 15_000, m = q.scan.hidden ? null : q.scan.m;
    const old = this.scans.get(q.id), last = this.memory.get(q.id);
    if (old && old.m === m && Math.abs(old.t - t) < 30_000) return;
    this.scans.set(q.id, { t, m });
    if (m === null) this.veiled = Math.max(this.veiled, t);
    else if (!last || (t > last.t && !(last.m === m && last.node !== undefined && t - last.t < 8_000))) this.memory.set(q.id, { id: q.id, t, m });
  }

  /** 審判からの知らせのうち、人なら音や文章で気付くもの */
  hear(what) {
    const { t } = this, p = this.#p;
    if (what === "scanned") { this.unread = true; this.#lastScan = t; }
    if ((what === "scanned" || what === "droned") && p.scan?.t === t && !p.scan.hidden) this.exposed = t;
    if (what === "say") this.#operate(2, 1, () => {}); // 文章を読んで閉じる
  }

  /** 見た相手だけが頼り: 自分で足止めしたなら時刻まで、見ただけなら見てから 5 秒と見積もる */
  #frozen(q) {
    if (this.t >= q.frozenUntil) { this.#heard.delete(q.id); return 0; }
    if (!this.#heard.has(q.id)) this.#heard.set(q.id, this.t + FREEZE);
    return this.#heard.get(q.id);
  }

  #waver() { return 1 + WAVER * (this.random() - 0.5); }

  // ---- 時計 ----
  /** 次に何かを決める時刻。ここまでは、まとめて進めても同じ */
  get wakeAt() {
    const { hideUntil, dashUntil } = this.#p, { t } = this;
    let at = this.#thinkAt;
    for (const next of [this.#hands?.done, hideUntil, dashUntil]) if (next > t && next < at) at = next; // 足の速さが変わる時刻も含む
    return at;
  }

  /** 時計を dt 進める。考えるのは、全員が動き終わってから */
  move(dt) {
    const p = this.#p;
    if (this.stuck) p.mv = 0; else this.#walk(Math.min(dt, this.t - Math.max(p.frozenUntil, p.role === "chaser" ? HEAD_START : 0))); // 動けるようになってからのぶんだけ歩く
  }

  think() {
    if (this.#hands && this.t >= this.#hands.done) { const { act } = this.#hands; this.#hands = null; act(); }
    if (this.t < this.#thinkAt) return;
    this.#thinkAt = this.t + this.level.think * this.#waver();
    const watched = this.visible.length;
    this.#look();
    if (this.#hands?.quit && this.visible.length > watched) { const { quit } = this.#hands; quit(); this.#operate(1, 0, () => {}); } // 読んでいる途中で相手が来たら閉じる
    if (!this.#hands && (!this.#step || this.#step.kind === "walk")) this.#mind.think();
  }

  // ---- 歩く ----
  #walk(dt) {
    const p = this.#p, { nav } = this;
    let left = dt;
    while (left > 0) {
      if (!this.#step) {
        const from = nav.node(p.m, p.x, p.y), next = this.#next(from);
        if (!next) { p.mv = 0; return; }
        const { kind, node } = next, dx = nav.xOf[node] - p.x, dy = nav.yOf[node] - p.y;
        if (kind === "walk" && (nav.mapOf[node] !== p.m || Math.abs(dx) > 1 || Math.abs(dy) > 1)) throw new Error(`道が途切れている: ${from} から ${node}`);
        const speed = (this.dashing ? SPEED.dash : this.hidden ? SPEED.hide : SPEED.normal) * this.level.speed;
        const time = kind === "walk" ? 1000 * Math.hypot(dx, dy) / speed : kind === "jump" ? 400 : kind === "warp" ? 1000 / speed : 1000 * nav.links.get(from).find((l) => l.to === node).cost / PER_SECOND;
        this.#step = { kind, node, x: p.x, y: p.y, dx, dy, time, spent: 0 };
        if (kind === "walk" || kind === "jump") p.d = dirOf(dx, dy);
      }
      const s = this.#step, use = Math.min(left, s.time - s.spent);
      s.spent += use; left -= use;
      p.mv = s.kind === "ride" ? 0 : 1;
      if (s.spent >= s.time) {
        p.m = nav.mapOf[s.node]; p.x = nav.xOf[s.node]; p.y = nav.yOf[s.node]; p.z = 0; this.#step = null; this.#came = s.kind;
        if (s.kind === "warp" || s.kind === "ride") this.#trail = []; // 節ごとの道は、同じマップの中だけで通じる
        continue;
      }
      if (s.kind !== "walk" && s.kind !== "jump") continue;
      const k = s.spent / s.time;
      p.x = s.x + s.dx * k; p.y = s.y + s.dy * k;
      p.z = s.kind === "jump" ? JUMP_HEIGHT * 4 * k * (1 - k) : 0;
    }
  }
  #came = "";

  #next(from) {
    const { nav } = this;
    if (nav.isDoor[from] && this.#came === "walk") return { kind: "warp", node: nav.doorAt(from).to }; // 扉を踏んだら、人と同じく必ず移る
    if (this.#hands) return null;
    if (this.#trail.length) return this.#trail.shift();
    const way = this.#way;
    while (way.length) {
      // 次のマスのほうへ、近道できるなら角を取らずに曲がる
      while (way.length > 1 && nav.dist(from, way[1]) <= nav.dist(nav.spots[way[0]].node, way[1])) way.shift();
      const next = nav.next(from, way[0]);
      if (next) return next;
      way.shift();
    }
    return null;
  }

  // ---- 見る ----
  sees(at) { return at.m === this.m && onScreen(this.nav.world.maps[this.m], this, at, this.level.sight); }

  /** 薄い相手も、見えていたなら目で追える。見失っていたら、近づかないと気付けない */
  #notices(q, tracking) {
    return this.sees(q) && (!this.#game.hidden(q) || tracking || far(this, q) <= this.level.notice * (q.mv ? 1 : STILL));
  }

  #look() {
    const game = this.#game, { t, nav, memory } = this, before = this.visible, foes = game.opponents(this.#p);
    this.visible = []; this.alarm = false;
    for (const q of foes) {
      const last = before.length ? before.find((c) => c.id === q.id) : undefined;
      if (q.m === this.m && !game.hidden(q)) this.alarm = true;
      if (this.#notices(q, last !== undefined)) {
        const node = nav.nodeNear(q.m, q.x, q.y), clue = { id: q.id, t, m: q.m, x: q.x, y: q.y, node, mv: q.mv, hidden: game.hidden(q), dashing: game.dashing(q), frozenUntil: this.#frozen(q) };
        clue.spot = nav.spotOf[clue.node];
        if (clue.dashing) this.dashSeen.set(q.id, t);
        if (clue.hidden) this.veiled = t;
        this.visible.push(clue); memory.set(q.id, clue);
      } else if (last && q.m !== last.m) this.#vanished(last);
    }
    const allies = game.allies(this.#p);
    for (const id of this.friends.keys()) if (!allies.some((q) => q.id === id)) this.friends.delete(id);
    for (const q of allies) if (this.sees(q)) this.#meet(q);
    if (this.visible.length > 1) this.visible.sort((a, b) => far(this, a) - far(this, b));
    for (const id of memory.keys()) if (!foes.some((q) => q.id === id)) memory.delete(id);
    if (this.alarm && !this.visible.length && ![...memory.values()].some((c) => c.m === this.m)) memory.set(foes[0].id, { id: foes[0].id, t, m: this.m }); // だれかは分からない
    if (this.pointing) this.#aim();

    // 相手が薄くなっているかもしれないうちは、近くまで行った区画だけを「見た」ことにする
    const faint = t - this.veiled < HIDE.time, absent = !this.alarm && !faint; // BGM が変わらないなら、このマップにはいない
    for (let a = nav.areaBase[this.m]; a < nav.areaBase[this.m + 1]; a++) if (absent || (this.sees(nav.areas[a]) && (!faint || far(this, nav.areas[a]) <= this.level.notice))) this.searched[a] = t;
  }

  /** 見えていた相手が画面から消えた。すぐそばに扉があれば、その先にいる。なければワープした */
  #vanished(last) {
    const { nav, t } = this, reach = seconds((this.level.think / 1000 + 0.2) * (last.dashing ? DASH_GAIN : 1));
    let door = null, best = reach;
    for (const e of nav.exitsOf[last.m]) { const d = e.reach[nav.row[last.node]] - e.cost; if (d <= best) { best = d; door = e; } }
    if (door?.kind === "warp") this.memory.set(last.id, { id: last.id, t, m: nav.mapOf[door.to], x: nav.xOf[door.to], y: nav.yOf[door.to], node: door.to, spot: nav.spotOf[door.to] });
    else if (!door) { this.memory.set(last.id, { ...last, warped: true }); this.veiled = t; }
  }

  /** ポインターの矢印の向きから、画面の外の相手のいそうな区画を見積もる */
  #aim() {
    const { pointer } = this.#p, q = this.#game.get(pointer.id), { areas, areaBase } = this.nav;
    if (q.m !== this.m || this.#game.hidden(q) || this.visible.some((c) => c.id === q.id)) return; // 矢印が出ない
    const angle = Math.atan2(q.y - this.y, q.x - this.x), last = this.memory.get(q.id);
    let best = Infinity, guess = null;
    for (let i = areaBase[this.m]; i < areaBase[this.m + 1]; i++) {
      const a = areas[i], turnBy = Math.atan2(a.y - this.y, a.x - this.x) - angle;
      if (this.sees(a)) continue;
      const score = Math.abs(Math.atan2(Math.sin(turnBy), Math.cos(turnBy))) * 60 + (last?.m === this.m && last.node !== undefined ? far(a, last) : far(a, this)) * 0.3;
      if (score < best) { best = score; guess = a; }
    }
    if (guess) this.memory.set(q.id, { id: q.id, t: this.t, m: guess.m, x: guess.x, y: guess.y, node: guess.node, spot: guess.spot, pointed: true });
  }

  /** 相手がいまからダッシュできるか。使い終わるのを見ていれば、冷めるまでは来ない */
  canDash(clue) { return clue.dashing || this.t - (this.dashSeen.get(clue.id) ?? -Infinity) > DASH.cool; }
}

/** 輪になった n 行の一覧で、先頭から k 行目まで動かすキーの数 */
const turn = (k, n) => Math.min(k, n - k);
