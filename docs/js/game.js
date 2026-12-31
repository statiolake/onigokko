// 1 試合の審判。ホストの手元でだけ動き、時刻は外から渡される。画面も通信も知らない。
import { DASH, FREEZE, HEAD_START, HIDE, ITEMS, POINTER_TIME, READY, SCAN_INTERVAL, SCAN_SHIFT, WARP_MIN_AGE } from "./rules.js";
import { DIRS } from "./world.js";
import { Bot } from "./bot.js";

export class Game {
  /**
   * settings: { limit: 制限時間ms (0=なし), caught: "watch" | "join" }
   * entries: [{ id, name, chara, role, cpu }]  cpu は null か強さ
   * emit(id, msg): id の参加者へ送る。id が null なら全員
   */
  constructor(world, nav, settings, entries, emit, random = Math.random) {
    Object.assign(this, { world, nav, settings, emit, random });
    this.t = -READY;
    this.over = false;
    this.scanDue = HEAD_START; // 次の定時スキャンの目安。参加者に見せてよいのはこちら
    this.#planScan();
    const seen = { runner: 0, chaser: 0 };
    this.players = entries.map((e) => {
      const [m, x, y] = world.starts[e.role], n = seen[e.role]++;
      const [sx, sy] = world.nearestStandable(m, x + (n % 4) * (e.role === "runner" ? -3 : 3), y - Math.floor(n / 4) * 3); // 4 人ずつ並ぶ
      return {
        ...e, m, x: sx, y: sy, d: 2, mv: 0, z: 0, epoch: 0, caught: false, caughtAt: null, catches: 0, scan: null,
        hideUntil: -READY, hideReady: 0, dashUntil: -READY, dashReady: 0, frozenUntil: 0, pointer: null, bot: null,
        items: Object.fromEntries(Object.entries(ITEMS).map(([k, v]) => [k, v.count])),
      };
    });
    for (const p of this.players) if (p.cpu) p.bot = new Bot(this, p);
  }

  begin() {
    for (const p of this.players) { this.#place(p); this.#tell(p); }
  }

  get running() { return !this.over && this.t >= HEAD_START; }
  get(id) {
    const p = this.players.find((q) => q.id === id);
    if (!p) throw new Error(`参加者 ${id} はいない`);
    return p;
  }
  hidden(p) { return this.t < p.hideUntil; }
  dashing(p) { return this.t < p.dashUntil; }
  /** 動けない: 「よーい...」の間 (frozenUntil が 0)、追う側の待ち時間、アシドメール、捕まった後 */
  stuck(p) { return this.over || p.caught || this.t < p.frozenUntil || (p.role === "chaser" && this.t < HEAD_START); }
  allies(p) { return this.players.filter((q) => q !== p && q.role === p.role && !q.caught); }
  opponents(p) { return this.players.filter((q) => q.role !== p.role && !q.caught); }

  tick(t) {
    if (this.over) return;
    const dt = t - this.t;
    this.t = t;
    for (const p of this.players) if (p.bot && !p.caught) p.bot.move(dt);
    for (const p of this.players) if (p.bot && !p.caught) p.bot.think(); // 全員が同じ瞬間を見て決める
    if (this.running) {
      if (t >= this.nextScan) {
        this.#planScan();
        for (const p of this.players) if (!p.caught) this.#scan(p);
        this.emit(null, { type: "scanned" });
        for (const p of this.players) p.bot?.hear("scanned");
      }
      this.#touch();
    }
    this.#judge();
  }

  snapshot() {
    const r = (v) => Math.round(v * 100) / 100;
    return {
      type: "snap", t: Math.round(this.t), next: this.scanDue,
      players: this.players.map((p) => [p.id, p.m, r(p.x), r(p.y), p.d, p.mv, r(p.z),
        (this.hidden(p) ? 1 : 0) | (this.dashing(p) ? 2 : 0) | (this.t < p.frozenUntil ? 4 : 0) | (p.caught ? 8 : 0) | (p.role === "chaser" ? 16 : 0)]),
    };
  }

  // ---- 参加者からの操作 ----
  move(id, msg) {
    const p = this.get(id);
    if (msg.epoch !== p.epoch || p.caught || this.over) return; // 強制移動より前に送られた位置
    const m = this.world.maps[msg.m];
    if (!m || !DIRS[msg.d] || ![msg.x, msg.y, msg.z].every(Number.isFinite)) throw new Error(`${p.name} から壊れた位置が届いた`);
    Object.assign(p, { m: msg.m, x: msg.x, y: msg.y, d: msg.d, mv: msg.mv, z: msg.z });
  }

  skill(id) {
    const p = this.get(id);
    if (this.over || p.caught) return;
    const [name, rule, until, ready] = p.role === "runner" ? ["ハイディング", HIDE, "hideUntil", "hideReady"] : ["ダッシュ", DASH, "dashUntil", "dashReady"];
    if (this.t < p[until]) return this.#note(p, `[${name}]${name}状態です`);
    if (this.t < p[ready] || (p.role === "chaser" && !this.running)) return this.#note(p, `[${name}]まだ冷却時間中です`);
    p[until] = this.t + rule.time;
    p[ready] = p[until] + rule.cool;
    this.#tell(p);
  }

  /** 相手はアイテムごとの決まりで選ぶ。いなければ減らない。効いた相手を返す */
  use(id, item) {
    const p = this.get(id), rule = ITEMS[item];
    if (!rule) throw new Error(`使えないアイテム ${item}`);
    if (!this.running || p.caught || !(p.items[item] > 0)) return;
    const [find, act, none] = {
      25: [() => this.#nearest(p), (q) => this.#freeze(p, q), "同じマップに相手がいません。"],
      26: [() => this.#anyone(p, ({ scan }) => scan && !scan.hidden && this.t - scan.t > WARP_MIN_AGE), (q) => this.warp(p, q.scan.m, q.scan.x, q.scan.y), "ワープできる相手がいません。"],
      28: [() => this.#anyone(p, () => true), (q) => this.#drone(p, q), "相手がいません。"],
      29: [() => this.#nearest(p), (q) => this.#point(p, q), "同じマップに相手がいません。"],
    }[item], target = find();
    if (!target) return this.#say(p, none);
    p.items[item]--;
    act(target);
    this.#tell(p);
    return target;
  }

  give(id, item) {
    const p = this.get(id);
    if (!ITEMS[item]) throw new Error(`知らないアイテム ${item}`);
    p.items[item]++;
    this.#note(p, `${ITEMS[item].name}を手に入れた`);
    this.#tell(p);
  }

  /** 抜けた人の続きを CPU が引き継ぐ */
  handOver(id) {
    const p = this.get(id);
    p.cpu = "normal";
    p.name = `${p.name}(CPU)`;
    p.epoch++;
    [p.x, p.y] = this.world.nearestStandable(p.m, Math.round(p.x), Math.round(p.y));
    p.z = 0; p.mv = 0;
    p.bot = new Bot(this, p);
  }

  // ---- アイテムの効果 ----
  /** 同じマップのいちばん近い相手。BGM と同じく、隠れている人は数えない */
  #nearest(p) {
    const gap = (q) => Math.hypot(q.x - p.x, q.y - p.y);
    return this.opponents(p).filter((q) => q.m === p.m && !this.hidden(q)).reduce((best, q) => (best && gap(best) <= gap(q) ? best : q), null);
  }
  /** 条件に合う相手から、くじで 1 人 */
  #anyone(p, ok) {
    const list = this.opponents(p).filter(ok);
    return list[Math.floor(this.random() * list.length)];
  }
  #freeze(p, target) {
    target.frozenUntil = this.t + FREEZE;
    this.#note(target, "アシドメールの効果発動中...");
    this.#note(p, `${target.name}の足を止めた！`);
    this.#tell(target);
  }
  #drone(p, target) {
    this.#note(target, "ドローンが使用されました。");
    this.#scan(target);
    this.#note(p, `${target.name}：${target.scan.hidden ? "不明" : this.world.maps[target.m].name}`);
    target.bot?.hear("droned");
    this.emit(p.id, { type: "scanned", drone: true }); // 結果は上の知らせに書いてある
    p.bot?.hear("scanned");
  }
  #point(p, target) {
    if (p.pointer && this.t < p.pointer.until) return this.#say(p, "表示中に使っても延長はしませんよ！\n（もちろん、アイテムは一つ消費しました。）");
    p.pointer = { id: target.id, until: this.t + POINTER_TIME };
  }

  warp(p, m, x, y) {
    [p.x, p.y] = this.world.nearestStandable(m, Math.round(x), Math.round(y));
    p.m = m;
    this.#place(p, true);
  }

  #planScan() {
    this.scanDue += SCAN_INTERVAL;
    this.nextScan = this.scanDue + SCAN_SHIFT * (2 * this.random() - 1); // 本当の時刻
  }
  #scan(p) {
    p.scan = { t: this.t, m: p.m, x: p.x, y: p.y, hidden: this.hidden(p) };
    // 隠れている人の位置は、手元のデータとしても渡さない
    this.emit(null, { type: "scan", id: p.id, scan: p.scan.hidden ? { t: p.scan.t, hidden: true } : p.scan });
  }

  // ---- 勝敗 ----
  #touch() {
    for (const c of this.players) {
      if (c.role !== "chaser" || this.stuck(c)) continue;
      for (const r of this.opponents(c)) {
        if (c.m !== r.m || Math.abs(c.x - r.x) > 2 || Math.abs(c.y - r.y) > 1.2) continue;
        c.catches++;
        r.caughtAt = this.t;
        this.emit(null, { type: "caught", id: r.id, by: c.id });
        if (this.settings.caught === "join") {
          Object.assign(r, { role: "chaser", hideUntil: 0, dashReady: 0, frozenUntil: this.t + FREEZE, pointer: null });
          r.bot?.switchRole();
        } else r.caught = true;
        this.#tell(r);
      }
    }
  }

  #judge() {
    const runners = this.players.filter((p) => p.role === "runner" && !p.caught).length;
    const { limit } = this.settings;
    if (runners === 0) this.#finish("chaser");
    else if (limit && this.t >= HEAD_START + limit) this.#finish("runner");
  }

  #finish(winner) {
    this.over = true;
    this.emit(null, {
      type: "end", winner,
      result: this.players.map((p) => ({ id: p.id, name: p.name, chara: p.chara, survived: p.caughtAt === null && p.role === "runner", time: p.caughtAt === null ? null : p.caughtAt - HEAD_START, catches: p.catches })),
    });
  }

  // ---- 参加者への連絡 ----
  #tell(p) {
    const { role, caught, items, hideUntil, hideReady, dashUntil, dashReady, frozenUntil, pointer } = p;
    this.emit(p.id, { type: "me", role, caught, items, hideUntil, hideReady, dashUntil, dashReady, frozenUntil, pointer });
  }
  #place(p, effect = false) { p.epoch++; p.bot?.reset(); this.emit(p.id, { type: "place", epoch: p.epoch, m: p.m, x: p.x, y: p.y, effect }); }
  #note(p, text) { this.emit(p.id, { type: "note", text }); }
  #say(p, text) { this.emit(p.id, { type: "say", text }); p.bot?.hear("say"); }
}

