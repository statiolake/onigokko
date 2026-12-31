# 鬼ごっこ

WebRTCで対戦するブラウザゲーム。最大24人。CPUも追加できる。

## 遊び方

1. 名前を入れて「部屋を立てる」を押す。
2. キャラクターを選ぶ（早い者勝ち）。
3. 「CPUを追加」か「友だちを招待」で相手を増やし、役を決めて「はじめる」。

追う側は20秒たつと動きだし、相手に触れるとつかまえる。制限時間まで1人でも逃げきれば、逃げる側の勝ち。
役を「観戦」にすると、CPU同士の試合も見られる。
ホストは試合のあと、結果画面かロビーからリプレイを保存できる。保存したファイルは、タイトル画面の「リプレイを見る」で再生する。
「つかまったら追う側に加わる」にすると、増え鬼になる。

| キー | 動き |
| --- | --- |
| 矢印 | 移動 |
| Z / Enter / Space | 決定、話す、段差を飛ぶ |
| Esc / X | メニュー（全体マップ、アイテム、スキル）、もどる |
| M | 全体マップ（仲間の居場所と、相手がスキャンされたマップ） |
| 1〜4 | アイテムをすぐに使う（番号は画面の右下） |
| I | アイテムの一覧と説明 |
| H / V | スキル（逃げる側はハイディング、追う側はダッシュ） |

タッチ画面では、画面のパッドとボタンで操作できる。

### 友だちとつなぐ

招待は1人につき1枚。

1. ホストが「友だちを招待」を押し、リンクかコードを送る。
2. 受け取った人が開いて参加し、出てきた返事コードをホストに送る。
3. ホストが返事コードを貼って「つなぐ」を押す。

ロビーの「全員のゲームを最新版にする」で、つないだまま公開中の最新版に切り替わる。

中継サーバー（TURN）は使わないので、回線の組み合わせによってはつながらない。
招待コードと返事コードには接続先のIPアドレスが含まれるため、遊ぶ相手にだけ送ること。

## 動かす

ビルドは不要。`docs/` をHTTPで配信する。

```sh
python3 -m http.server 8000 --directory docs
```

GitHub Pagesでは、Settings → Pages で配信元をブランチの `/docs` にする。

テストはNode.js 22以上で `npm test`。

## 構成

- `docs/js/world.js`、`places.js`: 地形の判定と、扉・船・住人
- `docs/js/game.js`、`rules.js`: 試合の審判とルールの数値
- `docs/js/bot.js`: CPUの体。見る・聞く・歩く・メニューを操作する
- `docs/js/runner.js`、`chaser.js`: 逃げる側と追う側の作戦
- `docs/js/nav.js`、`pursuit.js`: 地図の距離表と、追いかけっこの先読み
- `docs/js/replay.js`: リプレイの記録と再生
- `docs/index.html`、`docs/js/shell.js`: 外側のページ。接続を持ち、`docs/game.html` を枠の中で動かす
- `docs/js/net.js`、`room.js`: 接続と、ホストが持つ部屋
- `docs/js/play.js`、`render.js`、`atlas.js`、`hud.js`、`ui.js`、`input.js`、`audio.js`、`main.js`: 画面と操作

## クレジット

`docs/assets/` の素材は、それぞれの作者の著作物。

- グラフィックと効果音: [WOLF RPGエディター](https://silversecond.com/WolfRPGEditor/) のサンプルゲームに収録されたもの（SmokingWOLF ほか）
  - マップチップ: [ぴぽや](https://pipoya.net/) ほか
  - キャラクター: すう、pochi、たぴす、ウロボロス ほか
  - 効果音: panop、[小森平](http://www.taira-komori.jpn.org/)、[Koya](https://koyakon.net/)、いそおき、くくり ほか
  - このゲームのために加工している。取り出して素材として再配布・販売しないこと。
- BGM（すべてCC0）
  - [Happy Adventure (Loop)](https://opengameart.org/content/happy-adventure-loop) / TinyWorlds
  - [Town Theme RPG](https://opengameart.org/content/town-theme-rpg) / cynicmusic（cynicmusic.com pixelsphere.org）
  - [5 Chiptunes (Action)](https://opengameart.org/content/5-chiptunes-action) より Level 1 / Juhani Junkala
  - [8-Bit Victory Loop](https://opengameart.org/content/8-bit-victory-loop) / Wolfgang_
  - [15 Melodic RPG Chiptunes](https://opengameart.org/content/15-melodic-rpg-chiptunes) より Game Over / Aureolus_Omicron
- 勝敗の効果音（CC0）: [Win Jingle](https://opengameart.org/content/win-jingle) / Fupi、[85 Short music jingles](https://opengameart.org/content/85-short-music-jingles) / Kenney
- フォント: PixelMplus12（M+ FONT LICENSE）
