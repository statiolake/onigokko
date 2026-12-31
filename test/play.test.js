import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { World } from "../docs/js/world.js";

// 画面の代わり。書き込まれても何もしない
const blank = () => ({ textContent: "", hidden: false, classList: { toggle() {} }, getAnimations: () => [], animate() {} });
globalThis.document = { getElementById: blank };
globalThis.Audio = class { cloneNode() { return this; } play() {} pause() {} };
const { Play } = await import("../docs/js/play.js");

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
