// 画面の切り替えと、部屋に入るまで。エラーを拾って見せるのは、このファイルの report だけ。
import { World } from "./world.js";
import { Nav } from "./nav.js";
import { Room } from "./room.js";
import { Renderer, loadImage } from "./render.js";
import { Atlas } from "./atlas.js";
import { Ui } from "./ui.js";
import { Play } from "./play.js";
import { Replay, openReplay } from "./replay.js";
import { Input } from "./input.js";
import { Hud } from "./hud.js";
import { LEVELS, pursuitOf } from "./bot.js";
import { MAX_PLAYERS, ROLE, SEAT } from "./rules.js";
import { decode, loopback } from "./net.js";
import { playBgm, playSe, setMuted } from "./audio.js";

const $ = (id) => document.getElementById(id);

// 回線は外側のページ (shell.js) が持つ。直接開かれたら、そちらから開き直す
if (parent === window) { location.replace("./"); await new Promise(() => {}); }
const { shell } = parent;

// ---- エラーの表示。閉じるか、次のエラーに替わるまで消えない ----
function report(error) {
  $("error-text").textContent = error?.message ?? String(error); // 外側のページのエラーは instanceof では見分けられない
  $("error").hidden = false;
  console.error(error);
}
addEventListener("error", (e) => report(e.error ?? e.message));
addEventListener("unhandledrejection", (e) => report(e.reason));
shell.report = report;
$("error-close").onclick = () => { $("error").hidden = true; };

const show = (screen) => { for (const id of ["loading", "title", "lobby", "game"]) $(id).hidden = id !== screen; document.body.dataset.screen = screen; };

// ---- 素材 ----
const load = async (path) => {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path} を読み込めませんでした (${res.status})`);
  return res.json();
};
const [data, tiles, chars] = await Promise.all([load("assets/world.json"), loadImage("assets/tiles.png"), loadImage("assets/chars.png"), document.fonts.load("12px PixelMplus12", "鬼")]);
const world = new World(data);
const renderer = new Renderer($("screen"), world, tiles, chars), atlas = new Atlas($("atlas"), world, tiles), ui = new Ui();
let link = null, room = null, you = null, lobby = null, play = null, replay = null, refreshing = false;


function portrait(chara) {
  const c = document.createElement("canvas");
  c.width = 20; c.height = 24;
  renderer.sprite(c.getContext("2d"), chara, 2, 1, 10, 24);
  return c;
}
const hud = new Hud(portrait);
const input = new Input((key) => play?.press(key)); // 画面のボタンが揃ってから
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };

// ---- 部屋とのやりとり。ホストも参加者も同じ ----
function connect(to) {
  link = to;
  shell.inRoom = true;
  link.onmessage = receive;
  link.onclose = () => { leave(); throw new Error("ホストとの接続が切れました。"); };
}
function leave() { link = null; shell.inRoom = false; play = null; ui.clear(); show("title"); playBgm("title"); }

function receive(msg) {
  switch (msg.type) {
    case "welcome": you = msg.you; return;
    case "refused": link.onclose = null; link.close(); leave(); throw new Error(msg.text);
    case "lobby": lobby = msg; if (!play && !refreshing) { show("lobby"); drawLobby(); } return;
    case "note": return ui.note(msg.text);
    case "start":
      show("game");
      play = new Play({ world, renderer, atlas, ui, hud, input, link, start: msg, quit: room && (() => room.toLobby()) });
      $("result").hidden = true;
      window.focus(); // 枠の外が選ばれていても、キーを受け取る
      return;
    case "refresh": return refresh();
    case "toLobby": play = null; ui.clear(); show("lobby"); playBgm("title"); return;
    case "end": play.receive(msg); return drawResult(msg.result);
    default: return play?.receive(msg); // ロビーに戻った直後に届く、終わった試合の連絡は捨てる
  }
}

// ---- タイトル ----
const myName = () => $("name").value.trim();
$("name").value = localStorage.getItem("name") ?? "";
const enter = () => { localStorage.setItem("name", myName()); playBgm("title"); };

$("title-form").onsubmit = async (e) => {
  e.preventDefault();
  enter();
  if (e.submitter.value === "host") return host();
  if ($("invite-in").value) return answer();
  $("join").hidden = false;
  $("invite-in").focus();
};
$("answer").onclick = () => { if ($("title-form").reportValidity()) { enter(); return answer(); } };

const fromLink = new URLSearchParams(parent.location.hash.slice(1)).get("i");
if (fromLink) { $("invite-in").value = fromLink; $("host").hidden = true; $("ask").hidden = true; $("join-open").textContent = "招待された部屋に参加"; }

async function busy(button, work) {
  button.disabled = true;
  try { return await work(); } finally { button.disabled = false; }
}

const answer = () => busy($("join-open"), async () => {
  const name = myName(), { link: to, code } = await shell.answerInvite($("invite-in").value);
  to.onmessage = receive;
  $("reply-out").value = code;
  const waiting = (on) => { $("title-form").hidden = on; $("reply").hidden = !on; $("ask").hidden = on || !!fromLink; $("join").hidden = !on && !!fromLink; };
  waiting(true);
  try { await to.opened; } finally { waiting(false); }
  connect(to);
  link.send({ type: "join", name });
});

async function host() {
  show("loading");
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r))); // 「読み込み中」を描いてから、CPU の地図を作る (2 秒ほど)
  const seat = openRoom();
  room.connect(seat);
  link.send({ type: "join", name: myName() });
}

/** 部屋を作り、自分をつなぐ。部屋の側の回線を返す */
function openRoom() {
  const nav = new Nav(world), [mine, theirs] = loopback();
  pursuitOf(nav);
  room = new Room(world, nav);
  connect(mine);
  startClock();
  return theirs;
}

// ---- つないだまま、最新版にする ----
/** 使っているファイルの手元の写しを最新にしてから、枠を読み込み直す。部屋は外側のページに預ける */
async function refresh() {
  refreshing = true;
  show("loading");
  try {
    const used = performance.getEntriesByType("resource").map((e) => e.name).filter((url) => url.startsWith(location.origin) && !url.includes("/bgm-")); // BGM は大きいので、ブラウザに任せる
    await Promise.all([...new Set([location.href, ...used])].map(async (url) => {
      const res = await fetch(url, { cache: "no-cache" });
      if (!res.ok && res.status !== 404) throw new Error(`${url} を読み込めませんでした (${res.status})`); // 404 は、最新版で使わなくなったファイル
      await res.arrayBuffer();
    }));
  } catch (error) {
    refreshing = false;
    if (link) { show("lobby"); drawLobby(); }
    throw new Error("最新版を読み込めませんでした。ネットワークの状態を確認して、もう一度試してください。", { cause: error });
  }
  if (!link) return; // 読み込んでいる間にホストが抜けた
  const links = room ? new parent.Map(room.members.filter((m) => m.link && m.id !== you).map((m) => [m.id, m.link])) : new parent.Map([[null, link]]);
  shell.kept = { state: JSON.stringify({ name: myName(), you, room: room?.save() ?? null }), links };
  for (const l of links.values()) l.onmessage = l.onclose = null;
  location.reload();
}

/** 預けた部屋に戻る */
async function resume({ state, links }) {
  const { name, you: id, room: saved } = JSON.parse(state);
  $("name").value = name;
  if (saved) {
    you = id;
    links.set(id, openRoom());
    room.resume(saved, links);
  } else {
    connect(links.get(null));
    if (link.closed) return link.onclose();
    link.send({ type: "join", name });
  }
  try { await playBgm("title"); } catch (error) {
    if (error.name !== "NotAllowedError") throw error;
    addEventListener("pointerdown", () => { if (!play) playBgm("title"); }, { once: true }); // 触るまで鳴らせないブラウザ
  }
}

/** 試合の時計。裏のタブでも止まらないよう Worker で刻む */
function startClock() {
  const url = URL.createObjectURL(new Blob(["setInterval(() => postMessage(0), 33)"], { type: "text/javascript" }));
  const worker = new Worker(url);
  let last = performance.now();
  worker.onmessage = () => {
    const now = performance.now(), dt = Math.min(250, now - last); // パソコンが眠っていた間は進めない
    last = now;
    room.tick(dt);
  };
}

// ---- 招待 (ホスト) ----
const { invites } = shell;
$("invite-make").onclick = () => busy($("invite-make"), async () => {
  const invite = await shell.createInvite();
  invites.set(invite.id, invite);
  $("invite-out").value = invite.code;
  $("reply-in").value = "";
  $("invite").hidden = false;
});
$("accept").onclick = () => busy($("accept"), () => busy($("refresh"), async () => {
  const reply = await decode("reply", $("reply-in").value), invite = invites.get(reply.id);
  if (!invite) throw new Error("この返事に合う招待が見つかりません。もう使ったか、別の部屋への返事です。招待コードを作り直してください。");
  invites.delete(reply.id);
  $("invite").hidden = true;
  room.connect(await invite.accept(reply));
}));

const copy = async (button, text) => {
  await navigator.clipboard.writeText(text);
  const label = button.textContent;
  button.textContent = "コピーしました";
  button.disabled = true;
  setTimeout(() => { button.textContent = label; button.disabled = false; }, 1_500);
};
$("invite-copy").onclick = (e) => copy(e.target, $("invite-out").value);
$("invite-link").onclick = (e) => copy(e.target, `${parent.location.origin}${parent.location.pathname}#i=${$("invite-out").value}`);
$("reply-copy").onclick = (e) => copy(e.target, $("reply-out").value);
for (const id of ["invite-out", "reply-out"]) $(id).onfocus = (e) => e.target.select();

// ---- ロビー ----
const options = (entries, value) => entries.map(([v, label]) => el("option", { value: v, textContent: label, selected: v === value }));

function drawLobby() {
  const isHost = room !== null, { members, settings } = lobby;
  document.body.classList.toggle("is-host", isHost);
  $("members").replaceChildren(...members.map((m) => {
    const role = el("select", { disabled: !isHost, ariaLabel: `${m.name}の役`, onchange: (e) => room.setRole(m.id, e.target.value) }, ...options(Object.entries(m.cpu ? ROLE : SEAT), m.role));
    role.dataset.role = m.role;
    const row = el("li", { className: m.id === you ? "me" : "" },
      m.chara === null ? el("span", { className: "nobody", textContent: "？" }) : portrait(m.chara),
      el("span", { className: "who" }, el("b", { textContent: m.name || "接続中…" }), el("small", { textContent: m.cpu ? LEVELS[m.cpu].name : m.id === you ? "あなた" : m.chara === null && ROLE[m.role] ? "キャラクターを選んでいます" : "" })), role);
    if (isHost && m.cpu) row.append(el("button", { type: "button", className: "remove", textContent: "外す", ariaLabel: `${m.name}を外す`, onclick: () => room.removeCpu(m.id) }));
    return row;
  }));
  $("count").textContent = `${members.length} / ${MAX_PLAYERS}`;
  const people = new Set(members.filter((m) => !m.cpu && m.id !== you && m.chara !== null).map((m) => m.chara));
  $("charas").replaceChildren(...Array.from({ length: world.playable }, (_, i) => {
    const owner = members.find((m) => m.chara === i && m.id === you) ?? members.find((m) => m.chara === i && !m.cpu) ?? members.find((m) => m.chara === i), taken = people.has(i) && people.size < world.playable && owner.id !== you;
    const b = el("button", { type: "button", disabled: taken, ariaPressed: owner?.id === you, ariaLabel: `キャラクター${i + 1}${taken ? `（${owner.name}が使用中）` : ""}`, onclick: () => { playSe("enter"); link.send({ type: "pick", chara: i }); } }, portrait(i));
    if (owner) b.append(el("small", { textContent: owner.id === you ? "あなた" : owner.name }));
    return b;
  }));
  $("replay-save").hidden = !room?.replay;
  $("limit").value = settings.limit; $("caught").value = settings.caught;
  for (const id of ["limit", "caught"]) $(id).disabled = !isHost;
  const mine = members.find((m) => m.id === you), full = members.length >= MAX_PLAYERS;
  $("cpu-add").disabled = $("invite-make").disabled = full;
  const choosing = mine && ROLE[mine.role] && mine.chara === null;
  $("start").disabled = !mine || choosing;
  $("lobby-hint").textContent = choosing ? "キャラクターを選んでください。" : isHost ? "" : "ホストが始めるのを待っています。";
}
$("cpu-level").append(...options(Object.entries(LEVELS).map(([k, v]) => [k, v.name]), "normal"));
$("cpu-add").onclick = () => room.addCpu($("cpu-level").value);
$("limit").onchange = (e) => room.setSettings({ limit: Number(e.target.value) });
$("caught").onchange = (e) => room.setSettings({ caught: e.target.value });
$("start").onclick = () => room.start();
$("refresh").onclick = () => room.refresh();

// ---- 結果 ----
const minutes = (ms) => `${Math.floor(ms / 60_000)}分${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}秒`;
function drawResult(result) {
  const { side, outcome } = play;
  $("result-title").textContent = `${ROLE[side]}側の${outcome === "win" ? "勝ち" : "負け"}`;
  $("result-title").dataset.role = side;
  $("result-list").replaceChildren(...result.map((r) => el("li", {}, portrait(r.chara), el("b", { textContent: r.name }),
    el("span", { textContent: [r.survived && "逃げきった", r.time !== null && `${minutes(r.time)}でつかまった`, r.catches > 0 && `${r.catches}人つかまえた`].filter(Boolean).join("、") }))));
  $("back").hidden = room === null;
  $("result-wait").hidden = room !== null;
  setTimeout(() => { if (play?.over) $("result").hidden = false; }, 1_800);
}
$("back").onclick = () => room.toLobby();

// ---- リプレイ ----
let seeking = false; // つまみを動かしている間は、再生に合わせて動かさない
async function saveReplay() {
  const url = URL.createObjectURL(await room.replay.file()), at = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  el("a", { href: url, download: `onigokko-${at}.json.gz` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
for (const id of ["replay-save", "replay-save-result"]) $(id).onclick = (e) => busy(e.target, saveReplay);
$("replay-open").onclick = () => $("replay-file").click();
$("replay-file").onchange = async (e) => {
  const [file] = e.target.files;
  e.target.value = ""; // 同じファイルをもう一度選べるように
  const data = await openReplay(file);
  show("game");
  $("result").hidden = true;
  replay = new Replay(data, { world, renderer, atlas, ui, hud, input });
  replay.speed = Number($("replay-speed").value);
  Object.assign($("seek"), { min: replay.from, max: replay.until, value: replay.from });
  $("replay-bar").hidden = false;
};
$("seek").oninput = () => { seeking = true; replay.seek(Number($("seek").value)); };
$("seek").onchange = () => { seeking = false; };
$("replay-speed").onchange = (e) => { replay.speed = Number(e.target.value); };
$("replay-close").onclick = () => { replay = play = null; $("replay-bar").hidden = true; ui.clear(); show("title"); playBgm("title"); };

// ---- 音とクレジット ----
let muted = localStorage.getItem("muted") === "1";
const applyMute = () => { setMuted(muted); $("mute").textContent = muted ? "音：なし" : "音：あり"; localStorage.setItem("muted", muted ? "1" : "0"); };
$("mute").onclick = () => { muted = !muted; applyMute(); };
applyMute();
$("credits-open").onclick = () => $("credits").showModal();
$("help-open").onclick = () => $("help").showModal();

// ---- 描画の繰り返し ----
let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(100, Math.max(0, now - last));
  last = now;
  if (replay) { replay.frame(dt, now); play = replay.play; if (!seeking) $("seek").value = replay.t; } else play?.frame(dt, now);
}
requestAnimationFrame(frame);
const { kept } = shell;
shell.kept = null;
if (kept) await resume(kept); else show("title");
