// Saying a sentence: with Kokoro, which runs on this machine beside Tab, or
// with one of the system's voices, through the browser.
//
// Only system voices that run on this machine are used. Chrome also lists voices of
// its own, such as "Google US English", that send the text to Google's
// servers, and what Tab says is the content of the project.

export interface SpeechSettings {
  /** False with the sound off: sentences are shown, for as long as reading them takes. */
  sound: boolean;
  /** `kokoro:af_sarah`, `system:` with a `voiceURI`, or null for the default. */
  voice: string | null;
  rate: number;
}

export interface Saying {
  /** The first sound, or the sentence shown when it is not heard. `delay` is how long that took, in milliseconds. */
  onStart: (delay: number) => void;
  onEnd: () => void;
  /** It is not said as the person chose: in another voice, or only shown. */
  onTrouble?: (why: string) => void;
}

export interface Speaker {
  /** Says one sentence; whatever was being said ends first. */
  say(text: string, saying: Saying): void;
  /** Ends the speech at once. `onEnd` of what was being said is not called. */
  cancel(): void;
  /** Sentences that are likely to follow, so that they begin without a wait. */
  prepare?(texts: string[]): void;
}

/** Kokoro's Sarah, chosen by ear. A voice the person picked goes before it. */
export const DEFAULT_VOICE = "kokoro:af_sarah";

export interface KokoroVoice {
  id: string;
  name: string;
  about: string;
}

/** Kokoro's voices; none when its server does not run. */
export async function kokoroVoices(): Promise<KokoroVoice[]> {
  try {
    const response = await fetch("/speech/voices");
    return response.ok ? ((await response.json()) as { voices: KokoroVoice[] }).voices : [];
  } catch {
    return [];
  }
}

export function localVoices(): SpeechSynthesisVoice[] {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return [];
  return window.speechSynthesis.getVoices().filter((v) => v.localService && /^en\b/i.test(v.lang.replace("_", "-")));
}

/** macOS lists joke voices beside the real ones; these are the plain ones, best first. */
const PREFERRED = ["ava", "zoe", "evan", "samantha", "daniel", "karen", "moira", "tessa", "alex"];

function rank(v: SpeechSynthesisVoice): number {
  const name = v.name.toLowerCase();
  const known = PREFERRED.findIndex((p) => name.startsWith(p));
  const quality = name.includes("premium") ? 0 : name.includes("enhanced") ? 1 : 2;
  return quality * 100 + (known < 0 ? 50 : known);
}

export function bestVoices(): SpeechSynthesisVoice[] {
  return localVoices().sort((a, b) => rank(a) - rank(b));
}

/** The words as they are to be pronounced; what is on the screen stays as written. */
export function spoken(text: string): string {
  return text
    .replace(/TAB-0*(\d+)/g, "Tab $1")
    .replace(/\b0+(\d+)\b/g, "$1")
    .replace(/HyperMarkDown/g, "Hyper Markdown")
    .replace(/TabHub/g, "Tab Hub")
    .replace(/\b(HQL|CI|UI)\b/g, (w) => w.split("").join(" "))
    .replace(/ — /g, ", ")
    .replace(/[`“”…]/g, "");
}

export function readingTime(text: string, rate: number): number {
  return Math.max(2200, (text.split(/\s+/).length * 330 + 700) / rate);
}

/** How long to wait for a system voice to begin, and for Kokoro's first sound. */
const START_WITHIN_MS = 2500;
const KOKORO_WITHIN_MS = 8000;
/** Kokoro's sounds kept in the page. */
const KEEP = 40;
/** Ends the sound without a click, and faster than an ear can tell. */
const FADE_S = 0.008;

/** Whole sentences, so that a long answer begins with its first. */
export function sentences(text: string): string[] {
  return text.split(/(?<=[.?!])\s+/).filter((s) => s.trim() !== "");
}

class NoSuchVoice extends Error {}

export function createSpeaker(settings: () => SpeechSettings): Speaker {
  // Each sentence has a number; events of an earlier one are ignored.
  let current = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Kept so that Chrome does not collect the utterance and lose its `end`.
  let held: SpeechSynthesisUtterance | null = null;
  let audio: AudioContext | null = null;
  let playing: { source: AudioBufferSourceNode; gain: GainNode } | null = null;
  /** Ends the requests for a sentence that is not wanted any more. */
  let asking: AbortController | null = null;
  const sounds = new Map<string, AudioBuffer>();

  const hush = () => {
    current += 1;
    clearTimeout(timer);
    held = null;
    asking?.abort();
    asking = null;
    if (playing !== null && audio !== null) {
      const { source, gain } = playing;
      playing = null;
      source.onended = null;
      gain.gain.setValueAtTime(1, audio.currentTime);
      gain.gain.linearRampToValueAtTime(0, audio.currentTime + FADE_S);
      source.stop(audio.currentTime + FADE_S);
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
  };

  /** A sentence's sound from Kokoro, made now or already here. */
  async function fetchSound(context: AudioContext, text: string, voice: string, speed: number, wanted: AbortSignal | null): Promise<AudioBuffer> {
    const key = JSON.stringify([text, voice, speed]);
    const known = sounds.get(key);
    if (known !== undefined) return known;
    const response = await fetch("/speech/say", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, voice, speed, now: wanted !== null }),
      signal: wanted,
    });
    if (response.status === 400 && (await response.text()).includes('"voice:')) throw new NoSuchVoice(voice);
    if (!response.ok) throw new Error(`the voice answered ${response.status}`);
    const sound = await context.decodeAudioData(await response.arrayBuffer());
    sounds.set(key, sound);
    const [oldest] = sounds.keys();
    if (sounds.size > KEEP && oldest !== undefined) sounds.delete(oldest);
    return sound;
  }

  return {
    cancel: hush,

    prepare(texts) {
      const { sound, voice, rate } = settings();
      const chosen = voice ?? DEFAULT_VOICE;
      if (!sound || !chosen.startsWith("kokoro:") || audio === null) return;
      for (const text of texts.flatMap((t) => sentences(spoken(t)))) {
        fetchSound(audio, text, chosen.slice(7), rate, null).catch(() => {
          // It is asked for again when it is to be said, and the person told then.
        });
      }
    },

    say(text, { onStart, onEnd, onTrouble }) {
      hush();
      const mine = current;
      const asked = performance.now();
      const { sound, voice, rate } = settings();
      const chosen = voice ?? DEFAULT_VOICE;
      let started = false;
      const start = () => {
        if (mine !== current || started) return;
        started = true;
        onStart(Math.round(performance.now() - asked));
      };
      const end = () => {
        if (mine !== current) return;
        clearTimeout(timer);
        current += 1;
        held = null;
        playing = null;
        onEnd();
      };
      const silently = (why: string | null) => {
        if (mine !== current) return;
        clearTimeout(timer);
        if (why !== null) onTrouble?.(why);
        start();
        // `onStart` may have cancelled this very sentence.
        if (mine === current) timer = setTimeout(end, readingTime(text, rate));
      };

      const withSystem = (instead: string | null) => {
        const voices = bestVoices();
        const wanted = voices.find((v) => `system:${v.voiceURI}` === voice) ?? voices[0];
        if (wanted === undefined) return silently("No English voice runs on this machine, so the words are only shown.");
        const utterance = new SpeechSynthesisUtterance(spoken(text));
        utterance.voice = wanted;
        utterance.lang = wanted.lang;
        utterance.rate = rate;
        utterance.onstart = () => {
          if (mine !== current) return;
          clearTimeout(timer);
          start();
          if (instead !== null) onTrouble?.(instead);
          // A voice that never reports its end must not stop the tour.
          if (mine === current) timer = setTimeout(end, readingTime(text, rate) * 2 + 6000);
        };
        utterance.onend = end;
        utterance.onerror = () => {
          if (started) end();
          else silently("The browser refused to speak, so the words are only shown.");
        };
        held = utterance;
        timer = setTimeout(() => {
          utterance.onstart = null;
          utterance.onend = null;
          utterance.onerror = null;
          window.speechSynthesis.cancel();
          silently("No voice began to speak, so the words are only shown.");
        }, START_WITHIN_MS);
        window.speechSynthesis.speak(held);
      };

      const withKokoro = async (id: string, instead: string | null) => {
        const fallBack = () => {
          if (mine === current && !started) withSystem("Kokoro does not answer, so this is the system's voice.");
        };
        timer = setTimeout(fallBack, KOKORO_WITHIN_MS);
        try {
          audio ??= new AudioContext();
          const context = audio;
          if (context.state === "suspended") await context.resume();
          if (mine !== current) return;
          asking = new AbortController();
          const { signal } = asking;
          const parts = sentences(spoken(text)).map((s) => fetchSound(context, s, id, rate, signal));
          // A part that fails is met when its turn comes.
          for (const p of parts) p.catch(() => undefined);
          for (const part of parts) {
            const buffer = await part;
            if (mine !== current) return;
            clearTimeout(timer);
            const source = context.createBufferSource();
            const gain = context.createGain();
            source.buffer = buffer;
            source.connect(gain).connect(context.destination);
            playing = { source, gain };
            const done = new Promise<void>((resolve) => {
              source.onended = () => resolve();
            });
            source.start();
            if (!started && instead !== null) onTrouble?.(instead);
            start();
            if (mine !== current) return;
            await done;
            if (mine !== current) return;
          }
          end();
        } catch (error) {
          if (started) end();
          else if (mine === current && error instanceof NoSuchVoice && `kokoro:${id}` !== DEFAULT_VOICE) {
            clearTimeout(timer);
            void withKokoro(DEFAULT_VOICE.slice(7), `Kokoro has no voice named ${id}, so this is Sarah.`);
          } else fallBack();
        }
      };

      if (!sound) return silently(null);
      if (chosen.startsWith("kokoro:")) void withKokoro(chosen.slice(7), null);
      else withSystem(null);
    },
  };
}
