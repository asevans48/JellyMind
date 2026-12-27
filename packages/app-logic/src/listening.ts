/** Decides when somebody has finished speaking. Fed a tenth of a second of sound at a time, from -1 to 1. */
export class Listening {
  readonly #pieces: Float32Array[] = [];
  /** How loud the room is when nobody speaks. */
  #room = 0.004;
  #spoken = 0;
  #quiet = 0;

  /** `level` is how loud this piece was, from 0 to 1, for showing. */
  add(piece: Float32Array): { level: number; done: boolean } {
    this.#pieces.push(piece);
    const loud = Math.sqrt(piece.reduce((s, x) => s + x * x, 0) / (piece.length || 1));
    if (loud > Math.max(0.01, this.#room * 3)) {
      this.#spoken++;
      this.#quiet = 0;
    } else {
      this.#quiet++;
      // Not learned from loud sound, or a long word would count as the room.
      this.#room = this.#room * 0.9 + loud * 0.1;
    }
    const n = this.#pieces.length;
    // A pause of 1.2 s ends it. Nothing said for 6 s, or 20 s in all, ends it too.
    return { level: Math.min(1, loud * 8), done: (this.#spoken >= 2 && this.#quiet >= 12) || (this.#spoken < 2 && n >= 60) || n >= 200 };
  }
  get heardAnything(): boolean {
    return this.#spoken >= 2;
  }
  /** Everything so far, as 16-bit samples. */
  pcm(): Uint8Array {
    const total = this.#pieces.reduce((n, p) => n + p.length, 0);
    const out = new DataView(new ArrayBuffer(total * 2));
    let at = 0;
    for (const p of this.#pieces) for (const x of p) out.setInt16(2 * at++, Math.round(Math.max(-1, Math.min(1, x)) * 32767), true);
    return new Uint8Array(out.buffer);
  }
}
