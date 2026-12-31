// 試合中、画面の四隅に出し続ける情報。左上に時間と場所、右上に人数、左下に自分とスキル、右下に持ち物。
import { ITEMS, USABLE } from "./rules.js";

const $ = (id) => document.getElementById(id);
const set = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };

export class Hud {
  /** face(chara): 顔のキャンバスを作る */
  constructor(face) {
    this.face = face;
    $("bag").replaceChildren(...USABLE.map((id, i) => {
      const li = document.createElement("li"), part = (tag, textContent) => Object.assign(document.createElement(tag), { textContent });
      li.dataset.signal = `item${i + 1}`; // 押しても使える (input.js)
      li.append(part("kbd", i + 1), part("span", ITEMS[id].name), part("b", ""));
      return li;
    }));
  }

  /**
   * timer: { label, text } か null。countdown: 中央に大きく出す秒数。place: マップの名前。runners: 逃走者の人数。frozen: 動けない残り秒数 (0 なら動ける)
   * who: { chara, name, role } 自分か、見ている相手。watching: 見ているだけか
   * skill: { key, name, state: "ready" | "using" | "cooling", fill: 0〜1, left: 秒 } と items: 個数。見ているだけなら使わない
   * under: 画面の下の隅で、人と重なる側 ("left" | "right" | "")
   */
  draw({ timer, countdown, place, runners, frozen, who, watching, skill, items, under }) {
    $("timer").hidden = !timer;
    if (timer) { set("timer-label", timer.label); set("timer-text", timer.text); }
    set("place", place);
    set("runners", String(runners));
    set("countdown", countdown);
    $("frozen").hidden = !frozen;
    if (frozen) set("frozen-left", String(frozen));

    $("self").hidden = !who;
    if (who) {
      if (this.chara !== who.chara) { this.chara = who.chara; $("face").replaceChildren(this.face(who.chara)); }
      set("self-name", who.name);
      $("self").dataset.role = who.role;
      $("self").classList.toggle("under", under === "left");
    }
    $("watching").hidden = !watching;
    $("skill").hidden = $("bag").hidden = watching;
    if (watching) return;
    set("skill-key", skill.key); set("skill-name", skill.name); set("skill-left", skill.state === "ready" ? "" : String(skill.left));
    $("skill").dataset.state = skill.state;
    $("skill-fill").style.width = `${Math.round(skill.fill * 1000) / 10}%`;
    $("bag").classList.toggle("under", under === "right");
    USABLE.forEach((id, i) => {
      const li = $("bag").children[i], count = String(items[id]);
      if (li.lastChild.textContent !== count) li.lastChild.textContent = count;
      li.classList.toggle("none", !items[id]);
    });
  }
}
