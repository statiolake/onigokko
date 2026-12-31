// 試合中のウィンドウ (文章・選択肢・お知らせ)。答えは Promise で返す。
import { playSe } from "./audio.js";

const $ = (id) => document.getElementById(id);
const LINES = 8, MOST = 14, FRESH = 10_000; // 右上に残す行数。一度にたくさん起きたときは、FRESH ミリ秒のあいだ MOST 行まで出す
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
    $("atlas").hidden = true;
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

  /** options: [{ label, count, key, detail, off }]。選んだ番号、やめたら -1 */
  choose(title, options, start = 0) {
    const list = $("choice-list");
    $("choice-title").textContent = title;
    $("choice-title").hidden = !title;
    $("choice").hidden = false;
    const detailed = options.some((o) => o.detail); // 説明つきの一覧は、選ぶ行で大きさが変わらないよう幅も高さも決めておく
    $("choice").classList.toggle("detailed", detailed);
    $("choice-detail").hidden = !detailed;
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
        b.append(Object.assign(document.createElement("span"), { textContent: o.label }));
        if (o.count) b.append(Object.assign(document.createElement("span"), { textContent: o.count }));
        if (o.key) b.append(Object.assign(document.createElement("kbd"), { textContent: o.key }));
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

  /** 全体マップ。閉じるまで待つ。onpress には、押した位置を渡す */
  atlas(onpress) {
    $("atlas").hidden = false;
    return new Promise((resolve) => {
      const close = () => { this.clear(); resolve(); };
      $("atlas").onclick = (e) => { onpress(e); close(); };
      this.window = { key: (name) => { if (["ok", "cancel", "map"].includes(name)) { playSe("cancel"); close(); } } };
    });
  }
  get atlasOpen() { return !$("atlas").hidden; }

  /** 自分への知らせ。試合中は右上に、ロビーでは画面の隅に出す */
  note(text) {
    if (document.body.dataset.screen === "game") return this.log("news", text);
    const li = document.createElement("li");
    li.textContent = text;
    $("notes").append(li);
    li.onanimationend = () => li.remove();
    while ($("notes").children.length > 4) $("notes").firstChild.remove();
  }
  /** 右上に出来事を足す。parts は文字か { name, role }。kind: "catch" はつかまえた記録、"catch mine" は自分が関わったもの、"news" はほかの知らせ。新しいものは残り、古いものから消える */
  log(kind, ...parts) {
    const li = document.createElement("li");
    li.className = kind;
    for (const part of parts) {
      if (typeof part === "string") { li.append(part); continue; }
      const b = Object.assign(document.createElement("b"), { textContent: part.name });
      b.dataset.role = part.role;
      li.append(b);
    }
    const now = performance.now(), log = $("log");
    li.dataset.at = now;
    log.append(li);
    while (log.children.length > MOST) log.firstChild.remove();
    for (const old of [...log.children].slice(0, -LINES)) {
      if (old.classList.contains("old")) continue;
      old.style.animationDelay = `${Math.max(0, FRESH - (now - old.dataset.at))}ms`;
      old.classList.add("old");
      old.onanimationend = () => old.remove();
    }
  }
  clearNotes() { $("notes").replaceChildren(); $("log").replaceChildren(); }
}
