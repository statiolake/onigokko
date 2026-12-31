// 効果音と BGM。最初の操作より前には鳴らない (ブラウザが止めるため)。
// from, to: 繰り返す範囲 (秒)。なければ曲の全体。battle は 2 周目に入りながら消えていく曲なので、消え始める前に頭へ戻す
const BGM = {
  title: { file: "bgm-title.mp3", volume: 0.35 },
  town: { file: "bgm-town.mp3", volume: 0.35, from: 0.1, to: 97.4 },
  battle: { file: "bgm-battle.mp3", volume: 0.25, from: 0.03, to: 74.28415 }, // 元の音圧が高い
  win: { file: "bgm-win.m4a", volume: 0.4, top: true }, // top: 鳴らすたびに頭から
  lose: { file: "bgm-lose.m4a", volume: 0.4, top: true },
};
/** 効果音の音量。元の大きさがばらばらなので、聞こえ方がそろうようにする */
const SE = { buzzer: 0.25, cancel: 1, caught: 0.42, cursor: 0.9, enter: 0.5, get: 0.6, jump: 1.4, lose: 0.6, menu: 0.45, scan: 0.6, skill: 0.8, start: 1, warp: 0.7, win: 0.42 };
const FADE = 0.15; // 曲を止めるときの長さ (秒)

const context = new AudioContext(), master = context.createGain();
master.connect(context.destination);
for (const type of ["pointerdown", "keydown"]) addEventListener(type, () => { if (context.state !== "running") context.resume(); }, true);

const sounds = new Map(); // ファイル -> 読み込んだ音
function load(file) {
  if (!sounds.has(file)) sounds.set(file, (async () => {
    const res = await fetch(`assets/${file}`);
    if (!res.ok) throw new Error(`${file} を読み込めませんでした (${res.status})`);
    return context.decodeAudioData(await res.arrayBuffer());
  })());
  return sounds.get(file);
}
for (const name of Object.keys(SE)) load(`se-${name}.m4a`); // 初めて鳴らすときに遅れないよう、先に読んでおく

function sound(buffer, volume) {
  const source = context.createBufferSource(), gain = context.createGain();
  source.buffer = buffer; gain.gain.value = volume;
  source.connect(gain).connect(master);
  return { source, gain };
}

let muted = false;
export async function playSe(name) {
  if (!(name in SE)) throw new Error(`知らない効果音 ${name}`);
  if (muted || context.state !== "running") return;
  sound(await load(`se-${name}.m4a`), SE[name]).source.start();
}

let current = null, playing = null; // playing: { name, source, gain, at, offset }
const paused = new Map(); // 曲 -> 止めた位置。次はそこから続ける
/** 曲を替える。null なら止める */
export async function playBgm(name) {
  if (current === name) return;
  current = name;
  stop();
  if (name === null) return;
  const { file, volume, from = 0, to, top } = BGM[name], buffer = await load(file);
  if (current !== name || playing) return; // 読んでいるあいだに替わった
  const { source, gain } = sound(buffer, volume), offset = top ? 0 : paused.get(name) ?? 0;
  Object.assign(source, { loop: true, loopStart: from, loopEnd: to ?? buffer.duration });
  source.start(0, offset);
  playing = { name, source, gain, at: context.currentTime, offset };
}
function stop() {
  if (!playing) return;
  const { name, source, gain, at, offset } = playing, { currentTime: now } = context, { loopStart, loopEnd } = source, end = offset + now - at;
  paused.set(name, end < loopEnd ? end : loopStart + (end - loopStart) % (loopEnd - loopStart));
  gain.gain.setValueAtTime(gain.gain.value, now);
  gain.gain.linearRampToValueAtTime(0, now + FADE);
  source.stop(now + FADE);
  playing = null;
}

export function setMuted(on) { muted = on; master.gain.value = on ? 0 : 1; }
