// ルールの数値。時間はミリ秒。
/** 「よーい...」の長さ。試合の時刻は -READY から始まり、0 で逃げる側が動ける */
export const READY = 3_000;
/** 追う側が動きだす時刻 */
export const HEAD_START = 20_000;
export const SCAN_INTERVAL = 120_000;
export const HIDE = { time: 30_000, cool: 20_000 };
export const DASH = { time: 15_000, cool: 20_000 };
export const FREEZE = 5_000;
export const POINTER_TIME = 20_000;
export const WARP_MIN_AGE = 30_000;
/** 1 秒に進む歩数 (1 歩 = 半マス = 8px) */
export const SPEED = { normal: 15, hide: 11.25, dash: 26.25 };

/** count: 初期の所持数 (スキャナーは減らない)。相手は選ばず、使うとすぐ効く */
export const ITEMS = {
  24: { name: "スキャナー", text: "相手の位置を取得できる。2分に1回更新される。", count: 1, keep: true },
  25: { name: "アシドメール", text: "同じマップにいる、いちばん近い相手を\n数秒間動けなくする。", count: 1 },
  26: { name: "スキャナワープ", text: "だれかの前回スキャン位置へワープする。\n30秒以上前の位置だけが対象。", count: 3 },
  28: { name: "ドローン", text: "だれか1人の位置をスキャンしてくる。\n例のごとくハイディングは不可。", count: 5 },
  29: { name: "ポインター", text: "同じマップにいる、いちばん近い相手を\n20秒間指し示す。ハイディングは見破れない。", count: 3 },
};
/** アイテム画面に並ぶ順 */
export const USABLE = Object.keys(ITEMS).map(Number).filter((id) => !ITEMS[id].keep);
/** スキャナーは 1 枚に 3 人ぶん、時刻は 30 秒刻みで出る */
export const SCANS_PER_PAGE = 3;
export const scanAge = (ms) => Math.floor(ms / 30_000) * 30_000;
export const MAX_PLAYERS = 24;
export const NAME_MAX = 10;
export const ROLE = { runner: "逃げる", chaser: "追う" };
/** ロビーで選べる役。観戦は試合に出ない */
export const SEAT = { ...ROLE, watcher: "観戦" };
