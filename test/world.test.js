import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { World, exitsOf } from "../docs/js/world.js";
import { FAR, Nav } from "../docs/js/nav.js";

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

/** 立って歩けるマスのうち、開始地点から行けるもの */
const home = nav.distances(start), reached = nav.spots.map((s, i) => ({ ...s, i })).filter((s) => !s.door && home[s.i] < FAR);

test("開始地点から全マップへ行けて、どこからでも戻れる", () => {
  for (const m of world.maps) if (m && m.id !== world.elevatorMap) {
    const here = reached.filter((s) => s.m === m.id);
    assert.ok(here.length > 5, `${m.name} に着けない (${here.length})`);
    for (const s of here) assert.ok(nav.dist(s.node, nav.spotOf[start]) < FAR, `${m.name} の ${s.x},${s.y} から戻れない`);
  }
});

test("出口はどれも歩いて踏める", () => {
  const bad = nav.exits.filter((e) => !reached.some((s) => s.m === e.m && e.reach[nav.row[s.node]] < FAR));
  assert.deepEqual(bad.map((e) => `${world.maps[e.m].name} -> ${world.maps[nav.mapOf[e.to]].name}`), []);
});

test("道順は 1 歩ずつ canStep を満たし、長さは距離の表と合う", () => {
  const cost = (from, { node, kind }) => (kind === "walk" ? (nav.xOf[node] !== nav.xOf[from] && nav.yOf[node] !== nav.yOf[from] ? 7 : 5) : nav.links.get(from).find((l) => l.to === node && l.kind === kind).cost);
  const kinds = new Set();
  for (const goal of reached.filter((_, k) => k % 97 === 0)) {
    let at = start, length = 0;
    for (let s; (s = nav.next(at, goal.i)); at = s.node) {
      const p = nav.place(at), q = nav.place(s.node);
      if (s.kind === "walk") assert.ok(world.canStep(world.maps[p.map], p.x, p.y, q.x - p.x, q.y - p.y));
      kinds.add(s.kind); length += cost(at, s);
    }
    assert.equal(at, goal.node);
    assert.equal(length, home[goal.i]);
  }
  assert.ok(kinds.has("ride") && kinds.has("warp"), "島国へは船に乗るはず");
});

test("扉の先は行き止まりではなく、扉を踏まずに歩いて出られる", () => {
  for (const m of world.maps.filter(Boolean)) for (const e of m.events) {
    if (!e.door) continue;
    const open = new Set([nav.node(...e.door)]);
    for (const n of open) for (const to of nav.beside.subarray(n * 8, n * 8 + 8)) if (to >= 0 && !nav.isDoor[to] && open.size < 100) open.add(to);
    assert.ok(open.size >= 100, `${m.name} から ${world.maps[e.door[0]].name} の ${e.door.slice(1)}`);
  }
});
