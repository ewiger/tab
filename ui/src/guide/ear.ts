// The microphone, and the words Cohere writes from it on this machine.
//
// The microphone is open only between `start` and `finish` or `cancel`. The
// sound goes to `hearing/server.mjs` on this machine and nowhere else, and is
// kept neither here nor there. The browser's own speech recognition is not
// used: it may send the sound to its maker.

export interface Words {
  text: string;
  /** Somebody spoke; without that nothing was written at all. */
  speech: boolean;
  /** The words are the phrase that stops every agent, or close to it. */
  stop: "yes" | "maybe" | "no";
}

export interface Hearing {
  /** The microphone is open. */
  onOpen(): void;
  /** What has been understood so far; it may still change. */
  onLive(text: string): void;
  /** How loud it is now, from 0 to 1. */
  onLevel(level: number): void;
  /** The longest recording was reached, so it ended by itself. */
  onFull(): void;
  onWords(words: Words): void;
  onTrouble(why: string): void;
}

export interface Ear {
  start(hearing: Hearing): void;
  /** Closes the microphone; `onWords` follows. */
  finish(): void;
  /** Closes the microphone and forgets what was said. Nothing follows. */
  cancel(): void;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null;
const RATE = 16000;

function microphoneTrouble(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError") return "The browser does not let Tab use the microphone. Allow it at the left of the address, or type.";
  if (name === "NotFoundError") return "There is no microphone, so type.";
  if (name === "NotReadableError") return "The microphone is used by something else, or macOS does not allow it, so type.";
  return `The microphone does not open: ${error instanceof Error ? error.message : String(error)}. You can type.`;
}

export function createEar(): Ear {
  let current: { finish(): void; cancel(): void } | null = null;

  return {
    start(hearing) {
      current?.cancel();
      let over = false;
      let finishing = false;
      let stream: MediaStream | null = null;
      let audio: AudioContext | null = null;
      let node: AudioWorkletNode | null = null;
      let flush: ReturnType<typeof setTimeout> | undefined;
      const early: Int16Array<ArrayBuffer>[] = [];

      const silence = () => {
        for (const track of stream?.getTracks() ?? []) track.stop();
        stream = null;
        void audio?.close();
        audio = null;
      };
      const close = () => {
        over = true;
        clearTimeout(flush);
        silence();
        if (socket.readyState < WebSocket.CLOSING) socket.close();
        if (current === mine) current = null;
      };
      const fail = (why: string) => {
        if (over) return;
        close();
        hearing.onTrouble(why);
      };

      const socket = new WebSocket(`${window.location.origin.replace(/^http/, "ws")}/hearing/record`);
      socket.binaryType = "arraybuffer";
      socket.onopen = () => {
        for (const piece of early.splice(0)) socket.send(piece);
        if (flushed) socket.send("stop");
      };
      socket.onclose = () => fail("Cohere does not answer, so nothing can be written from speech. You can type.");
      socket.onmessage = (m) => {
        const got = JSON.parse(String(m.data)) as unknown;
        if (over || !isObject(got)) return;
        const text = typeof got.text === "string" ? got.text : "";
        if (got.type === "live" && !finishing) hearing.onLive(text);
        if (got.type === "error") fail(`Hearing failed: ${text}. You can type.`);
        if (got.type === "full") {
          finishing = true;
          silence();
          hearing.onFull();
        }
        if (got.type === "final") {
          close();
          hearing.onWords({ text, speech: got.speech === true, stop: got.stop === "yes" || got.stop === "maybe" ? got.stop : "no" });
        }
      };

      let flushed = false;
      const last = () => {
        if (flushed || over) return;
        flushed = true;
        clearTimeout(flush);
        silence();
        if (socket.readyState === WebSocket.OPEN) socket.send("stop");
      };

      const mine = {
        finish() {
          if (over || finishing) return;
          finishing = true;
          // The last tenth of a second is still in the worklet.
          if (node === null) last();
          else {
            node.port.postMessage("end");
            flush = setTimeout(last, 300);
          }
        },
        cancel() {
          if (over) return;
          if (socket.readyState === WebSocket.OPEN) socket.send("cancel");
          close();
        },
      };
      current = mine;

      void (async () => {
        try {
          const opened = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
          stream = opened;
          // Cancelled, or finished, while the browser was still asking.
          if (over || finishing) return silence();
          const context = new AudioContext({ sampleRate: RATE });
          audio = context;
          await context.audioWorklet.addModule("/microphone.js");
          if (over || finishing) return silence();
          node = new AudioWorkletNode(context, "microphone", { numberOfOutputs: 0 });
          node.port.onmessage = (m: MessageEvent<Int16Array<ArrayBuffer> | null>) => {
            if (over || flushed) return;
            if (m.data === null) return last();
            if (socket.readyState === WebSocket.OPEN) socket.send(m.data);
            else early.push(m.data);
            if (!finishing) hearing.onLevel(Math.min(1, Math.sqrt(m.data.reduce((s, x) => s + x * x, 0) / Math.max(1, m.data.length)) / 3000));
          };
          context.createMediaStreamSource(opened).connect(node);
          hearing.onOpen();
        } catch (error: unknown) {
          fail(microphoneTrouble(error));
        }
      })();
    },
    finish: () => current?.finish(),
    cancel: () => current?.cancel(),
  };
}
