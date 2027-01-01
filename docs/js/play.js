// 試合中の 1 人ぶんの画面と操作。自分の移動はここで決め、ホストへ位置を知らせる。
import { DIRS, FERRY_WAIT, FLOORS, VIEW, World, cameraAt, dirOf, elevatorExit, elevatorWait } from "./world.js";
import { DASH, HEAD_START, HIDE, ITEMS, READY, ROLE, SPEED, USABLE, scanAge } from "./rules.js";
import { playBgm, playSe } from "./audio.js";

const $ = (id) => document.getElementById(id);
const POS_EVERY = 50, JUMP_MS = 400;
const ELEVATOR_PATIENCE = 10_000; // 中に隠れ続けられないよう、選ばなければ降ろす
const never = new Promise(() => {});
const ASIDE = 2; // 通り道の入口からずれていても、これだけ (半マス) なら寄って入る
const JINGLE_MS = 2_200; // 勝敗の効果音が終わり、曲が始まるまで
const SCAN_SOON = 30_000; // スキャンが近いと知らせる時期。目安の時刻から数える
const FLAG = { hidden: 1, dash: 2, frozen: 4, caught: 8, chaser: 16 };
/** 残り時間。スキャンの時刻を数えられないよう、30 秒刻みで出す */
const clock = (ms) => { const s = Math.max(0, Math.ceil(ms / 30_000) * 30); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

/** マップの人や看板の、手元での姿 */
const placed = (e) => ({ ...e, source: e, wait: Math.random() * 1000, ...(e.at && { x: e.at[0], y: e.at[1], d: e.dir ?? 2 }) });

export class Play {
  constructor({ world, renderer, atlas, ui, hud, input, link, start, quit = null }) {
    Object.assign(this, { world, renderer, atlas, ui, hud, input, link, quit, settings: start.settings, id: start.you });
    this.roster = new Map(start.players.map((p) => [p.id, { ...p, scan: null }]));
    this.others = new Map(); // id -> 表示中の位置
    this.states = new Map(); // id -> 最後に届いた状態
    this.me = null;
    this.pos = null;
    this.step = null; // 進行中の 1 歩かジャンプ
    this.warned = null; // 予告を出したスキャンの時刻
    this.slid = null; // 最後の 1 歩が横なら "x"、縦なら "y"、斜めなら null
    this.passed = null; // くぐってきた扉 { from: 元のマップ, dir: 進んでいた向き }
    this.busy = false; // スクリプトか窓が操作を止めている
    this.run = 0; // 強制移動や試合終了で、途中のスクリプトを捨てるための番号
    this.talked = new Map(); // 段階のある会話の進み具合
    this.t = -READY; this.next = 0; this.seq = 0; this.sentAt = 0; this.flash = 0; this.phase = ""; this.over = false; this.watch = null; // 観戦で見たい人の id
    ui.clear(); ui.clearNotes();
    $("shout").textContent = "";
    const mine = this.roster.get(this.id);
    if (mine) return ui.note(`あなたは「${ROLE[mine.role]}」役です`);
    // 試合に出ず、見ているだけの人
    this.me = { role: "watcher", caught: true, items: {}, frozenUntil: 0, pointer: null };
    this.#enter(...world.starts.runner);
  }

  // ---- ホストからの連絡 ----
  receive(msg) {
    switch (msg.type) {
      case "snap": return this.#snap(msg);
      case "me": return this.#update(msg);
      case "place": return this.#place(msg);
      case "scan": this.roster.get(msg.id).scan = msg.scan; return;
      case "scanned": playSe("scan"); return this.#logScan(msg.drone);
      case "say": return this.busy ? this.ui.note(msg.text) : this.#script((g) => g.say(msg.text));
      case "renamed": this.roster.get(msg.id).name = msg.name; return;
      case "caught": return this.#caught(msg);
      case "end": return this.#finish(msg.winner);
      default: throw new Error(`知らない連絡 ${msg.type}`);
    }
  }

  #update(me) {
    if (me.frozenUntil > Math.max(this.t, this.me?.frozenUntil ?? 0)) playSe("buzzer"); // 足止めされた
    this.me = me;
  }

  #snap(msg) {
    if (msg.t < this.t - 1_000) return;
    this.t = msg.t; this.next = msg.next;
    this.#announce();
    if (this.t >= HEAD_START && !this.over && this.next - this.t <= SCAN_SOON && this.warned !== this.next) { this.warned = this.next; this.ui.log("news", "まもなくスキャン"); }
    for (const [id, m, x, y, d, mv, z, flags] of msg.players) {
      this.states.set(id, { m, x, y, d, mv, z, flags });
      if (id === this.id) continue;
      const o = this.others.get(id);
      if (!o || o.m !== m || Math.hypot(o.x - x, o.y - y) > 8) this.others.set(id, { m, x, y, z });
    }
  }

  #place({ epoch, m, x, y, effect }) {
    this.#abort();
    this.passed = null;
    this.epoch = epoch;
    this.#enter(m, x, y);
    if (effect) { this.flash = 1; playSe("warp"); }
  }

  #caught({ id, by }) {
    playSe("caught");
    if (id === this.id) this.#shout("つかまった！");
    if (id === this.id && this.settings.caught === "watch") this.#abort();
    if (id === this.id && this.settings.caught === "join") this.ui.note("追う側に加わります。");
    this.logCatch({ id, by });
  }
  /** スキャンの結果。drone: 自分のドローンが調べた人の id。定時のスキャンなら、相手のいたマップをマップごとにまとめて並べる。観戦中は居場所が見えているので出さない */
  #logScan(drone) {
    const who = ({ id, name }) => ({ name, role: this.#flag(id, FLAG.chaser) ? "chaser" : "runner" }), where = ({ scan }) => (scan.hidden ? "不明" : this.world.maps[scan.m].name);
    if (drone !== undefined) { const p = this.roster.get(drone); return this.ui.log("news", "ドローン　", who(p), `：${where(p)}`); }
    this.ui.log("news", "位置情報が更新された");
    if (this.me.caught) return;
    const at = Map.groupBy(this.#opponents.filter((p) => p.scan), where);
    for (const [place, found] of at) this.ui.log("news", ...found.flatMap((p, i) => [...(i ? ["、"] : []), who(p)]), `：${place}`);
  }
  logCatch({ id, by }) { this.ui.log(id === this.id || by === this.id ? "catch mine" : "catch", { name: this.roster.get(by).name, role: "chaser" }, " → ", { name: this.roster.get(id).name, role: "runner" }); }

  /** 勝敗は、試合が始まったときの役で決まる。見ていただけの人は、勝ったほうの側とする */
  #finish(winner) {
    this.over = true;
    this.side = this.roster.get(this.id)?.role ?? winner;
    this.outcome = this.side === winner ? "win" : "lose";
    this.overAt = null; // 終わって最初に描いた時刻
    this.#abort();
    this.#shout("終了！");
    playSe(this.outcome);
  }

  get #phaseNow() { return this.t < 0 ? "よーい..." : this.t < HEAD_START ? "スタート！" : "追跡開始！"; }
  /** 途中から見始める。それまでの段階は知らせない */
  skipTo(t) { this.t = t; this.phase = this.#phaseNow; }

  /** 試合の段階が変わったら、中央に大きく知らせる */
  #announce() {
    const phase = this.#phaseNow;
    if (this.over || phase === this.phase) return;
    this.phase = phase;
    this.#shout(phase, this.t < 0);
    if (this.t >= 0) playSe("start");
  }

  /** stay: 次の知らせまで出したままにする */
  #shout(text, stay = false) {
    $("shout").textContent = text;
    $("shout").getAnimations().forEach((a) => a.cancel());
    $("shout").animate([
      { translate: "-100% 0", scale: 2 }, { translate: "0 0", scale: 1, offset: 0.12 }, { translate: "0 0", scale: 1, opacity: 1, offset: 0.88 }, stay ? { translate: "0 0", scale: 1, opacity: 1 } : { translate: "60% 0", scale: 1, opacity: 0 },
    ], { duration: 1_500, fill: "forwards" });
  }

  #abort() { this.run++; this.busy = false; this.step = null; this.ui.clear(); }

  // ---- 状態 ----
  /** 段階のある会話を、どこまで聞いたか */
  #stage(e) { return this.talked.get(e) ?? 0; }
  #flag(id, f) { return ((this.states.get(id)?.flags ?? 0) & f) !== 0; }
  get #opponents() { return [...this.roster.values()].filter((p) => p.id !== this.id && !this.#flag(p.id, FLAG.caught) && this.#flag(p.id, FLAG.chaser) !== (this.me.role === "chaser")); }
  /** 観戦中に見ている相手の id。見る相手がいなければ undefined */
  get #watched() {
    const alive = this.#alive;
    return alive.includes(this.watch) ? this.watch : this.#after(this.watch); // つかまっていたら次の人
  }
  /** 同じマップの、隠れていないいちばん近い相手。いなければ undefined */
  get #nearest() {
    const gap = (o) => Math.hypot(o.x - this.pos.x, o.y - this.pos.y);
    return this.#opponents.filter(({ id }) => !this.#flag(id, FLAG.hidden)).map(({ id }) => this.others.get(id)).filter((o) => o?.m === this.pos.m).sort((a, b) => gap(a) - gap(b))[0];
  }
  get #alive() { return [...this.others.keys()].filter((id) => !this.#flag(id, FLAG.caught)); }
  #after(id) { const alive = this.#alive; return alive.find((other) => other > id) ?? alive[0]; }
  get #stuck() { return this.over || this.me.caught || this.t < this.me.frozenUntil || (this.me.role === "chaser" && this.t < HEAD_START); }

  #enter(id, x, y) {
    const changed = this.map?.id !== id;
    this.pos = { m: id, x, y, z: 0, d: this.pos?.d ?? 2, mv: 0 };
    if (changed) {
      const m = this.world.maps[id];
      this.map = Object.assign(Object.create(m), { events: m.events.filter((e) => !e.stages || this.#stage(e) < e.stages.length).map(placed) });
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
    if (this.over) {
      this.overAt ??= now;
      playBgm(now - this.overAt < JINGLE_MS ? null : this.outcome);
    } else playBgm(this.#pressed(this.me.caught ? this.#watched : this.id) ? "battle" : "town");
  }

  /** id の人と同じマップに、隠れていない相手がいるか */
  #pressed(id) {
    const map = id === this.id ? this.pos.m : this.states.get(id)?.m;
    return [...this.states].some(([other, s]) => other !== id && s.m === map && !(s.flags & (FLAG.hidden | FLAG.caught)) && this.#flag(other, FLAG.chaser) !== this.#flag(id, FLAG.chaser));
  }

  #move(dt) {
    const p = this.pos;
    let left = dt;
    while (left > 0) {
      if (!this.step) {
        const dir = this.busy || this.#stuck ? 0 : this.input.dir();
        if (this.passed && !this.#keeps(dir)) this.passed = null;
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

  /** 進みたい向きへ 1 歩。斜めが塞がっていれば縦横に滑り、まっすぐが塞がっていれば、すぐ横の通り道へ寄る。人や看板にぶつかったら、その接触イベントを起こす */
  #begin(dir) {
    const p = this.pos, [dx, dy] = DIRS[dir];
    p.d = dir;
    const speed = this.t < this.me.dashUntil ? SPEED.dash : this.t < this.me.hideUntil ? SPEED.hide : SPEED.normal;
    const ways = [[dx, dy]];
    if (dx && dy) ways.push(...(this.slid === "x" ? [[0, dy], [dx, 0]] : [[dx, 0], [0, dy]])); // 壁沿いに滑ってきたら、開いた所で曲がる
    else if (!this.world.canStep(this.map, p.x, p.y, dx, dy) && !this.world.facing(this.map, p.x, p.y, dir)) { // 調べたい相手の前では寄らない
      const side = this.world.aside(this.map, p.x, p.y, dx, dy, ASIDE);
      if (side) ways.push(side);
    }
    for (const [sx, sy] of ways) {
      const blocker = this.map.events.find((e) => e.at && this.#overlap(e, p.x + sx, p.y + sy) && !this.#overlap(e, p.x, p.y));
      if (blocker) {
        if (blocker.on === "touch" && this.bumped !== blocker) { this.bumped = blocker; this.#event(blocker); return false; }
        continue;
      }
      if (!this.world.canStep(this.map, p.x, p.y, sx, sy)) continue;
      if (this.passed && this.world.touched(this.map, p.x + sx, p.y + sy, p.x, p.y)?.door?.[0] === this.passed.from) continue; // 押しっぱなしで、来た扉へ戻らない
      this.bumped = null;
      this.slid = sx && sy ? null : sx ? "x" : "y";
      this.step = { x: p.x, y: p.y, dx: sx, dy: sy, time: 1000 * Math.hypot(sx, sy) / speed, spent: 0 };
      return true;
    }
    return false;
  }

  /** 扉をくぐったときの向きへ、まだ進み続けているか */
  #keeps(dir) {
    if (!dir) return false;
    const [ax, ay] = DIRS[dir], [bx, by] = DIRS[this.passed.dir];
    return ax * bx + ay * by > 0;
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
    if (this.me.caught) { if (key === "ok") this.watch = this.#after(this.#watched); else if (key === "map") this.#script((g) => g.atlas()); else if (key === "cancel") this.#script((g) => this.#menu(g)); return; }
    if (key === "cancel") { playSe("menu"); return this.#script((g) => this.#menu(g)); }
    const command = this.#commands.find((c) => c.signal === key);
    if (command) { playSe("menu"); return this.#script(command.run); }
    if (key.startsWith("item")) return this.#use(USABLE[Number(key.slice(4)) - 1]);
    if (key === "ok" && !this.step && !this.#stuck) {
      const e = this.world.facing(this.map, this.pos.x, this.pos.y, this.pos.d);
      if (e) this.#event(e);
    }
  }

  // ---- イベント ----
  #event(e) {
    if (e.look !== undefined && e.on === "act" && !e.still) e.d = dirOf(Math.sign(Math.round(this.pos.x) - e.x), Math.sign(Math.round(this.pos.y) - e.y) || (this.pos.x === e.x ? 1 : 0));
    if (e.door) { this.passed = { from: this.map.id, dir: this.pos.d }; return this.#enter(...e.door); }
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
      atlas: () => live(this.ui.atlas((at) => { if (this.me.caught) this.watch = this.atlas.hit(at) ?? this.watch; })),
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

  // ---- メニュー ----
  /** メニューに並ぶもの。signal は、メニューを開かずに直接呼ぶキーの合図 */
  get #commands() {
    const map = { label: "全体マップ", key: "M", signal: "map", detail: this.me.caught ? "全員の居場所と、マップのつながりを見る。\n人を押すと、その人の視点になる。" : "自分と仲間の居場所、相手がスキャンされたマップを見る。", run: (g) => g.atlas() };
    const quit = this.quit ? [{ label: "試合をやめる", detail: "全員でロビーに戻る。", run: (g) => this.#quit(g) }] : [];
    if (this.me.caught) return [map, ...quit];
    const runner = this.me.role === "runner", skill = this.#skill;
    return [
      map,
      { label: "アイテム", key: "I", signal: "items", detail: "持っているアイテムを使う。", run: (g) => this.#items(g) },
      { label: skill.name, count: skill.status, key: skill.key, signal: "skill", off: !skill.ready, detail: skill.text, run: () => { this.link.send({ type: "skill" }); } },
      ...quit,
    ];
  }

  get #skill() {
    const { me, t } = this, seconds = (ms) => Math.ceil(ms / 1000), runner = me.role === "runner";
    const [name, rule, until, ready, effect] = runner ? ["ハイディング", HIDE, me.hideUntil, me.hideReady, "体が薄くなり、スキャンにも映らない。足は少し遅くなる。"] : ["ダッシュ", DASH, me.dashUntil, me.dashReady, "足が速くなる。"];
    const opens = runner ? ready : Math.max(ready, HEAD_START);
    const using = t < until, open = t >= opens;
    return {
      name, key: runner ? "H" : "V", state: using ? "using" : open ? "ready" : "cooling", left: seconds((using ? until : opens) - t),
      fill: using ? (until - t) / rule.time : open ? 1 : Math.max(0, 1 - (opens - t) / rule.cool),
      ready: open, text: `${effect}\n${rule.time / 1000}秒間つづき、そのあと${rule.cool / 1000}秒は使えない。`,
      status: t < until ? `使用中 あと${seconds(until - t)}秒` : t < opens ? `あと${seconds(opens - t)}秒` : "",
    };
  }

  async #menu(g) {
    const list = this.#commands, n = await g.choose("メニュー", list);
    if (n >= 0) return list[n].run(g);
  }

  async #quit(g) {
    if (await g.choose("試合をやめてロビーに戻りますか？", [{ label: "つづける" }, { label: "やめる" }]) === 1) this.quit();
  }

  async #items(g) {
    const n = await g.choose("アイテム", USABLE.map((id) => {
      return { label: ITEMS[id].name, count: `×${this.me.items[id]}`, key: String(USABLE.indexOf(id) + 1), detail: ITEMS[id].text, off: !this.#usable(id) };
    }));
    if (n >= 0) this.#use(USABLE[n]);
  }
  #usable(id) { return this.me.items[id] > 0 && this.t >= HEAD_START; }
  #use(id) {
    if (this.#usable(id)) this.link.send({ type: "use", item: id }); else playSe("buzzer");
  }

  // ---- 描画 ----
  #draw(now) {
    let map = this.map, focus = this.pos;
    if (this.me.caught) {
      const id = this.#watched, o = this.others.get(id);
      if (o) {
        focus = o;
        if (o.m !== map.id) map = Object.assign(Object.create(this.world.maps[o.m]), { events: this.world.maps[o.m].events.map(placed) });
      }
    }
    const actors = map.events.filter((e) => e.at).map((e) => ({ x: e.x, y: e.y, d: e.d, mv: 0, chara: e.look, tile: e.tile, alpha: 1 }));
    const add = (id, at, d, mv, mine) => {
      const p = this.roster.get(id), hidden = this.#flag(id, FLAG.hidden), chaser = this.#flag(id, FLAG.chaser);
      const friend = mine || this.me.caught || chaser === (this.me.role === "chaser");
      actors.push({ x: at.x, y: at.y, z: at.z, d, mv, chara: p.chara, alpha: hidden ? (friend ? 0.5 : 0.2) : 1, acid: this.#flag(id, FLAG.frozen) && this.t >= 0, name: hidden && !friend ? "" : p.name, color: chaser ? "#ff9a86" : "#a8e6ff" });
    };
    for (const [id, o] of this.others) { const s = this.states.get(id); if (o.m === map.id && !(s.flags & FLAG.caught)) add(id, o, s.d, s.mv, false); }
    if (!this.me.caught) add(this.id, this.pos, this.pos.d, this.pos.mv, true);

    const target = this.me.pointer && this.t < this.me.pointer.until && this.#nearest;
    const pointer = target ? { x: this.pos.x, y: this.pos.y, angle: Math.atan2(target.y - this.pos.y, target.x - this.pos.x) } : null;
    this.renderer.draw({ map, actors, focus, now, pointer, fade: this.flash });
    if (this.ui.atlasOpen) this.#drawAtlas(now);
    this.shown = { map, focus };
  }

  /** 出すのは自分と仲間の居場所。相手は、スキャンされたマップと時刻だけ。観戦中は全員を見せる */
  #drawAtlas(now) {
    const mark = (id) => ({ ...this.others.get(id), id, name: this.roster.get(id).name, color: this.#flag(id, FLAG.chaser) ? "#ff9a86" : "#a8e6ff" });
    const eye = this.me.caught ? this.#watched : undefined, first = eye === undefined ? { ...this.pos, color: "#f2c14e" } : mark(eye);
    const friend = (id) => this.me.caught || this.#flag(id, FLAG.chaser) === (this.me.role === "chaser");
    const rest = [...this.others.keys()].filter((id) => id !== eye && !this.#flag(id, FLAG.caught) && friend(id)).map(mark);
    const scans = this.me.caught ? [] : this.#opponents.filter((p) => p.scan).map(({ id, name, scan }) => ({ name, color: this.#flag(id, FLAG.chaser) ? "#ff9a86" : "#a8e6ff", m: scan.hidden ? null : scan.m, ago: scanAge(this.t - scan.t) / 1000 }));
    this.atlas.draw([first, ...rest], now, scans);
  }

  /** 四隅に出し続ける情報。出来事は右上に足していく (ui.log) */
  #hud() {
    const { t, me } = this, { limit } = this.settings, { map, focus } = this.shown;
    const wait = t >= 0 && t < HEAD_START ? String(Math.ceil((HEAD_START - t) / 1000)) : "", watching = me.caught, id = watching ? this.#watched : this.id, person = this.roster.get(id);
    const [left, top] = cameraAt(map, focus), x = (focus.x + 1 - left) / VIEW.w, low = (focus.y + 1 - top) / VIEW.h > 0.8;
    this.hud.draw({
      timer: wait && me.role !== "chaser" ? { label: "追う側が動くまで", text: wait } : limit && t >= HEAD_START ? { label: "のこり", text: clock(HEAD_START + limit - t) } : null,
      countdown: me.role === "chaser" ? wait : "", // 待つ側には中央に出す
      place: map.name,
      runners: [...this.states.values()].filter(({ flags }) => !(flags & (FLAG.caught | FLAG.chaser))).length,
      frozen: t >= 0 && !this.over && !me.caught && t < me.frozenUntil ? Math.ceil((me.frozenUntil - t) / 1000) : 0,
      who: person && { chara: person.chara, name: person.name, role: watching ? (this.#flag(id, FLAG.chaser) ? "chaser" : "runner") : me.role },
      watching, skill: watching ? null : this.#skill, items: me.items,
      under: !low ? "" : x < 0.36 ? "left" : x > 0.72 ? "right" : "",
    });
  }
}
