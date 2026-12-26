// Runs beside the page's sound and hands on what the microphone hears: 16 bits,
// one channel, a tenth of a second at a time.
class Microphone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.piece = new Int16Array(1600);
    this.at = 0;
    this.port.onmessage = () => {
      this.port.postMessage(this.piece.slice(0, this.at));
      this.port.postMessage(null);
      this.at = 0;
      this.done = true;
    };
  }
  process([input]) {
    if (this.done) return false;
    const heard = input[0];
    if (heard !== undefined) {
      for (const x of heard) {
        this.piece[this.at++] = Math.max(-1, Math.min(1, x)) * 32767;
        if (this.at === this.piece.length) {
          this.port.postMessage(this.piece.slice());
          this.at = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("microphone", Microphone);
