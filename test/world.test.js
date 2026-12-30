import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { World, exitsOf } from "../docs/js/world.js";
import { Nav } from "../docs/js/nav.js";

const world = new World(JSON.parse(readFileSync(new URL("../docs/assets/world.json", import.meta.url))));
const nav = new Nav(world);
const start = nav.node(...world.starts.runner);

test("すべての移動先は立てる場所にある", () => {
  const bad = [];
  for (const m of world.maps) if (m) m.events.forEach((e, i) => {
    for (const { to: [map, x, y] } of exitsOf(e))
      if (!world.standable(world.maps[map], x, y)) bad.push(`${m.name}#${i} -> ${world.maps[map].name}(${x},${y})`);
  });
  assert.deepEqual(bad, []);
});

test("開始地点から全マップへ行けて、どこからでも戻れる", () => {
  nav.search([start]);
  const reached = Int32Array.from(nav.dist);
  for (const m of world.maps) if (m && m.id !== world.elevatorMap) {
    let count = 0;
    for (let i = nav.base[m.id]; i < nav.base[m.id] + m.W * m.H; i++) if (reached[i] >= 0) count++;
    assert.ok(count > 50, `${m.name} に着けない (${count})`);
    const sample = reached.indexOf(reached.subarray(nav.base[m.id], nav.base[m.id] + m.W * m.H).find((d) => d >= 0), nav.base[m.id]);
    assert.notEqual(nav.search([sample], { goal: start }), Infinity, `${m.name} から戻れない`);
  }
});

test("出口はどれも歩いて踏める", () => {
  nav.search([start]);
  const bad = [];
  for (const m of world.maps) if (m) m.events.forEach((e, i) => {
    if (!e.door) return;
    for (let y = e.box[1]; y <= e.box[3]; y++) for (let x = e.box[0] - 1; x <= e.box[2]; x++)
      if (x >= 0 && y >= 0 && y < m.H && x < m.W && nav.dist[nav.node(m.id, x, y)] >= 0) return;
    bad.push(`${m.name}#${i} ${e.box}`);
  });
  assert.deepEqual(bad, []);
});

test("道順は 1 歩ずつ canStep を満たす", () => {
  const goal = nav.node(19, ...world.nearestStandable(19, 70, 41));
  const path = nav.path(start, goal);
  assert.ok(path.some((s) => s.kind === "ride"), "島国へは船に乗るはず");
  let prev = nav.place(start);
  for (const s of path) {
    const p = nav.place(s.node);
    if (s.kind === "walk") assert.ok(world.canStep(world.maps[p.map], prev.x, prev.y, p.x - prev.x, p.y - prev.y));
    prev = p;
  }
});
