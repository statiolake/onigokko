import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { World } from "../docs/js/world.js";
import { FAR, Nav } from "../docs/js/nav.js";
import { Game } from "../docs/js/game.js";
import { Bot } from "../docs/js/bot.js";
import { Pursuit } from "../docs/js/pursuit.js";
import { HEAD_START, READY, SCAN_INTERVAL, SCAN_SHIFT } from "../docs/js/rules.js";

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

test("「よーい...」の間はだれも動けず、スタートで逃げる側から動ける", () => {
  const { g } = setup(["runner", "chaser"], { cpu: "hard" }), [r, c] = g.players, at = (p) => [p.m, p.x, p.y];
  const from = [at(r), at(c)];
  assert.equal(g.t, -READY);
  assert.ok(!g.hidden(r));
  run(g, -40);
  assert.deepEqual([at(r), at(c)], from);
  run(g, 5_000);
  assert.notDeepEqual(at(r), from[0]);
  assert.deepEqual(at(c), from[1]);
});

test("追うCPUは、目の前で扉に入った相手を追って中へ入る", () => {
  const { g } = setup(["runner", "chaser"], { cpu: "normal" }), [r, c] = g.players;
  r.bot = null; // 逃げる側は人が動かす
  const door = world.maps[2].events.find((e) => e.door), [m, x, y] = door.door;
  run(g, HEAD_START - 1_000);
  [c.x, c.y] = world.nearestStandable(2, door.box[0], door.box[1] + 14);
  c.bot.reset();
  go(g, 0, 2, ...world.nearestStandable(2, door.box[0], door.box[1]));
  run(g, HEAD_START);
  go(g, 0, m, x, y);
  r.hideUntil = Infinity; // 中の様子は見えない
  run(g, HEAD_START + 6_000);
  assert.equal(c.m, m);
});

test("追うCPUは、目の前で薄くなった相手を見失わない。遠くで隠れていた相手には近づくまで気付かない", () => {
  const chase = (hideFirst) => {
    const { g } = setup(["runner", "chaser"], { cpu: "normal" }), [r, c] = g.players;
    r.bot = null;
    [c.x, c.y] = [48, 50]; c.bot.reset(); c.bot.memory.clear();
    if (hideFirst) r.hideUntil = Infinity;
    go(g, 0, 2, 48, 78);
    run(g, 1_500);
    r.hideUntil = Infinity;
    run(g, 5_000);
    return c.bot.visible.some((q) => q.id === r.id);
  };
  assert.equal(chase(false), true);
  assert.equal(chase(true), false);
});

/** 船やエレベーターを待っている。乗り場にいて、行き先が決まっている */
const riding = (p) => p.bot.moving && (nav.links.get(nav.node(p.m, Math.round(p.x), Math.round(p.y))) ?? []).some((l) => l.kind === "ride");

/** 片方だけ CPU にした 1 対 1 */
const against = (cpu, seed) => {
  const { g } = setup(["runner", "chaser"], { seed });
  const p = g.get(cpu === "runner" ? 0 : 1);
  p.cpu = "hard";
  p.bot = new Bot(g, p);
  return { g, r: g.get(0), c: g.get(1) };
};

test("逃げるCPUは、アシドメールで相手を止めているあいだに、メニューの操作のほかでは立ち止まらない", () => {
  const stills = [];
  for (let seed = 1; seed <= 200 && stills.length < 10; seed++) {
    const { g } = setup(["runner", "chaser"], { cpu: "hard", limit: 600_000, seed: seed * 7919 }), [r, c] = g.players;
    while (!g.over && r.items[25]) g.tick(g.t + 33);
    if (g.over) continue; // 使わずに終わった試合
    let still = 0;
    for (const until = c.frozenUntil; g.t < until && !g.over;) { g.tick(g.t + 33); if (!r.mv && !riding(r) && !r.bot.busy && !g.stuck(r)) still += 33; }
    stills.push(still);
  }
  assert.equal(stills.length, 10, "アシドメールを使う試合が見つからない");
  const mean = stills.reduce((a, b) => a + b) / stills.length;
  assert.ok(mean < 100 && Math.max(...stills) < 1_000, `5 秒のうち立ち止まった時間: ${stills.join(", ")}ms`);
});

test("逃げるCPUは袋小路では待たず、ワープが無いときに居場所を知られたら別のマップへ移る", () => {
  const pursuit = new Pursuit(nav), havens = new Set();
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const { g, r } = against("runner", seed);
    go(g, 1, 17, ...world.nearestStandable(17, 60, 60)); // 追う側は、出発点から離れた北の集落で待っている
    r.bot.memory.clear();
    r.items[26] = 0;
    const settle = () => { run(g, g.t + 1_000); for (let still = 0; still < 6_000 && !g.over; still = r.mv ? 0 : still + 33) g.tick(g.t + 33); }; // 船に乗っている間も待つ
    run(g, 0);
    settle();
    const trap = pursuit.trap[nav.spotOf[nav.node(r.m, r.x, r.y)]];
    assert.ok(trap <= 0.5, `シード ${seed}: マップ ${r.m} の ${r.x},${r.y} は ${trap.toFixed(2)} の割合で出られない`);
    havens.add(`${r.m},${r.x},${r.y}`);
    run(g, Math.max(g.t, HEAD_START + 40_000));
    r.hideUntil = 0;
    g.use(1, 28);
    const { m, t } = r.scan;
    while (r.m === m && g.t < t + 40_000) g.tick(g.t + 33); // 出たあとで追われて戻るのは構わない
    assert.notEqual(r.m, m, `シード ${seed}: 居場所を知られたのに、マップ ${m} から出ない`);
  }
  assert.ok(havens.size >= 4, `待つ場所が ${havens.size} 通りしかない`);
});

test("CPUは、仲間の居場所を画面か全体マップで知る。相手は、スキャンされたマップだけが分かる", () => {
  const { g } = setup(["runner", "chaser", "chaser"]), [r, a, b] = g.players;
  class Mind { think() {} }
  a.cpu = "hard"; a.bot = new Bot(g, a, { chaser: Mind });
  go(g, 0, 17, 60, 60); go(g, 2, 3, 50, 50);
  run(g, 1_000);
  assert.equal(a.bot.friends.size, 0);
  a.bot.readMap();
  assert.ok(a.bot.busy);
  run(g, 3_000);
  assert.deepEqual([a.bot.friends.get(b.id).m, a.bot.friends.has(r.id), a.bot.memory.get(r.id)?.m], [3, false, undefined]);
  run(g, HEAD_START + 1_000);
  g.use(b.id, 28);
  a.bot.readMap();
  run(g, g.t + 2_000);
  const { m, x } = a.bot.memory.get(r.id);
  assert.deepEqual([a.bot.friends.has(r.id), m, x], [false, 17, undefined]);
});

test("CPUに見えるのは、人の画面に映る範囲。マップの端では、カメラが止まるぶん反対側が広く見える", () => {
  const chaser = setup(["runner", "chaser"], { cpu: "hard" }).g.players[1];
  const see = (from, to) => { Object.assign(chaser, from); return chaser.bot.sees(to); };
  // 島国は 200×120 半マス
  assert.equal(see({ m: 19, x: 0, y: 60 }, { m: 19, x: 79, y: 60 }), true, "左端からは、右へ画面いっぱい");
  assert.equal(see({ m: 19, x: 0, y: 60 }, { m: 19, x: 81, y: 60 }), false);
  assert.equal(see({ m: 19, x: 198, y: 60 }, { m: 19, x: 121, y: 60 }), true, "右端からは、左へ画面いっぱい");
  assert.equal(see({ m: 19, x: 100, y: 60 }, { m: 19, x: 139, y: 89 }), true, "中央では、自分のまわり");
  assert.equal(see({ m: 19, x: 100, y: 60 }, { m: 19, x: 145, y: 60 }), false);
  assert.equal(see({ m: 8, x: 2, y: 2 }, { m: 8, x: 57, y: 28 }), true, "画面より小さいマップは全部");
});

test("逃げるCPUは、いまいる所がいちばん良ければ、隣と行き来せずに留まる", () => {
  const { g } = setup(["runner", "chaser"], { cpu: "hard" }), [r, c] = g.players;
  c.bot = null; // 壁の向こうに見えたまま動かない
  run(g, HEAD_START - 1_000);
  [r.m, r.x, r.y] = [17, 133, 30]; r.items = {};
  r.bot.reset();
  go(g, 1, 17, 112, 46);
  run(g, HEAD_START + 3_000);
  let walked = 0;
  while (g.t < HEAD_START + 13_000) { const { x, y } = r; g.tick(g.t + 33); walked += Math.hypot(r.x - x, r.y - y); }
  assert.ok(r.bot.visible.length, "相手が見えている");
  assert.ok(walked < 8, `10 秒で ${walked.toFixed(0)} 半マス歩いた`);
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

test("定時のスキャンは目安の前後にずれ、参加者に届くのは目安だけ", () => {
  const shifts = Array.from({ length: 40 }, (_, seed) => {
    const { g } = setup(["runner", "chaser"], { seed: seed * 7919 + 1 });
    assert.equal(g.snapshot().next, HEAD_START + SCAN_INTERVAL);
    return g.nextScan - g.snapshot().next;
  });
  assert.ok(shifts.every((d) => Math.abs(d) <= SCAN_SHIFT));
  assert.ok(Math.min(...shifts) < -SCAN_SHIFT / 2 && Math.max(...shifts) > SCAN_SHIFT / 2, `${shifts.map(Math.round)}`);
});

test("追うCPUは、まっすぐ逃げる相手にダッシュで追いつく", () => {
  const times = Array.from({ length: 8 }, (_, seed) => {
    const { g } = setup(["runner", "chaser"], { cpu: "hard", seed: seed * 7919 + 1 }), [r, c] = g.players;
    r.bot = null;
    go(g, 0, 17, 32, 4);
    run(g, HEAD_START - 100);
    Object.assign(c, { m: 17, x: 20, y: 4 });
    c.bot.reset();
    const from = g.t;
    while (!g.over && g.t < from + 5_000) { g.move(0, { epoch: r.epoch, m: 17, x: 32 + (g.t - from) * 0.015, y: 4, d: 6, mv: 1, z: 0 }); g.tick(g.t + 33); }
    return Math.round(g.t - from);
  });
  assert.ok(Math.max(...times) < 2_500, `つかまえるまでのミリ秒 ${times}`);
});

test("2分ごとのスキャンと、30秒たってからのスキャナワープ。飛べる相手がいなければ減らない", () => {
  const { g, of } = setup(["runner", "chaser"]);
  go(g, 0, 3, 50, 50);
  run(g, HEAD_START + 100);
  g.use(1, 26); assert.match(of("say").at(-1).text, /ワープできる相手がいません/);
  run(g, HEAD_START + SCAN_INTERVAL + SCAN_SHIFT + 100);
  assert.equal(of("scan").length, 2);
  g.use(1, 26); assert.match(of("say").at(-1).text, /ワープできる相手がいません/);
  assert.equal(g.get(1).items[26], 3);
  go(g, 0, 19, 20, 40);
  run(g, g.t + 31_000);
  g.use(1, 26);
  assert.equal(g.get(1).m, 3);
  assert.ok(of("place").at(-1).effect);
});

test("隠れている相手の位置はスキャン結果に載らない", () => {
  const { g, of } = setup(["runner", "chaser"]);
  go(g, 0, 3, 50, 50);
  run(g, HEAD_START + 100);
  g.skill(0); g.use(1, 28);
  assert.deepEqual(Object.keys(of("scan").at(-1).scan).sort(), ["hidden", "t"]);
  g.use(1, 26); assert.match(of("say").at(-1).text, /ワープできる相手がいません/);
});

test("アシドメールは、同じマップの隠れていないいちばん近い相手に効き、いなければ減らない", () => {
  const { g, of } = setup(["runner", "chaser", "chaser", "chaser", "runner"]);
  run(g, HEAD_START + 100);
  const held = () => g.players.filter((p) => g.t < p.frozenUntil).map((p) => p.id);
  go(g, 0, 3, 50, 50); go(g, 1, 3, 50, 60); go(g, 2, 3, 50, 54); go(g, 3, 2, 48, 50); go(g, 4, 3, 50, 52);
  g.use(0, 25);
  assert.deepEqual(held(), [2]);
  assert.equal(g.get(0).items[25], 0);

  g.get(0).hideUntil = Infinity; g.get(4).hideUntil = Infinity;
  g.use(1, 25);
  assert.deepEqual(held(), [2]);
  assert.match(of("say").at(-1).text, /相手がいません/);
  assert.equal(g.get(1).items[25], 1);
});

test("スキャナワープは、飛べる相手のうちのだれかがいたマップへ飛ぶ", () => {
  const maps = new Set();
  for (let seed = 1; seed <= 20; seed++) {
    const { g } = setup(["chaser", "runner", "runner", "runner", "runner"], { seed });
    go(g, 1, 3, 50, 50); go(g, 2, 19, 20, 40); go(g, 3, 17, ...world.nearestStandable(17, 60, 60)); go(g, 4, 2, 48, 78);
    run(g, HEAD_START + 100);
    run(g, HEAD_START + SCAN_INTERVAL + SCAN_SHIFT + 100);
    g.get(3).scan = { t: g.t, hidden: true };
    run(g, g.t + 31_000);
    g.get(4).scan = { ...g.get(4).scan, t: g.t };
    g.use(0, 26);
    maps.add(g.get(0).m);
  }
  assert.deepEqual([...maps].sort((a, b) => a - b), [3, 19]);
});

test("スキャナワープの着地点は、マップのあちこちに散らばり、どこからでも出られる", () => {
  const { g } = setup(["runner", "chaser"]), p = g.get(0), [hm, hx, hy] = world.starts.runner, home = nav.nodeNear(hm, hx, hy);
  for (const { id, W, H } of world.maps.filter((m) => m && m.id !== world.elevatorMap)) {
    const quarters = new Set(), spots = new Set();
    for (let k = 0; k < 300; k++) {
      g.warp(p, id);
      assert.equal(p.m, id);
      const node = nav.node(id, p.x, p.y);
      assert.ok(world.standable(world.maps[id], p.x, p.y) && !nav.isDoor[node], `マップ${id} の (${p.x},${p.y})`);
      quarters.add((p.x * 2 > W) + (p.y * 2 > H) * 2); spots.add(nav.spotOf[node]);
    }
    for (const s of spots) assert.ok(nav.dist(nav.spots[s].node, nav.spotOf[home]) < FAR && nav.dist(home, s) < FAR, `マップ${id} の出られない場所`);
    assert.ok(quarters.size > 1, `マップ${id} の着地点が片寄っている`);
  }
  g.warp(p, world.elevatorMap);
  assert.equal(p.m, 22);
});

test("ポインターは、同じマップに隠れていない相手がいなければ減らない", () => {
  const { g, of } = setup(["runner", "chaser"]);
  run(g, HEAD_START + 100);
  go(g, 0, 3, 50, 50); go(g, 1, 2, 48, 50);
  g.use(0, 29);
  assert.match(of("say").at(-1).text, /相手がいません/);
  assert.equal(g.get(0).items[29], 3);
  go(g, 1, 3, 50, 60);
  g.use(0, 29);
  assert.ok(g.get(0).pointer.until > g.t);
  assert.equal(g.get(0).items[29], 2);
});

test("アシドメールは5秒動きを止める", () => {
  const { g } = setup(["runner", "chaser"]);
  go(g, 0, 3, 50, 50);
  run(g, HEAD_START + 100);
  go(g, 1, 3, 50, 60);
  g.use(0, 25);
  assert.ok(g.stuck(g.get(1)));
  run(g, g.t + 5_100);
  assert.ok(!g.stuck(g.get(1)));
});

test("強制移動の前に送られた位置は捨て、壊れた位置は例外にする", () => {
  const { g } = setup(["runner", "chaser"]);
  const old = g.get(0).epoch;
  g.warp(g.get(0), 3);
  g.move(0, { epoch: old, m: 2, x: 48, y: 79, d: 2, mv: 0, z: 0 });
  assert.equal(g.get(0).m, 3);
  assert.throws(() => go(g, 0, 3, NaN, 5), /壊れた位置/);
});

test("増え鬼で役が変わり続けても、CPUだけの試合が最後まで進む", () => {
  for (const cpu of ["easy", "normal", "hard"]) for (let seed = 1; seed <= 20; seed++) {
    const { g } = setup(["runner", "runner", "runner", "chaser"], { cpu, caught: "join", limit: 300_000, seed: seed * 31 });
    run(g, Infinity);
    assert.ok(g.over);
  }
});

for (const level of ["easy", "normal", "hard"]) test(`CPU (${level}) だけで試合が進み、規則どおりの場所だけを歩く`, () => {
  let moved = 0, visited = new Set(), worst = 0;
  const { g, of } = setup(["runner", "runner", "chaser", "chaser"], { cpu: level, limit: 300_000, seed: 7 });
  let last = g.players.map((p) => ({ ...p }));
  const onDoor = g.players.map(() => 0);
  while (!g.over) {
    const s = performance.now();
    g.tick(g.t + 33);
    worst = Math.max(worst, performance.now() - s);
    g.players.forEach((p, i) => {
      if (p.m !== last[i].m || p.x !== last[i].x || p.y !== last[i].y) moved++;
      visited.add(p.m);
      const door = Number.isInteger(p.x) && Number.isInteger(p.y) && nav.doorAt(nav.node(p.m, p.x, p.y));
      onDoor[i] = !p.caught && door && p.x === last[i].x && p.y === last[i].y ? onDoor[i] + 33 : 0;
      assert.ok(onDoor[i] < 500, `${p.name} が扉の上で止まっている`);
      if (!p.z) assert.ok(world.standable(world.maps[p.m], Math.round(p.x), Math.round(p.y)), `${p.m} ${p.x},${p.y}`);
    });
    last = g.players.map((p) => ({ ...p }));
  }
  assert.equal(of("end").length, 1);
  assert.ok(moved > 1000 && visited.size >= 3, `動き ${moved} マップ ${visited.size}`);
  console.log(level, of("end")[0].winner, of("caught").length + "人", Math.round(g.t / 1000) + "秒", "マップ", visited.size, "最長tick", worst.toFixed(0) + "ms");
});

test("扉へ踏み込む途中で近くへの道を選び直しても、移った先で前のマップの道を歩かない", () => {
  const { g } = setup(["runner", "chaser"]), [r] = g.players, door = nav.exits.find((e) => e.kind === "warp" && nav.mapOf[e.to] !== e.m);
  const inside = door.sources.find((n) => nav.beside.subarray(n * 8, n * 8 + 8).some((j) => j >= 0 && !nav.isDoor[j]));
  const outside = [...nav.beside.subarray(inside * 8, inside * 8 + 8)].find((j) => j >= 0 && !nav.isDoor[j]);
  let plan = () => {};
  class Mind { think() { plan(); } }
  r.cpu = "hard"; r.bot = new Bot(g, r, { runner: Mind });
  g.t = 0; r.frozenUntil = 0;
  Object.assign(r, { m: door.m, x: nav.xOf[outside], y: nav.yOf[outside] });
  r.bot.reset();
  r.bot.level = { ...r.bot.level, think: 20 }; // 1 歩のあいだに必ず考え直す
  plan = () => { if (r.m === door.m) r.bot.approach(r.bot.node === inside ? outside : inside); };
  run(g, 3_000, 5);
  assert.deepEqual([r.m, r.x, r.y], [nav.mapOf[door.to], nav.xOf[door.to], nav.yOf[door.to]]);
});
