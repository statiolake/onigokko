// 試合中の 1 人ぶんの画面と操作。自分の移動はここで決め、ホストへ位置を知らせる。
import { DIRS, FERRY_WAIT, FLOORS, World, dirOf, elevatorExit, elevatorWait } from "./world.js";
import { HEAD_START, ITEMS, ROLE, SPEED } from "./rules.js";
import { playBgm, playSe } from "./audio.js";

const $ = (id) => document.getElementById(id);
const POS_EVERY = 50, JUMP_MS = 400;
const ELEVATOR_PATIENCE = 10_000; // 中に隠れ続けられないよう、選ばなければ降ろす
const never = new Promise(() => {});
const FLAG = { hidden: 1, dash: 2, frozen: 4, caught: 8, chaser: 16 };
const clock = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

/** マップの人や看板の、手元での姿 */
const placed = (e) => ({ ...e, source: e, wait: Math.random() * 1000, ...(e.at && { x: e.at[0], y: e.at[1], d: e.dir ?? 2 }) });

export class Play {
  constructor({ world, renderer, ui, input, link, start }) {
    Object.assign(this, { world, renderer, ui, input, link, settings: start.settings, id: start.you });
    this.roster = new Map(start.players.map((p) => [p.id, { ...p, scan: null }]));
    this.others = new Map(); // id -> 表示中の位置
    this.states = new Map(); // id -> 最後に届いた状態
    this.me = null;
    this.pos = null;
    this.step = null; // 進行中の 1 歩かジャンプ
    this.busy = false; // スクリプトか窓が操作を止めている
    this.run = 0; // 強制移動や試合終了で、途中のスクリプトを捨てるための番号
    this.talked = new Map(); // 段階のある会話の進み具合
    this.t = 0; this.next = 0; this.seq = 0; this.sentAt = 0; this.flash = 0; this.scannedAt = -Infinity; this.started = false; this.over = false; this.watch = 0;
    ui.clear(); ui.clearNotes();
    $("shout").textContent = "";
    const { role } = start.players.find((p) => p.id === start.you);
    ui.note(`あなたは「${ROLE[role]}」役です`);
  }

  // ---- ホストからの連絡 ----
  receive(msg) {
    switch (msg.type) {
      case "snap": return this.#snap(msg);
      case "me": this.me = msg; return;
      case "place": return this.#place(msg);
      case "scan": this.roster.get(msg.id).scan = msg.scan; return;
      case "scanned": playSe("scan"); this.scannedAt = this.t; return;
      case "say": return this.busy ? this.ui.note(msg.text) : this.#script((g) => g.say(msg.text));
      case "renamed": this.roster.get(msg.id).name = msg.name; return;
      case "caught": return this.#caught(msg);
      case "end": this.over = true; this.#abort(); this.#shout("終了！"); playSe("start"); return;
      default: throw new Error(`知らない連絡 ${msg.type}`);
    }
  }

  #snap(msg) {
    if (msg.t < this.t - 1_000) return;
    if (!this.started && msg.t >= HEAD_START) {
      this.started = true;
      this.#shout("START!");
      playSe("start");
    }
    this.t = msg.t; this.next = msg.next;
    for (const [id, m, x, y, d, mv, z, flags] of msg.players) {
      this.states.set(id, { m, x, y, d, mv, z, flags });
      if (id === this.id) continue;
      const o = this.others.get(id);
      if (!o || o.m !== m || Math.hypot(o.x - x, o.y - y) > 8) this.others.set(id, { m, x, y, z });
    }
  }

  #place({ epoch, m, x, y, effect }) {
    this.#abort();
    this.epoch = epoch;
    this.#enter(m, x, y);
    if (effect) { this.flash = 1; playSe("warp"); }
  }

  #caught({ id, by }) {
    const name = (n) => this.roster.get(n).name;
    playSe("caught");
    if (id === this.id) this.#shout("つかまった！");
    if (id === this.id && this.settings.caught === "watch") this.#abort();
    this.ui.note(`${name(id)}が${name(by)}につかまった！${this.settings.caught === "join" ? "追う側に加わります。" : ""}`);
  }

  #shout(text) {
    $("shout").textContent = text;
    $("shout").getAnimations().forEach((a) => a.cancel());
    $("shout").animate([
      { translate: "-100% 0", scale: 2 }, { translate: "0 0", scale: 1, offset: 0.12 }, { translate: "0 0", scale: 1, opacity: 1, offset: 0.88 }, { translate: "60% 0", scale: 1, opacity: 0 },
    ], { duration: 1_500, fill: "forwards" });
  }

  #abort() { this.run++; this.busy = false; this.step = null; this.ui.clear(); }

  // ---- 状態 ----
  /** 段階のある会話を、どこまで聞いたか */
  #stage(e) { return this.talked.get(e) ?? 0; }
  #flag(id, f) { return ((this.states.get(id)?.flags ?? 0) & f) !== 0; }
  get #opponents() { return [...this.roster.values()].filter((p) => p.id !== this.id && !this.#flag(p.id, FLAG.caught) && this.#flag(p.id, FLAG.chaser) !== (this.me.role === "chaser")); }
  get #stuck() { return this.over || this.me.caught || this.t < this.me.frozenUntil || (this.me.role === "chaser" && this.t < HEAD_START); }

  #enter(id, x, y) {
    const changed = this.map?.id !== id;
    this.pos = { m: id, x, y, z: 0, d: this.pos?.d ?? 2, mv: 0 };
    if (changed) {
      const m = this.world.maps[id];
      this.map = Object.assign(Object.create(m), { events: m.events.filter((e) => !e.stages || this.#stage(e) < e.stages.length).map(placed) });
      this.ui.note(m.name);
    }
    this.#sendPos();
  }

  #sendPos() {
    this.sentAt = performance.now();
    const { m, x, y, d, mv, z } = this.pos;
    this.link.send({ type: "pos", seq: ++this.seq, epoch: this.epoch, m, x, y, d, mv, z }, true);
  }

  // ---- 毎フレーム ----
  frame(dt, now) {
    if (!this.me || !this.pos) return;
    this.t += this.over ? 0 : dt;
    this.#npcs(dt);
    if (!this.me.caught) this.#move(dt);
    for (const [id, o] of this.others) {
      const s = this.states.get(id), k = 1 - Math.exp(-dt / 55);
      o.x += (s.x - o.x) * k; o.y += (s.y - o.y) * k; o.z += (s.z - o.z) * k;
    }
    if (!this.over && !this.me.caught && now - this.sentAt >= POS_EVERY) this.#sendPos();
    this.flash = Math.max(0, this.flash - dt / 600);
    this.#draw(now);
    this.#hud();
    const near = this.#opponents.some((p) => this.states.get(p.id)?.m === this.pos.m && !this.#flag(p.id, FLAG.hidden));
    playBgm(near && !this.over && !this.me.caught ? "battle" : "town");
  }

  #move(dt) {
    const p = this.pos;
    let left = dt;
    while (left > 0) {
      if (!this.step) {
        const dir = this.busy || this.#stuck ? 0 : this.input.dir();
        if (!dir || !this.#begin(dir)) { p.mv = 0; return; }
      }
      const s = this.step, use = Math.min(left, s.time - s.spent);
      s.spent += use; left -= use;
      const k = s.spent / s.time;
      p.x = s.x + s.dx * k; p.y = s.y + s.dy * k; p.mv = 1;
      p.z = s.jump ? 8 * k * (1 - k) : 0;
      if (s.spent < s.time) return;
      p.x = s.x + s.dx; p.y = s.y + s.dy; p.z = 0;
      this.step = null;
      if (s.jump) { s.done(); return; }
      const e = this.world.touched(this.map, p.x, p.y, s.x, s.y);
      if (e) { p.mv = 0; this.#event(e); return; }
    }
  }

  /** 進みたい向きへ 1 歩。斜めが塞がっていれば縦横に滑る。人や看板にぶつかったら、その接触イベントを起こす */
  #begin(dir) {
    const p = this.pos, [dx, dy] = DIRS[dir];
    p.d = dir;
    const speed = this.t < this.me.dashUntil ? SPEED.dash : this.t < this.me.hideUntil ? SPEED.hide : SPEED.normal;
    for (const [sx, sy] of dx && dy ? [[dx, dy], [dx, 0], [0, dy]] : [[dx, dy]]) {
      const blocker = this.map.events.find((e) => e.at && this.#overlap(e, p.x + sx, p.y + sy) && !this.#overlap(e, p.x, p.y));
      if (blocker) {
        if (blocker.on === "touch" && this.bumped !== blocker) { this.bumped = blocker; this.#event(blocker); return false; }
        continue;
      }
      if (!this.world.canStep(this.map, p.x, p.y, sx, sy)) continue;
      this.bumped = null;
      this.step = { x: p.x, y: p.y, dx: sx, dy: sy, time: 1000 * Math.hypot(sx, sy) / speed, spent: 0 };
      return true;
    }
    return false;
  }

  #overlap(e, x, y) { return Math.abs(e.x - x) < 2 && (y === e.y || y === e.y - 1); }

  #npcs(dt) {
    for (const e of this.map.events) {
      if (!(e.walk)) continue;
      e.wait -= dt;
      if (e.wait > 0 || this.busy) continue;
      e.wait = 300 + Math.random() * 1200;
      const chase = e.walk === "follow" && Math.random() < 0.7;
      const keys = Object.keys(DIRS);
      const [dx, dy] = chase ? [Math.sign(Math.round(this.pos.x) - e.x), Math.sign(Math.round(this.pos.y) - e.y)] : DIRS[keys[Math.floor(Math.random() * keys.length)]];
      if (!dx && !dy) continue;
      e.d = dirOf(dx, dy);
      const x = e.x + dx, y = e.y + dy;
      if (!this.world.canStep(this.map, e.x, e.y, dx, dy) || (Math.abs(this.pos.x - x) < 2.5 && Math.abs(this.pos.y - y) < 2)) continue;
      if (this.map.events.some((o) => o !== e && (o.at ? this.#overlap(o, x, y) : o.on === "touch" && World.hits(o.box, x, y)))) continue;
      e.x = x; e.y = y;
      e.box = e.box.map((v, i) => v + (i % 2 ? dy : dx));
    }
  }

  // ---- キー ----
  press(key) {
    if (!this.me || !this.pos) return;
    if (this.ui.key(key)) return;
    if (this.over || this.busy) return;
    if (this.me.caught) { if (key === "ok") this.watch++; return; }
    if (key === "skill") { playSe("skill"); return this.link.send({ type: "skill" }); }
    if (key === "scan") return this.#scanner();
    if (key === "cancel") return this.#menu();
    if (key === "ok" && !this.step && !this.#stuck) {
      const e = this.world.facing(this.map, this.pos.x, this.pos.y, this.pos.d);
      if (e) this.#event(e);
    }
  }

  // ---- イベント ----
  #event(e) {
    if (e.look !== undefined && e.on === "act" && !e.still) e.d = dirOf(Math.sign(Math.round(this.pos.x) - e.x), Math.sign(Math.round(this.pos.y) - e.y) || (this.pos.x === e.x ? 1 : 0));
    if (e.door) return this.#enter(...e.door);
    if (e.jump) return this.#script((g) => g.jump(...e.jump));
    if (e.floor) return this.#script((g) => this.#elevator(g, e.floor));
    if (e.ferry) return this.#script((g) => this.#ferry(g, e.ferry));
    if (e.stages) return this.#script(async (g) => {
      const n = this.#stage(e.source);
      await e.stages[n](g);
      this.talked.set(e.source, n + 1);
      if (n + 1 === e.stages.length) this.map.events = this.map.events.filter((o) => o !== e);
    });
    return this.#script(typeof e.talk === "function" ? e.talk : (g) => g.say(...[e.talk].flat()));
  }

  /**
   * 会話や仕掛けを 1 つ進める。途中で強制移動などがあれば、待っている所から先へは進まない
   * (打ち切られた回の待ちは never になり、残りの行は実行されない)
   */
  async #script(body) {
    const run = ++this.run, live = async (p) => { const v = await p; return run === this.run ? v : never; };
    this.busy = true;
    await body({
      say: async (...pages) => { for (const text of pages) await live(this.ui.say(text)); },
      ask: async (...labels) => { const n = await live(this.ui.choose("", labels.map((label) => ({ label })))); return n < 0 ? labels.length - 1 : n; },
      choose: (...a) => live(this.ui.choose(...a)),
      wait: (ms) => live(new Promise((r) => setTimeout(r, ms))),
      jump: (...a) => live(this.#jump(...a)),
      give: (item) => { playSe("get"); this.link.send({ type: "give", item }); },
    });
    this.busy = false;
  }

  #jump(dx, dy) {
    const p = this.pos;
    if (!this.world.standable(this.map, p.x + dx, p.y + dy)) { playSe("buzzer"); return; }
    playSe("jump");
    p.d = dirOf(dx, dy);
    return new Promise((done) => { this.step = { x: p.x, y: p.y, dx, dy, time: JUMP_MS, spent: 0, jump: true, done }; });
  }

  async #ferry(g, { to, ask, options, wait, go, stay }) {
    await g.say(ask);
    if (await g.ask(...options) === 0) {
      await g.say(wait);
      await g.wait(FERRY_WAIT);
      await g.say(go);
      this.#enter(...to);
    } else if (stay) await g.say(stay);
  }

  async #elevator(g, floor) {
    this.#enter(this.world.elevatorMap, 20, 15);
    const n = await Promise.race([
      g.choose("何階に移動しますか？", FLOORS.map((f) => ({ label: `${f}階` })), FLOORS.indexOf(floor)),
      g.wait(ELEVATOR_PATIENCE).then(() => -1),
    ]);
    this.ui.clear();
    const to = n < 0 ? floor : FLOORS[n];
    await g.wait(elevatorWait(floor, to));
    this.#enter(...elevatorExit(to));
  }

  // ---- アイテム ----
  #menu() {
    playSe("menu");
    const ids = Object.keys(ITEMS).map(Number);
    return this.#script(async (g) => {
      const n = await g.choose("アイテム", ids.map((id) => {
        const { name, keep, text } = ITEMS[id], count = this.me.items[id];
        return { label: keep ? name : `${name} ×${count}`, detail: text, off: !keep && (!count || this.t < HEAD_START) };
      }));
      if (n < 0) return;
      const item = ids[n];
      if (ITEMS[item].keep) return this.#showScans(g);
      const target = ITEMS[item].target ? await this.#aim(g) : null;
      if (target === undefined) return;
      this.link.send({ type: "use", item, target });
    });
  }

  /** 使う相手。1 人しかいなければ聞かない。やめたら undefined */
  async #aim(g) {
    const list = this.#opponents;
    const n = list.length === 1 ? 0 : await g.choose("だれに？", list.map((p) => ({ label: p.name })));
    return list[n]?.id;
  }

  #scanner() { return this.#script((g) => this.#showScans(g)); }

  #showScans(g) {
    const lines = this.#opponents.map(({ name, scan }) => {
      if (!scan) return `${name}：まだスキャンされていません。`;
      const ago = Math.floor((this.t - scan.t) / 30_000) * 30;
      return `${name}：${scan.hidden ? "不明" : this.world.maps[scan.m].name}（およそ${ago}秒前）`;
    });
    const pages = [];
    while (lines.length) pages.push(`スキャンした位置：\n${lines.splice(0, 3).join("\n")}`);
    return g.say(...pages);
  }

  // ---- 描画 ----
  #draw(now) {
    let map = this.map, focus = this.pos;
    if (this.me.caught) {
      const alive = [...this.others].filter(([id]) => !this.#flag(id, FLAG.caught));
      if (alive.length) {
        const [id, o] = alive[this.watch % alive.length];
        focus = o; this.watching = this.roster.get(id).name;
        if (o.m !== map.id) map = Object.assign(Object.create(this.world.maps[o.m]), { events: this.world.maps[o.m].events.map(placed) });
      }
    }
    const actors = map.events.filter((e) => e.at).map((e) => ({ x: e.x, y: e.y, d: e.d, mv: 0, chara: e.look, tile: e.tile, alpha: 1 }));
    const add = (id, at, d, mv, mine) => {
      const p = this.roster.get(id), hidden = this.#flag(id, FLAG.hidden), chaser = this.#flag(id, FLAG.chaser);
      const friend = mine || chaser === (this.me.role === "chaser");
      actors.push({ x: at.x, y: at.y, z: at.z, d, mv, chara: p.chara, alpha: hidden ? (friend ? 0.5 : 0.2) : 1, name: hidden && !friend ? "" : p.name, color: chaser ? "#ff9a86" : "#a8e6ff" });
    };
    for (const [id, o] of this.others) { const s = this.states.get(id); if (o.m === map.id && !(s.flags & FLAG.caught)) add(id, o, s.d, s.mv, false); }
    if (!this.me.caught) add(this.id, this.pos, this.pos.d, this.pos.mv, true);

    let pointer = null;
    const target = this.me.pointer && this.t < this.me.pointer.until && this.others.get(this.me.pointer.id);
    if (target && target.m === this.pos.m && !this.#flag(this.me.pointer.id, FLAG.hidden)) pointer = { x: this.pos.x, y: this.pos.y, angle: Math.atan2(target.y - this.pos.y, target.x - this.pos.x) };
    this.renderer.draw({ map, actors, focus, now, pointer, fade: this.flash });
  }

  /** 画面に常に出すのは、始まるまでの秒数と、左下の次回スキャンだけ。ほかの出来事は右下に短く出す (ui.note) */
  #hud() {
    const { t } = this, set = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };
    set("countdown", t < HEAD_START ? String(Math.ceil((HEAD_START - t) / 1000)) : "");
    const since = t - this.scannedAt, soon = (Math.floor(Math.max(0, this.next - t) / 30_000) + 1) * 30;
    const scan = since < 500 ? "スキャン中..." : since < 3_000 ? "新しい位置情報が利用可能になりました！" : t < HEAD_START ? "" : `次回スキャン：${soon}秒以内`;
    const { limit } = this.settings;
    set("scan", limit && t >= HEAD_START ? `のこり ${clock(HEAD_START + limit - t)}\n${scan}` : scan);
    set("watching", this.me.caught && !this.over && this.watching ? `${this.watching}を見ています（決定で切り替え）` : "");
  }
}
