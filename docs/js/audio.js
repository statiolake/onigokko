// 効果音と BGM。最初の操作より前には鳴らさない (ブラウザが止めるため)。
const BGM = { title: 0.35, town: 0.35, battle: 0.25, win: 0.4, lose: 0.4 }; // battle は元の音圧が高い
const FILE = { win: "bgm-win.m4a", lose: "bgm-lose.m4a" }; // ほかは mp3
const FROM_TOP = ["win", "lose"]; // 鳴らすたびに頭から
const se = new Map();
let current = null, muted = false;

export function playSe(name) {
  if (muted) return;
  if (!se.has(name)) se.set(name, new Audio(`assets/se-${name}.m4a`));
  const a = se.get(name).cloneNode();
  a.volume = 0.5;
  return a.play();
}

const tracks = new Map();
/** 曲を替える。null なら止める */
export async function playBgm(name) {
  if (current === name) return;
  const old = tracks.get(current);
  current = name;
  if (old) { await old.started; if (current !== old.name) old.el.pause(); }
  if (current !== name || name === null) return;
  if (!tracks.has(name)) tracks.set(name, { name, el: Object.assign(new Audio(`assets/${FILE[name] ?? `bgm-${name}.mp3`}`), { loop: true, volume: BGM[name] }) });
  const t = tracks.get(name);
  t.el.muted = muted;
  if (FROM_TOP.includes(name)) t.el.currentTime = 0;
  t.started = t.el.play();
  try { await t.started; } catch (error) { if (current === name) current = null; throw error; } // 次に呼ばれたとき、もう一度鳴らす
}

export function setMuted(on) { muted = on; for (const t of tracks.values()) t.el.muted = on; }
