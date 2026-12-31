// リプレイ。ホストが試合の動きと知らせを書き留め、観戦と同じ画面で見返す。
import { Play } from "./play.js";

const FORMAT = "onigokko-replay", VERSION = 1;
const EVERY = 100; // 位置を書き留める間隔
const through = (body, stream) => new Response(new Blob([body]).stream().pipeThrough(stream));

/** 1 試合の記録。log: [時刻, 宛先 (null は全員), 知らせ]。snaps: 全員の位置。plans: [時刻, id, CPU が何をしているつもりか] */
export class Recorder {
  constructor(start) {
    this.data = { format: FORMAT, version: VERSION, start, log: [], snaps: [], plans: [] };
    this.said = new Map();
  }
  message(t, to, msg) { this.data.log.push([Math.round(t), to, structuredClone(msg)]); }
  snap(snap, players, last) {
    const { snaps, plans } = this.data;
    if (!last && snaps.length && snap.t - snaps.at(-1).t < EVERY) return;
    snaps.push(snap);
    for (const { id, bot } of players) if (bot && bot.plan !== this.said.get(id)) { this.said.set(id, bot.plan); plans.push([snap.t, id, bot.plan]); }
  }
  async file() { return through(JSON.stringify(this.data), new CompressionStream("gzip")).blob(); }
}

export async function openReplay(file) {
  let data;
  try { data = await through(file, new DecompressionStream("gzip")).json(); } catch (cause) { throw new Error(`${file.name} はリプレイとして読めませんでした。`, { cause }); }
  if (data.format !== FORMAT) throw new Error(`${file.name} はリプレイではありません。`);
  if (data.version !== VERSION) throw new Error(`${file.name} は別の版のリプレイです (版 ${data.version})。`);
  return data;
}

/** 記録を時刻どおりに Play へ流す */
export class Replay {
  constructor(data, screen) {
    Object.assign(this, { data, screen, speed: 1 });
    this.from = data.snaps[0].t; this.until = data.snaps.at(-1).t;
    this.seek(this.from);
  }

  /** その時刻から見る。途中の知らせは、画面の状態に関わるものだけ流す */
  seek(t) {
    const { data } = this, watch = this.play?.watch ?? null;
    this.play = new Play({ ...this.screen, link: { send() {} }, start: { ...data.start, you: null } });
    this.play.watch = watch;
    this.t = t;
    this.said = data.log.findIndex(([at]) => at > t); if (this.said < 0) this.said = data.log.length;
    this.drawn = Math.max(0, data.snaps.findLastIndex((s) => s.t <= t));
    this.play.skipTo(t);
    for (const [, to, msg] of data.log.slice(0, this.said)) {
      if (to !== null) continue;
      if (msg.type === "caught") this.play.logCatch(msg); else if (["scan", "renamed"].includes(msg.type)) this.play.receive(msg);
    }
    this.play.receive(data.snaps[this.drawn]);
  }

  frame(dt, now) {
    const { data, play } = this, step = dt * this.speed;
    this.t = Math.min(this.until, this.t + step);
    while (data.snaps[this.drawn + 1]?.t <= this.t) play.receive(data.snaps[++this.drawn]);
    while (data.log[this.said]?.[0] <= this.t) { const [, to, msg] = data.log[this.said++]; if (to === null) play.receive(msg); }
    play.frame(this.t < this.until ? step : 0, now);
  }
}
