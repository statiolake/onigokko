// キーボードと画面のボタンを、同じ「向き」と「合図」にそろえる。
import { USABLE } from "./rules.js";
import { dirOf } from "./world.js";

const ARROWS = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
const SIGNALS = { KeyZ: "ok", Enter: "ok", Space: "ok", KeyX: "cancel", Escape: "cancel", KeyH: "skill", KeyV: "skill", KeyM: "map", KeyI: "items" };
for (let n = 1; n <= USABLE.length; n++) SIGNALS[`Digit${n}`] = SIGNALS[`Numpad${n}`] = `item${n}`; // アイテムを、並び順の番号で直接使う

export class Input {
  constructor(signal) {
    this.held = new Set();
    this.stick = 0;
    addEventListener("keydown", (e) => {
      if (document.body.dataset.screen !== "game" || document.querySelector("dialog[open]") || !document.getElementById("result").hidden || e.metaKey || e.ctrlKey || e.altKey) return;
      const arrow = ARROWS[e.code], name = SIGNALS[e.code];
      if (!arrow && !name) return;
      e.preventDefault();
      if (arrow) { this.held.add(arrow); signal(arrow); }
      else if (!e.repeat) signal(name);
    });
    addEventListener("keyup", (e) => this.held.delete(ARROWS[e.code]));
    addEventListener("blur", () => { this.held.clear(); this.stick = 0; });

    for (const b of document.querySelectorAll("[data-signal]")) b.onpointerdown = (e) => { e.preventDefault(); signal(b.dataset.signal); };
    const pad = document.getElementById("pad");
    const aim = (e) => {
      const r = pad.getBoundingClientRect(), x = e.clientX - r.left - r.width / 2, y = e.clientY - r.top - r.height / 2;
      const slice = Math.round(Math.atan2(y, x) / (Math.PI / 4)) * Math.PI / 4;
      const next = Math.hypot(x, y) < r.width * 0.12 ? 0 : dirOf(Math.round(Math.cos(slice)), Math.round(Math.sin(slice)));
      if (next !== this.stick && (next === 8 || next === 2)) signal(next === 8 ? "up" : "down");
      this.stick = next;
    };
    pad.onpointerdown = (e) => { e.preventDefault(); pad.setPointerCapture(e.pointerId); aim(e); };
    pad.onpointermove = (e) => { if (pad.hasPointerCapture(e.pointerId)) aim(e); };
    pad.onpointerup = pad.onpointercancel = () => { this.stick = 0; };
  }

  /** テンキーの向き。止まっていれば 0 */
  dir() {
    if (this.stick) return this.stick;
    const h = (k) => (this.held.has(k) ? 1 : 0), dx = h("right") - h("left"), dy = h("down") - h("up");
    return dx || dy ? dirOf(dx, dy) : 0;
  }
}
