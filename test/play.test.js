import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "./browser.js";
import { World } from "../docs/js/world.js";
import { Play } from "../docs/js/play.js";

const world = new World(JSON.parse(readFileSync(new URL("../docs/assets/world.json", import.meta.url))));
const quiet = { clear() {}, clearNotes() {}, note() {}, log() {}, atlasOpen: false };

/** (m, x, y) に立ち、keys の [向き, ミリ秒] を順に押して、いたマップを順に返す */
function walk(m, x, y, keys) {
  let dir = 0;
  const play = new Play({ world, renderer: { draw() {} }, atlas: null, ui: quiet, hud: { draw() {} }, input: { dir: () => dir }, link: { send() {} }, start: { you: 1, settings: { limit: 0, caught: "watch" }, players: [{ id: 1, name: "a", role: "runner" }] } });
  play.receive({ type: "me", role: "runner", caught: false, items: {}, hideUntil: 0, hideReady: 0, dashUntil: 0, dashReady: 0, frozenUntil: 0, pointer: null });
  play.t = 1;
  play.receive({ type: "place", epoch: 1, m, x, y });
  const maps = [m];
  let now = 0;
  for (const [d, ms] of keys) {
    dir = d;
    for (let t = 0; t < ms; t += 16) { play.frame(16, now += 16); if (play.map.id !== maps.at(-1)) maps.push(play.map.id); }
  }
  return maps;
}

test("階段では、押しっぱなしにしても来た階へ戻らない。離して押し直せば戻る", () => {
  let stairs = 0;
  for (const m of world.maps.filter(Boolean)) for (const e of m.events) {
    if (!e.door || world.maps[e.door[0]].name === m.name) continue;
    for (const [dir, dy] of [[2, 1], [8, -1]]) {
      const x = e.box[0] + 1, y = dy > 0 ? e.box[1] - 1 : e.box[3] + 1; // 扉の 1 歩手前
      if (!world.standable(m, x, y) || !world.canStep(m, x, y, 0, dy)) continue;
      const maps = walk(m.id, x, y, [[dir, 3_000]]);
      assert.ok(maps.length < 3 || maps[2] !== m.id, `${m.name} の ${x},${y} から ${dir} の向きで ${maps}`);
      stairs++;
    }
  }
  assert.ok(stairs >= 20, `調べた扉が ${stairs} か所しかない`);
  assert.deepEqual(walk(5, 3, 46, [[2, 2_000]]), [5, 6]);
  assert.deepEqual(walk(5, 3, 46, [[2, 2_000], [0, 50], [2, 500]]), [5, 6, 5]);
});

test("デパートの階段を、5階から1階まで降りられる", () => {
  const down = [[8, 600], [0, 50], [2, 400]];
  assert.deepEqual(walk(26, 7, 11, [...down, ...[1, 2, 3].flatMap(() => [[6, 300], ...down])]), [26, 25, 24, 23, 22]);
  assert.deepEqual(walk(26, 111, 11, [...down, ...[1, 2, 3].flatMap(() => [[4, 260], ...down])]), [26, 25, 24, 23, 22]);
});

test("ポインターの矢印は、いまいちばん近い相手を指し、いなくなると消える", () => {
  let pointer;
  const players = [["a", "runner"], ["b", "chaser"], ["c", "chaser"], ["d", "runner"]].map(([name, role], i) => ({ id: i + 1, name, role }));
  const play = new Play({ world, renderer: { draw: (o) => { pointer = o.pointer; } }, atlas: null, ui: quiet, hud: { draw() {} }, input: { dir: () => 0 }, link: { send() {} }, start: { you: 1, settings: { limit: 0, caught: "watch" }, players } });
  play.receive({ type: "me", role: "runner", caught: false, items: {}, hideUntil: 0, hideReady: 0, dashUntil: 0, dashReady: 0, frozenUntil: 0, pointer: { until: 50_000 } });
  play.receive({ type: "place", epoch: 1, m: 2, x: 48, y: 79 });
  const CHASER = 16, CAUGHT = 8, HIDDEN = 1;
  let t = 30_000, now = 0;
  /** b と c をそれぞれ [マップ, x, 印] に置いて 1 秒たったときの矢印の向き。右は 0、左は 180、出ていなければ null */
  const aim = (b, c) => {
    for (let k = 0; k < 10; k++) {
      play.receive({ type: "snap", t: t += 100, next: 500_000, players: [[1, 2, 48, 79, 2, 0, 0, 0], [2, b[0], b[1], 79, 2, 0, 0, CHASER | b[2]], [3, c[0], c[1], 79, 2, 0, 0, CHASER | c[2]], [4, 2, 50, 79, 2, 0, 0, 0]] });
      play.frame(16, now += 16);
    }
    for (let k = 0; k < 60; k++) play.frame(16, now += 16);
    return pointer && Math.round(Math.abs(pointer.angle) * 180 / Math.PI);
  };
  assert.equal(aim([2, 58, 0], [2, 28, 0]), 0);
  assert.equal(aim([2, 78, 0], [2, 38, 0]), 180, "近いほうへ移る");
  assert.equal(aim([2, 78, 0], [2, 38, HIDDEN]), 0, "隠れた相手は指さない");
  assert.equal(aim([2, 78, CAUGHT], [2, 38, HIDDEN]), null);
  assert.equal(aim([5, 78, 0], [5, 38, 0]), null, "別のマップへ行った");
});

test("スキャンの結果は、定時なら相手全員のぶん、ドローンなら調べた 1 人のぶんが右上に出る", () => {
  const lines = [], ui = { ...quiet, log: (kind, ...parts) => lines.push(parts.map((p) => p.name ?? p).join("")) };
  const players = [["a", "runner"], ["b", "runner"], ["c", "chaser"], ["d", "chaser"], ["e", "chaser"], ["f", "chaser"]].map(([name, role], i) => ({ id: i + 1, name, role }));
  const play = new Play({ world, renderer: { draw() {} }, atlas: null, ui, hud: { draw() {} }, input: { dir: () => 0 }, link: { send() {} }, start: { you: 1, settings: { limit: 0, caught: "watch" }, players } });
  play.receive({ type: "me", role: "runner", caught: false, items: {}, hideUntil: 0, hideReady: 0, dashUntil: 0, dashReady: 0, frozenUntil: 0, pointer: null });
  play.receive({ type: "place", epoch: 1, m: 2, x: 48, y: 79 });
  play.receive({ type: "snap", t: 130_000, next: 500_000, players: players.map(({ id, role }) => [id, 2, 48, 79, 2, 0, 0, role === "chaser" ? 16 : 0]) });
  for (const [id, m] of [[1, 2], [2, 2], [3, 2], [4, 5], [5, 2], [6, null]]) play.receive({ type: "scan", id, scan: m === null ? { t: 130_000, hidden: true } : { t: 130_000, m, x: 1, y: 1, hidden: false } });
  play.receive({ type: "scanned" });
  assert.deepEqual(lines, ["位置情報が更新された", `c、e：${world.maps[2].name}`, `d：${world.maps[5].name}`, "f：不明"]);
  play.receive({ type: "scanned", drone: 4 });
  assert.equal(lines.at(-1), `ドローン　d：${world.maps[5].name}`);
});

test("通り道の入口から 1 マスずれていても、寄って入る。両側に同じだけ開いた柱の前では寄らない", () => {
  let gaps = 0, posts = 0;
  for (const m of world.maps.filter(Boolean)) for (let y = 1; y < m.H - 1; y++) for (let x = 3; x < m.W - 4; x++) for (const [dir, dy] of [[2, 1], [8, -1]]) {
    const enters = (at) => world.canStep(m, at, y, 0, dy);
    if (![-2, -1, 1, 2].every((k) => world.canStep(m, x + k - Math.sign(k), y, Math.sign(k), 0)) || world.facing(m, x, y, dir)) continue;
    if (!enters(x) && !enters(x - 1) && !enters(x + 1) && enters(x - 2) && enters(x + 2)) { posts++; assert.equal(world.aside(m, x, y, 0, dy, 2), null); }
    if (enters(x) || enters(x - 1) || enters(x + 1) || enters(x - 2) || !enters(x + 2)) continue;
    gaps++;
    assert.deepEqual(world.aside(m, x, y, 0, dy, 2), [1, 0], `${m.name} の ${x},${y}`);
  }
  assert.ok(gaps > 50 && posts > 5, `入口 ${gaps}、柱 ${posts}`);
});
