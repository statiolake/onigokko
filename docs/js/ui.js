// 試合中のウィンドウ (文章・選択肢・お知らせ)。答えは Promise で返す。
import { playSe } from "./audio.js";

const $ = (id) => document.getElementById(id);
const PAUSE = 250, LETTER = 16;

export class Ui {
  constructor() {
    this.window = null; // 開いているウィンドウ {key(name)}
    $("say").onclick = () => this.key("ok");
  }

  /** ok / cancel / up / down。ウィンドウが受け取ったら true */
  key(name) {
    if (!this.window) return false;
    this.window.key(name);
    return true;
  }

  clear() {
    clearTimeout(this.timer);
    this.window = null;
    $("say").hidden = true;
    $("choice").hidden = true;
  }

  /** 文章を 1 枚出し、決定で閉じる。\. は 1/4 秒の間 */
  say(text) {
    const parts = text.match(/\\\.|[^]/g) ?? [];
    const body = $("say-text");
    body.textContent = "";
    $("say").hidden = false;
    $("say").classList.remove("done");
    return new Promise((resolve) => {
      let i = 0;
      const finish = () => { clearTimeout(this.timer); while (i < parts.length) { if (parts[i] !== "\\.") body.textContent += parts[i]; i++; } $("say").classList.add("done"); };
      const next = () => {
        if (i >= parts.length) return finish();
        const c = parts[i++];
        if (c !== "\\.") body.textContent += c;
        this.timer = setTimeout(next, c === "\\." ? PAUSE : LETTER);
      };
      this.window = { key: (name) => {
        if (name !== "ok" && name !== "cancel") return;
        if (i < parts.length) return finish();
        this.clear();
        resolve();
      } };
      next();
    });
  }

  /** options: [{ label, detail, off }]。選んだ番号、やめたら -1 */
  choose(title, options, start = 0) {
    const list = $("choice-list");
    $("choice-title").textContent = title;
    $("choice-title").hidden = !title;
    $("choice").hidden = false;
    let at = start;
    return new Promise((resolve) => {
      const done = (n) => { this.clear(); resolve(n); };
      const pick = (n) => {
        if (options[n].off) { playSe("buzzer"); return; }
        playSe("enter");
        done(n);
      };
      const rows = options.map((o, n) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = o.label;
        b.classList.toggle("off", !!o.off);
        b.onclick = () => pick(n);
        b.onpointerenter = () => show(n);
        return b;
      });
      const show = (n) => {
        at = n;
        rows.forEach((r, k) => r.classList.toggle("on", k === n));
        rows[n].scrollIntoView({ block: "nearest" });
        $("choice-detail").textContent = options[n].detail ?? "";
        $("choice-detail").hidden = !options[n].detail;
      };
      list.replaceChildren(...rows);
      show(at);
      this.window = { key: (name) => {
        if (name === "ok") pick(at);
        else if (name === "cancel") { playSe("cancel"); done(-1); }
        else if (name === "up" || name === "down") { playSe("cursor"); show((at + (name === "up" ? options.length - 1 : 1)) % options.length); }
      } };
    });
  }

  note(text) {
    const li = document.createElement("li");
    li.textContent = text;
    $("notes").append(li);
    li.onanimationend = () => li.remove();
    while ($("notes").children.length > 4) $("notes").firstChild.remove();
  }
  clearNotes() { $("notes").replaceChildren(); }
}
