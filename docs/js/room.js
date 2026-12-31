// 部屋。参加者とCPUの名簿を持ち、試合を動かす。ホストの手元でだけ動く。
import { Game } from "./game.js";
import { LEVELS } from "./bot.js";
import { Recorder } from "./replay.js";
import { MAX_PLAYERS, NAME_MAX, ROLE, SEAT } from "./rules.js";

export class Room {
  constructor(world, nav, random = Math.random) {
    Object.assign(this, { world, nav, random });
    this.members = []; // { id, name, chara, role, cpu, link, seq }
    this.settings = { limit: 600_000, caught: "watch" };
    this.nextId = 1;
    this.game = null;
    this.replay = null; // いちばん新しい試合の記録
  }

  connect(link) {
    if (this.members.length >= MAX_PLAYERS) { link.onmessage = () => {}; link.send({ type: "refused", text: "部屋がいっぱいです。" }); return; } // 断った人が、入れたつもりで送ってくる参加の連絡は捨てる
    const member = { id: this.nextId++, name: "", chara: null, role: this.#fewerRole(), cpu: null, link, seq: 0 };
    this.members.push(member);
    this.#listen(member);
    return member.id;
  }
  #listen(member) {
    member.link.onmessage = (msg) => this.#receive(member, msg);
    member.link.onclose = () => this.#leave(member);
  }

  /** ゲームを読み込み直しても続けるための控え。回線は links で別に渡す */
  save() {
    const { settings, nextId, members, replay } = this;
    return { settings, nextId, members: members.map(({ link, seq, ...member }) => member), replay: replay?.data ?? null };
  }
  /** links: 参加者の id -> 回線 */
  resume({ settings, nextId, members, replay }, links) {
    Object.assign(this.settings, settings);
    this.nextId = nextId;
    this.members = members.map((m) => ({ ...m, link: links.get(m.id) ?? null, seq: 0 }));
    if (replay) { this.replay = new Recorder(replay.start); this.replay.data = replay; }
    const people = this.members.filter((m) => m.link);
    for (const m of people) this.#listen(m);
    for (const m of people) if (m.link.closed) this.#leave(m); // 読み込み直しの間に抜けた
    this.publish();
  }

  // ---- ホストの操作 ----
  addCpu(level) {
    if (!LEVELS[level]) throw new Error(`知らない CPU の強さ ${level}`);
    if (this.members.length >= MAX_PLAYERS) throw new Error(`参加できるのは${MAX_PLAYERS}人までです。`);
    const id = this.nextId++;
    const used = new Set(this.members.map((m) => m.name));
    let n = 1;
    while (used.has(`CPU${n}`)) n++;
    this.members.push({ id, name: `CPU${n}`, chara: this.#freeChara(), role: this.#fewerRole(), cpu: level, link: null });
    this.publish();
  }
  removeCpu(id) { this.members = this.members.filter((m) => m.id !== id || !m.cpu); this.publish(); }
  setRole(id, role) {
    const member = this.members.find((m) => m.id === id);
    if (!SEAT[role] || (member.cpu && !ROLE[role])) throw new Error(`選べない役 ${role}`);
    member.role = role;
    this.publish();
  }
  setSettings(settings) { Object.assign(this.settings, settings); this.publish(); }

  start() {
    const waiting = this.members.filter((m) => !m.name || (m.chara === null && ROLE[m.role]));
    if (waiting.length) throw new Error(`キャラクターが決まっていない人がいます: ${waiting.map((m) => m.name || "（接続中）").join("、")}`);
    for (const role of Object.keys(ROLE)) if (!this.members.some((m) => m.role === role)) throw new Error(`「${ROLE[role]}」役が1人もいません。CPUを追加するか、役を変えてください。`);
    const entries = this.members.filter((m) => ROLE[m.role]).map(({ id, name, chara, role, cpu }) => ({ id, name, chara, role, cpu }));
    this.game = new Game(this.world, this.nav, { ...this.settings }, entries, (id, msg) => this.#tell(id, msg), this.random);
    this.replay = new Recorder({ settings: { ...this.settings }, players: entries });
    for (const m of this.members) { m.seq = 0; m.link?.send({ type: "start", you: m.id, settings: this.settings, players: entries }); }
    this.game.begin();
    this.publish();
  }
  /** 全員に、ゲームを最新版で読み込み直してもらう */
  refresh() { if (!this.game) this.#send(null, { type: "refresh" }); }
  toLobby() { this.game = null; this.#send(null, { type: "toLobby" }); this.publish(); }

  tick(dt) {
    if (!this.game || this.game.over) return;
    this.game.tick(this.game.t + dt);
    this.sinceSnap = (this.sinceSnap ?? 0) + dt;
    if (this.sinceSnap < 45 && !this.game.over) return; // 決着の瞬間は必ず知らせる
    this.sinceSnap = 0;
    const snap = this.game.snapshot();
    this.replay.snap(snap, this.game.players, this.game.over);
    for (const m of this.members) m.link?.send(snap, true);
  }

  publish() {
    this.#send(null, {
      type: "lobby", settings: this.settings, playing: this.game !== null,
      members: this.members.map(({ id, name, chara, role, cpu }) => ({ id, name, chara, role, cpu })),
    });
  }

  /** 試合の知らせ。送って、書き留める */
  #tell(id, msg) { this.replay.message(this.game.t, id, msg); this.#send(id, msg); }
  #send(id, msg) { for (const m of this.members) if (id === null || m.id === id) m.link?.send(msg); }

  #receive(member, msg) {
    const playing = this.game?.players.some((p) => p.id === member.id);
    switch (msg.type) {
      case "join": {
        const name = String(msg.name).trim().slice(0, NAME_MAX);
        if (!name) throw new Error("名前のない参加が届いた");
        member.name = name;
        member.link.send({ type: "welcome", you: member.id });
        return this.publish();
      }
      case "pick": return this.#pick(member, msg.chara);
      case "pos":
        if (!playing || msg.seq <= member.seq) return; // 順番が入れ替わって届いた古い位置
        member.seq = msg.seq;
        return this.game.move(member.id, msg);
      case "skill": return playing && this.game.skill(member.id);
      case "use": return playing && this.game.use(member.id, msg.item);
      case "give": return playing && this.game.give(member.id, msg.item);
      default: throw new Error(`知らない連絡 ${msg.type}`);
    }
  }

  /** キャラは早い者勝ち。CPU が使っていたら CPU が譲る。全部のキャラを人が使っていれば、同じものを選べる */
  #pick(member, chara) {
    if (this.game) return;
    if (!Number.isInteger(chara) || chara < 0 || chara >= this.world.playable) throw new Error(`知らないキャラクター ${chara}`);
    const others = this.members.filter((m) => m !== member), people = new Set(others.filter((m) => !m.cpu && m.chara !== null).map((m) => m.chara));
    if (people.has(chara) && people.size < this.world.playable) {
      member.link.send({ type: "note", text: `そのキャラクターは${others.find((m) => !m.cpu && m.chara === chara).name}さんが先に決めました。` });
    } else {
      member.chara = chara;
      for (const m of others) if (m.cpu && m.chara === chara) m.chara = this.#freeChara();
    }
    this.publish();
  }

  /** CPU のキャラ。空きがなければ、使っている人がいちばん少ないもの */
  #freeChara() {
    const count = Array(this.world.playable).fill(0);
    for (const m of this.members) if (m.chara !== null) count[m.chara]++;
    const least = Math.min(...count), free = [...count.keys()].filter((i) => count[i] === least);
    return free[Math.floor(this.random() * free.length)];
  }
  #fewerRole() {
    const n = (role) => this.members.filter((m) => m.role === role).length;
    return n("runner") <= n("chaser") ? "runner" : "chaser";
  }
  #leave(member) {
    this.members = this.members.filter((m) => m !== member);
    const p = this.game && !this.game.over && this.game.players.find((q) => q.id === member.id);
    if (p) {
      this.game.handOver(member.id);
      this.#tell(null, { type: "renamed", id: member.id, name: p.name });
    }
    this.#send(null, { type: "note", text: `${member.name || "接続中の人"}が抜けました。${p ? "CPUが引き継ぎます。" : ""}` });
    this.publish();
  }
}
