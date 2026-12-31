import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "./browser.js";
import { World } from "../docs/js/world.js";
import { Nav } from "../docs/js/nav.js";
import { Room } from "../docs/js/room.js";
import { openReplay } from "../docs/js/replay.js";
import { loopback, encode, decode } from "../docs/js/net.js";

const world = new World(JSON.parse(readFileSync(new URL("../docs/assets/world.json", import.meta.url))));
const nav = new Nav(world);
const settle = () => new Promise((r) => setTimeout(r));
const joined = async (room, name) => {
  const [mine, theirs] = loopback(), got = [];
  mine.onmessage = (m) => got.push(m);
  room.connect(theirs);
  mine.send({ type: "join", name });
  await settle();
  return { link: mine, theirs, got, last: (type) => got.filter((m) => m.type === type).at(-1) };
};

test("キャラクターは先に決めた人のもの。負けた側には理由が届く", async () => {
  const room = new Room(world, nav), a = await joined(room, "A"), b = await joined(room, "B");
  a.link.send({ type: "pick", chara: 3 }); b.link.send({ type: "pick", chara: 3 });
  await settle();
  assert.deepEqual(a.last("lobby").members.map((m) => m.chara), [3, null]);
  assert.match(b.last("note").text, /Aさんが先に/);
  assert.throws(() => room.start(), /決まっていない人がいます: B/);
});

test("CPUが使っているキャラクターは人に譲られる", async () => {
  const room = new Room(world, nav), a = await joined(room, "A");
  room.addCpu("normal");
  const taken = room.members[1].chara;
  a.link.send({ type: "pick", chara: taken });
  await settle();
  assert.equal(room.members[0].chara, taken);
  assert.notEqual(room.members[1].chara, taken);
});

test("役が片方しかいなければ始められない", async () => {
  const room = new Room(world, nav), a = await joined(room, "A");
  a.link.send({ type: "pick", chara: 0 });
  await settle();
  assert.throws(() => room.start(), /「追う」役が1人もいません/);
  room.addCpu("easy");
  room.start();
  await settle();
  assert.equal(a.last("start").players.length, 2);
});

test("観戦する人は試合に出ず、CPUだけの試合が届く。やめればロビーに戻る", async () => {
  const room = new Room(world, nav), a = await joined(room, "A");
  room.addCpu("easy"); room.addCpu("easy");
  room.setRole(1, "watcher");
  room.setRole(2, "runner"); room.setRole(3, "chaser");
  assert.throws(() => room.setRole(2, "watcher"), /選べない役/);
  room.start();
  for (let i = 0; i < 10; i++) room.tick(33);
  await settle();
  assert.deepEqual(a.last("start").players.map((p) => p.id), [2, 3]);
  assert.equal(a.last("snap").players.length, 2);
  assert.equal(a.last("me"), undefined);
  room.toLobby();
  await settle();
  assert.ok(a.last("toLobby"));
});

test("試合中に抜けた人はCPUが引き継ぎ、残った人に知らされる", async () => {
  const room = new Room(world, nav), a = await joined(room, "A"), b = await joined(room, "B");
  a.link.send({ type: "pick", chara: 0 }); b.link.send({ type: "pick", chara: 1 });
  await settle();
  room.start();
  b.theirs.onclose();
  await settle();
  assert.match(a.last("note").text, /Bが抜けました。CPUが引き継ぎます/);
  assert.ok(room.game.get(2).bot);
  for (let i = 0; i < 500; i++) room.tick(33);
  await settle();
  assert.ok(a.last("snap").t > 13_000);
});

test("招待コードは改行が混ざっても読め、取り違えや欠けは理由を言う", async () => {
  const code = await encode("invite", { id: "x", sdp: "v=0\r\n" });
  assert.deepEqual(await decode("invite", code.replace(/(.{10})/g, "$1\n")), { id: "x", sdp: "v=0\r\n" });
  await assert.rejects(decode("reply", code), /返事コードではありません/);
  await assert.rejects(decode("invite", code.slice(0, 20)), /壊れています/);
});

test("試合はリプレイに残り、保存したファイルから読み戻せる。違うファイルは理由を言う", async () => {
  const room = new Room(world, nav), a = await joined(room, "A");
  room.addCpu("hard"); room.addCpu("hard");
  room.setRole(1, "watcher"); room.setRole(2, "runner"); room.setRole(3, "chaser");
  room.start();
  while (room.game.t < 60_000 && !room.game.over) room.tick(33);
  const end = room.game.t;
  room.toLobby(); // 途中でやめても残る
  const replay = await openReplay(await room.replay.file());
  assert.deepEqual(replay.start.players.map((p) => p.role), ["runner", "chaser"]);
  assert.ok(Math.abs(replay.snaps.at(-1).t - end) < 200);
  assert.ok(replay.snaps.length > end / 200);
  assert.ok(replay.plans.length > 1 && replay.log.length > 0);
  await assert.rejects(openReplay(new File(["x"], "x.gz")), /x\.gz はリプレイとして読めません/);
});

test("24人まで入れる。キャラクターは、全部を人が使うまで早い者勝ちで、そのあとは同じものを選べる", async () => {
  const room = new Room(world, nav), people = [];
  for (let i = 0; i < world.playable; i++) people.push(await joined(room, `P${i}`));
  people.forEach((p, i) => p.link.send({ type: "pick", chara: i }));
  await settle();
  const late = await joined(room, "late");
  late.link.send({ type: "pick", chara: 5 });
  await settle();
  assert.equal(late.last("lobby").members.at(-1).chara, 5);
  while (room.members.length < 24) room.addCpu("hard");
  assert.ok(room.members.every((m) => Number.isInteger(m.chara)));
  assert.throws(() => room.addCpu("hard"), /24人まで/);
  assert.equal((await joined(room, "over")).last("refused").text, "部屋がいっぱいです。");
  room.start();
  const at = room.game.players.map((p) => `${p.x},${p.y}`);
  assert.equal(new Set(at).size, 24, "開始位置が重なっている");
});

test("控えから部屋を作り直しても、同じ人が同じ席にいる。間に抜けた人は消える", async () => {
  const old = new Room(world, nav), a = await joined(old, "A"), b = await joined(old, "B");
  old.addCpu("hard");
  a.link.send({ type: "pick", chara: 3 });
  await settle();
  old.setRole(2, "watcher"); old.setSettings({ limit: 0 });
  const room = new Room(world, nav);
  room.resume(JSON.parse(JSON.stringify(old.save())), new Map([[1, a.theirs], [2, Object.assign(b.theirs, { closed: true })]]));
  a.link.send({ type: "join", name: "A" });
  await settle();
  const { members, settings } = a.last("lobby");
  assert.deepEqual(members.map((m) => [m.id, m.name, m.role, m.cpu]), [[1, "A", "runner", null], [3, "CPU1", old.members[2].role, "hard"]]);
  assert.deepEqual([members[0].chara, settings.limit, a.last("welcome").you], [3, 0, 1]);
  room.addCpu("easy");
  assert.equal(room.members.at(-1).id, 4);
});
