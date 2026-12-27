/** Hands the microphone's sound on in pieces of a tenth of a second. */
class Microphone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.piece = new Float32Array(sampleRate / 10);
    this.filled = 0;
  }
  process([input]) {
    for (const sample of input?.[0] ?? []) {
      this.piece[this.filled++] = sample;
      if (this.filled < this.piece.length) continue;
      // oxlint-disable-next-line unicorn/require-post-message-target-origin
      this.port.postMessage(this.piece);
      this.piece = new Float32Array(this.piece.length);
      this.filled = 0;
    }
    return true;
  }
}
registerProcessor('microphone', Microphone);
