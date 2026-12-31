// WebRTC でつなぐ。シグナリングサーバーは無く、招待コードと返事コードを人がコピペで運ぶ。
const ICE = [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun.cloudflare.com:3478" }];
const GATHER_MS = 5_000;
const CONNECT_MS = 25_000;
const RETRY_MS = 5_000;
const PREFIX = { invite: "ONI-", reply: "RE-" };

const through = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

export async function encode(kind, data) {
  const packed = await through(new TextEncoder().encode(JSON.stringify(data)), new CompressionStream("deflate-raw"));
  return PREFIX[kind] + btoa(String.fromCharCode(...packed)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export async function decode(kind, text) {
  const code = text.replace(/\s/g, "");
  const label = kind === "invite" ? "招待コード" : "返事コード";
  if (!code.startsWith(PREFIX[kind])) throw new Error(`これは${label}ではありません。「${PREFIX[kind]}」で始まるコードを貼ってください。`);
  try {
    const packed = Uint8Array.from(atob(code.slice(PREFIX[kind].length).replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(await through(packed, new DecompressionStream("deflate-raw"))));
  } catch (cause) {
    throw new Error(`${label}が途中で切れているか、壊れています。もう一度全部コピーしてください。`, { cause });
  }
}

/** 相手 1 人との回線。send(msg, true) は、届かなくても次で追いつく位置情報用 */
class PeerLink {
  constructor(pc) {
    this.pc = pc;
    this.waiting = []; // 受け取る相手がいない間 (ゲームの読み込み直し中) に届いたもの
    this.receiver = null;
    this.onclose = null;
    this.closed = false;
    this.main = pc.createDataChannel("main", { negotiated: true, id: 0 });
    this.fast = pc.createDataChannel("fast", { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
    for (const ch of [this.main, this.fast]) ch.onmessage = (e) => { this.waiting.push(JSON.parse(e.data)); this.#deliver(); };
    this.opened = new Promise((resolve, reject) => {
      this.main.onopen = resolve;
      this.fail = reject;
    });
    this.main.onclose = () => this.close();
    pc.onconnectionstatechange = () => { if (pc.connectionState === "failed" && this.main.readyState === "open") this.close(); };
    addEventListener("pagehide", () => pc.close());
  }

  get onmessage() { return this.receiver; }
  set onmessage(receiver) { this.receiver = receiver; queueMicrotask(() => this.#deliver()); }
  #deliver() { while (this.receiver && this.waiting.length) this.receiver(this.waiting.shift()); }

  send(msg, fast = false) {
    const ch = fast ? this.fast : this.main;
    if (ch.readyState === "open") ch.send(JSON.stringify(msg)); // 切れたことは onclose が一度だけ知らせる
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.pc.close();
    this.fail(new Error("相手とつながりませんでした。回線の組み合わせによっては直接つながらないことがあります。別の回線で試すか、招待コードを作り直してください。"));
    this.onclose?.();
  }
}

const gathered = async (pc) => {
  if (pc.iceGatheringState !== "complete") await new Promise((resolve) => {
    const timer = setTimeout(resolve, GATHER_MS); // 返事の遅い STUN は待たず、集まった分で進む
    pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === "complete") { clearTimeout(timer); resolve(); } };
  });
  if (!pc.localDescription.sdp.includes("a=candidate")) throw new Error("このブラウザから接続先を用意できませんでした。ネットワークの状態を確認してください。");
  return pc.localDescription.sdp;
};

/** ホスト側: 参加者 1 人につき 1 枚 */
export async function createInvite() {
  const pc = new RTCPeerConnection({ iceServers: ICE }), link = new PeerLink(pc);
  const id = crypto.randomUUID().slice(0, 8);
  await pc.setLocalDescription(await pc.createOffer());
  return {
    id, code: await encode("invite", { id, sdp: await gathered(pc) }),
    async accept(reply) {
      await pc.setRemoteDescription({ type: "answer", sdp: reply.sdp });
      const timer = setTimeout(() => link.close(), CONNECT_MS);
      await link.opened;
      clearTimeout(timer);
      return link;
    },
  };
}

/** 参加する側: 招待コードから返事コードと回線を作る。回線はホストが返事を貼ると開く */
export async function answerInvite(text) {
  const { id, sdp } = await decode("invite", text);
  const pc = new RTCPeerConnection({ iceServers: ICE }), link = new PeerLink(pc);
  await pc.setRemoteDescription({ type: "offer", sdp });
  await pc.setLocalDescription(await pc.createAnswer());
  // 返事が人の手で届くまで何分もかかる。ブラウザが先に諦めないよう、相手の宛先を入れ直し続ける
  const candidates = sdp.match(/candidate:.+/g) ?? [];
  const retry = setInterval(() => { for (const candidate of candidates) pc.addIceCandidate({ candidate, sdpMLineIndex: 0 }); }, RETRY_MS);
  link.opened.finally(() => clearInterval(retry));
  return { link, code: await encode("reply", { id, sdp: await gathered(pc) }) };
}

/** ホスト自身も、参加者と同じ形の回線で部屋につなぐ */
export function loopback() {
  const make = () => ({ onmessage: null, onclose: null, close() {} });
  const a = make(), b = make();
  a.send = (msg) => queueMicrotask(() => b.onmessage(structuredClone(msg)));
  b.send = (msg) => queueMicrotask(() => a.onmessage(structuredClone(msg)));
  return [a, b];
}
