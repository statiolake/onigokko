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

/** count: 初期の所持数 (スキャナーは減らない)。target: 相手を 1 人選ぶ */
export const ITEMS = {
  24: { name: "スキャナー", text: "相手の位置を取得できる。2分に1回更新される。", count: 1, keep: true },
  25: { name: "アシドメール", text: "相手を数秒間動けなくする。", count: 1, target: true },
  26: { name: "スキャナワープ", text: "相手の前回スキャン位置までワープできる。\n条件がいろいろあって、失敗時はなくなるので注意。", count: 10, target: true },
  27: { name: "赤外線レーダー", text: "相手が「このマップで」ハイディングしているかを見破る。", count: 10 },
  28: { name: "ドローン", text: "相手の位置をスキャンしてくる。\n例のごとくハイディングは不可。", count: 10, target: true },
  29: { name: "ポインター", text: "相手の位置を指し示す。20秒間有効。\nハイディングは見破れない。", count: 10, target: true },
};
/** アイテム画面に並ぶ順 */
export const USABLE = Object.keys(ITEMS).map(Number).filter((id) => !ITEMS[id].keep);
/** スキャナーは 1 枚に 3 人ぶん、時刻は 30 秒刻みで出る */
export const SCANS_PER_PAGE = 3;
export const scanAge = (ms) => Math.floor(ms / 30_000) * 30_000;
export const MAX_PLAYERS = 8;
export const NAME_MAX = 10;
export const ROLE = { runner: "逃げる", chaser: "追う" };
/** ロビーで選べる役。観戦は試合に出ない */
export const SEAT = { ...ROLE, watcher: "観戦" };
