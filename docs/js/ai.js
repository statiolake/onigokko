// CPU。人と同じ情報 (画面に見える相手、スキャン結果) だけを頼りに動き、壁や出口も人と同じ規則で通る。
import { SPEED } from "./rules.js";
import { PER_SECOND } from "./nav.js";
import { dirOf } from "./world.js";

export const LEVELS = {
  easy: { name: "よわい", speed: 0.8, think: 900, sight: 0.6, items: 0 },
  normal: { name: "ふつう", speed: 0.92, think: 500, sight: 1, items: 60_000 },
  hard: { name: "つよい", speed: 1, think: 300, sight: 1, items: 30_000 },
};
const SIGHT = { x: 40, y: 30 }; // 人の画面に入る範囲 (半マス)
const HIDDEN_SIGHT = 5; // 半透明の相手に気付ける近さ
const JUMP_HEIGHT = 2;
const seconds = (n) => n * PER_SECOND;
const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

const scratch = new WeakMap(); // Nav ごとに使い回す作業用の配列
const arrays = (nav) => {
  if (!scratch.has(nav)) scratch.set(nav, { threat: new Int32Array(nav.size), own: new Int32Array(nav.size), parent: new Int32Array(nav.size) });
  return scratch.get(nav);
};

export class Bot {
  constructor(game, player) {
    this.game = game;
    this.p = player;
    this.level = LEVELS[player.cpu];
    if (!this.level) throw new Error(`知らない CPU の強さ ${player.cpu}`);
    this.nextItem = this.level.items;
    this.reset();
  }

  reset() {
    this.path = [];
    this.step = null;
    this.memory = new Map(); // 相手 id -> 最後に知った場所
    this.thinkAt = this.game.t + this.game.random() * this.level.think;
    this.restUntil = 0;
  }

  tick(dt) {
    const { game, p } = this;
    if (game.stuck(p)) { p.mv = 0; return; }
    if (game.t >= this.thinkAt && (!this.step || this.step.kind === "walk")) {
      this.thinkAt = game.t + this.level.think;
      this.#look();
      if (p.role === "chaser") this.#chase(); else this.#run();
    }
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
      if (s.spent >= s.time) { p.m = s.to.map; p.x = s.to.x; p.y = s.to.y; p.z = 0; this.step = null; }
    }
  }

  // ---- 見る・覚える ----
  #look() {
    const { game, p, level } = this;
    this.visible = [];
    for (const q of game.opponents(p)) {
      const near = q.m === p.m && Math.abs(q.x - p.x) <= SIGHT.x * level.sight && Math.abs(q.y - p.y) <= SIGHT.y * level.sight;
      if (near && (!game.hidden(q) || far(p, q) <= HIDDEN_SIGHT)) {
        this.visible.push(q);
        this.memory.set(q.id, { t: game.t, m: q.m, x: q.x, y: q.y });
      } else if (q.scan && !q.scan.hidden && q.scan.t > (this.memory.get(q.id)?.t ?? -1)) this.memory.set(q.id, { ...q.scan });
    }
    this.visible.sort((a, b) => far(p, a) - far(p, b));
    for (const id of this.memory.keys()) if (!game.opponents(p).some((q) => q.id === id)) this.memory.delete(id);
  }

  #nodeOf({ m, x, y }) {
    const { game } = this;
    return game.nav.node(m, ...game.world.nearestStandable(m, Math.round(x), Math.round(y)));
  }

  // ---- 追う ----
  #chase() {
    const { game, p } = this;
    const prey = this.visible[0];
    if (prey) {
      const path = game.nav.path(this.#node, this.#nodeOf(prey), seconds(40));
      if (path) {
        this.#follow(path);
        if (path.length > 6 && path.length < 90 && game.t >= p.dashReady) game.skill(p.id);
        if (path.length > 12) this.#useItem(25, prey);
        return;
      }
    }
    const clues = [...this.memory].filter(([, c]) => !c.checked).sort(([, a], [, b]) => b.t - a.t);
    if (clues.length) {
      const [id, clue] = clues[0], goal = this.#nodeOf(clue);
      if (goal === this.#node) { clue.checked = true; this.path = []; return this.#wander(12); }
      const path = game.nav.path(this.#node, goal);
      const scan = game.get(id).scan;
      if (path && scan && !scan.hidden && game.t - scan.t > 31_000 && path.length > 300 && this.#useItem(26, game.get(id))) return;
      if (path) return this.#follow(path);
      clue.checked = true;
    }
    if (game.running && this.path.length === 0) {
      const target = game.opponents(p)[0];
      if (target && game.t > 60_000) this.#useItem(28, target);
      this.#wander(30);
    }
  }

  /** seconds 秒以内で行ける、ほどよく遠い場所をひとつ選んで向かう */
  #wander(limit) {
    const { nav, random } = this.game, { own, parent } = arrays(nav);
    parent.fill(-1);
    nav.search([this.#node], { limit: seconds(limit), dist: own, parent });
    let goal = -1, count = 0;
    for (let i = 0; i < nav.size; i++) if (own[i] > seconds(limit) / 2 && random() * ++count < 1) goal = i;
    if (goal >= 0) this.#follow(this.#trace(parent, goal));
  }

  #trace(parent, goal) {
    const { nav } = this.game, out = [];
    for (let n = goal; parent[n] >= 0; n = parent[n]) out.push({ node: n, kind: nav.links.get(parent[n])?.find((l) => l.to === n)?.kind ?? "walk" });
    return out.reverse();
  }

  // ---- 逃げる ----
  #run() {
    const { game, p } = this;
    const threats = [...this.memory].filter(([, c]) => game.t - c.t < 8_000).map(([, c]) => c);
    if (!threats.length) {
      if (this.path.length || game.t < this.restUntil) return;
      this.restUntil = game.t + 2_000 + game.random() * 6_000;
      return this.#wander(20);
    }
    const nearest = this.visible[0], gap = nearest ? far(p, nearest) : Infinity;
    if (game.running && gap < 26 && game.t >= p.hideReady) game.skill(p.id);
    if (gap < 14) this.#useItem(25, nearest);

    const { nav } = game, { threat, own, parent } = arrays(nav);
    nav.search(threats.map((c) => this.#nodeOf(c)), { limit: seconds(30), dist: threat });
    parent.fill(-1);
    nav.search([this.#node], { limit: seconds(14), dist: own, parent });
    // 相手より先に着ける場所のうち、着いたときの余裕がいちばん大きい所へ
    let goal = -1, best = -Infinity;
    for (let i = 0; i < nav.size; i++) {
      if (own[i] < 0) continue;
      const enemy = threat[i] < 0 ? seconds(30) : threat[i];
      if (own[i] > 0 && own[i] >= enemy * 0.9) continue;
      const score = enemy - own[i] * 0.4;
      if (score > best) { best = score; goal = i; }
    }
    if (goal >= 0) this.#follow(this.#trace(parent, goal));
  }

  #useItem(item, target) {
    const { game, p } = this;
    if (!this.level.items || !game.running || game.t < this.nextItem || !p.items[item]) return false;
    this.nextItem = game.t + this.level.items;
    game.use(p.id, item, target.id);
    return true;
  }
}
