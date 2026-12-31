// 外側のページ。友だちとの回線を持ち、ゲームは枠 (game.html) の中で動かす。
// 枠だけを読み込み直せば、つないだままゲームを最新版にできる。このファイルと net.js は、ページごと開き直すまで古いまま残る。
import { answerInvite, createInvite } from "./net.js";

window.shell = {
  createInvite, answerInvite,
  invites: new Map(), // 返事を待っている招待
  inRoom: false,
  report: null, // エラーの見せ方。枠の中が決める
  kept: null, // 読み込み直しをまたいで持ち越すもの { state: JSON の文字列, links: 相手の id -> 回線 }
};

// 回線の知らせから呼ばれた処理のエラーは、こちら側に届く
addEventListener("error", (e) => shell.report?.(e.error ?? e.message));
addEventListener("unhandledrejection", (e) => shell.report?.(e.reason));
// 部屋はページごとリロードすると戻れないので、離れる前にブラウザに確認させる
addEventListener("beforeunload", (e) => { if (shell.inRoom) e.preventDefault(); });

const frame = Object.assign(document.createElement("iframe"), { src: "game.html", title: "鬼ごっこ", allow: "autoplay; clipboard-write; clipboard-read" });
frame.onload = () => frame.contentWindow.focus();
document.body.append(frame);
