// ブラウザの代わり。画面に書き込まれても、音を鳴らされても、何もしない
const blank = () => ({ textContent: "", hidden: false, classList: { toggle() {} }, getAnimations: () => [], animate() {} });
globalThis.document = { getElementById: blank };
const node = () => ({ gain: { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {} }, connect: (to) => to, start() {}, stop() {} });
globalThis.AudioContext = class { state = "running"; currentTime = 0; createGain = node; createBufferSource = node; decodeAudioData = async () => ({ duration: 1 }); };
globalThis.addEventListener = () => {};
globalThis.fetch = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) });
