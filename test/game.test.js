import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { World } from "../docs/js/world.js";
import { Nav } from "../docs/js/nav.js";
import { Game } from "../docs/js/game.js";
import { HEAD_START, SCAN_INTERVAL } from "../docs/js/rules.js";

const world = new World(JSON.parse(readFileSync(new URL("../docs/assets/world.json", import.meta.url))));
const nav = new Nav(world);
const rng = (s) => () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const setup = (roles, { limit = 0, caught = "watch", cpu = null, seed = 1 } = {}) => {
  const sent = [];
  const g = new Game(world, nav, { limit, caught }, roles.map((role, id) => ({ id, name: `P${id}`, chara: id, role, cpu })), (to, msg) => sent.push({ to, ...msg }), rng(seed));
  g.begin();
  return { g, sent, of: (type) => sent.filter((m) => m.type === type) };
};
const run = (g, until, dt = 33) => { while (g.t < until && !g.over) g.tick(g.t + dt); };
const go = (g, id, m, x, y) => g.move(id, { epoch: g.get(id).epoch, m, x, y, d: 2, mv: 0, z: 0 });

test("待ち時間のあいだは触れても捕まらず、始まれば捕まって終わる", () => {
  const { g, of } = setup(["runner", "chaser"]);
  go(g, 0, 2, 50, 79); go(g, 1, 2, 52, 79);
  run(g, HEAD_START - 100);
  assert.equal(of("caught").length, 0);
  run(g, HEAD_START + 100);
  assert.equal(of("end")[0].winner, "chaser");
});

test("違うマップなら同じ座標でも捕まらない", () => {
  const { g, of } = setup(["runner", "chaser"]);
  go(g, 0, 3, 50, 50); go(g, 1, 2, 50, 50);
  run(g, HEAD_START + 500);
  assert.equal(of("caught").length, 0);
});

test("時間切れなら逃げる側の勝ち、増え鬼なら捕まった人が追う側になる", () => {
  const a = setup(["runner", "chaser"], { limit: 1000 });
  go(a.g, 0, 3, 50, 50);
  run(a.g, HEAD_START + 2000);
  assert.equal(a.of("end")[0].winner, "runner");

  const b = setup(["runner", "chaser", "runner"], { caught: "join" });
  go(b.g, 2, 3, 50, 50); go(b.g, 0, 2, 50, 79); go(b.g, 1, 2, 52, 79);
  run(b.g, HEAD_START + 100);
  assert.equal(b.g.get(0).role, "chaser");
  assert.equal(b.g.over, false);
});

test("ハイディングは30秒続き、さらに20秒は使えない。追う側はダッシュになる", () => {
  const { g, of } = setup(["runner", "chaser"]);
  go(g, 0, 3, 50, 50);
  run(g, HEAD_START + 1);
  g.skill(0); g.skill(1);
  assert.ok(g.hidden(g.get(0)) && g.dashing(g.get(1)));
  const t = g.t;
  run(g, t + 30_100); assert.ok(!g.hidden(g.get(0)));
  g.skill(0); assert.match(of("note").at(-1).text, /冷却時間中/);
  run(g, t + 50_100); g.skill(0); assert.ok(g.hidden(g.get(0)));
});

test("2分ごとのスキャンと、30秒たってからのスキャナワープ。失敗しても減る", () => {
  const { g, of } = setup(["runner", "chaser"]);
  go(g, 0, 3, 50, 50);
  run(g, HEAD_START + 100);
  g.use(1, 26, 0); assert.match(of("say").at(-1).text, /一度もスキャン/);
  run(g, HEAD_START + SCAN_INTERVAL + 100);
  assert.equal(of("scan").length, 2);
  g.use(1, 26, 0); assert.match(of("say").at(-1).text, /十分たっていません/);
  assert.equal(g.get(1).items[26], 8);
  go(g, 0, 19, 20, 40);
  run(g, g.t + 31_000);
  g.use(1, 26, 0);
  assert.equal(g.get(1).m, 3);
  assert.ok(of("place").at(-1).effect);
});

test("隠れている相手の位置はスキャン結果に載らない", () => {
  const { g, of } = setup(["runner", "chaser"]);
  go(g, 0, 3, 50, 50);
  run(g, HEAD_START + 100);
  g.skill(0); g.use(1, 28, 0);
  assert.deepEqual(Object.keys(of("scan").at(-1).scan).sort(), ["hidden", "t"]);
  g.use(1, 26, 0); assert.match(of("say").at(-1).text, /不明/);
});

test("アシドメールは5秒動きを止める", () => {
  const { g } = setup(["runner", "chaser"]);
  go(g, 0, 3, 50, 50);
  run(g, HEAD_START + 100);
  g.use(0, 25, 1);
  assert.ok(g.stuck(g.get(1)));
  run(g, g.t + 5_100);
  assert.ok(!g.stuck(g.get(1)));
});

test("強制移動の前に送られた位置は捨て、壊れた位置は例外にする", () => {
  const { g } = setup(["runner", "chaser"]);
  const old = g.get(0).epoch;
  g.warp(g.get(0), 3, 50, 50);
  g.move(0, { epoch: old, m: 2, x: 48, y: 79, d: 2, mv: 0, z: 0 });
  assert.equal(g.get(0).m, 3);
  assert.throws(() => go(g, 0, 3, NaN, 5), /壊れた位置/);
});

for (const level of ["easy", "normal", "hard"]) test(`CPU (${level}) だけで試合が進み、規則どおりの場所だけを歩く`, () => {
  let moved = 0, visited = new Set(), worst = 0;
  const { g, of } = setup(["runner", "runner", "chaser", "chaser"], { cpu: level, limit: 300_000, seed: 7 });
  let last = g.players.map((p) => ({ ...p }));
  while (!g.over) {
    const s = performance.now();
    g.tick(g.t + 33);
    worst = Math.max(worst, performance.now() - s);
    g.players.forEach((p, i) => {
      if (p.m !== last[i].m || p.x !== last[i].x || p.y !== last[i].y) moved++;
      visited.add(p.m);
      if (!p.z) assert.ok(world.standable(world.maps[p.m], Math.round(p.x), Math.round(p.y)), `${p.m} ${p.x},${p.y}`);
    });
    last = g.players.map((p) => ({ ...p }));
  }
  assert.equal(of("end").length, 1);
  assert.ok(moved > 1000 && visited.size >= 3, `動き ${moved} マップ ${visited.size}`);
  console.log(level, of("end")[0].winner, of("caught").length + "人", Math.round(g.t / 1000) + "秒", "マップ", visited.size, "最長tick", worst.toFixed(0) + "ms");
});
