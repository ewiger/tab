// Saying a sentence, through the browser's own voices.
//
// Only voices that run on this machine are used. Chrome also lists voices of
// its own, such as "Google US English", that send the text to Google's
// servers, and what Tab says is the content of the project.

export interface SpeechSettings {
  /** False with the sound off: sentences are shown, for as long as reading them takes. */
  sound: boolean;
  /** A voice's `voiceURI`, or null for the best one found. */
  voice: string | null;
  rate: number;
}

export interface Saying {
  onStart: () => void;
  onEnd: () => void;
  /** The sentence is shown and not heard, though the sound is on. */
  onSilent?: (why: string) => void;
}

export interface Speaker {
  /** Says one sentence; whatever was being said ends first. */
  say(text: string, saying: Saying): void;
  /** Ends the speech at once. `onEnd` of what was being said is not called. */
  cancel(): void;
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
    .replace(/[`“”…]/g, "");
}

export function readingTime(text: string, rate: number): number {
  return Math.max(2200, (text.split(/\s+/).length * 330 + 700) / rate);
}

/** How long to wait for a voice to begin before showing the sentence without it. */
const START_WITHIN_MS = 2500;

export function createSpeaker(settings: () => SpeechSettings): Speaker {
  // Each sentence has a number; events of an earlier one are ignored.
  let current = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Kept so that Chrome does not collect the utterance and lose its `end`.
  let held: SpeechSynthesisUtterance | null = null;

  const hush = () => {
    current += 1;
    clearTimeout(timer);
    held = null;
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
  };

  return {
    cancel: hush,
    say(text, { onStart, onEnd, onSilent }) {
      hush();
      const mine = current;
      const { sound, voice, rate } = settings();
      let started = false;
      const start = () => {
        if (mine !== current || started) return;
        started = true;
        onStart();
      };
      const end = () => {
        if (mine !== current) return;
        clearTimeout(timer);
        current += 1;
        held = null;
        onEnd();
      };
      const silently = (why: string | null) => {
        if (mine !== current) return;
        clearTimeout(timer);
        if (why !== null) onSilent?.(why);
        start();
        // `onStart` may have cancelled this very sentence.
        if (mine === current) timer = setTimeout(end, readingTime(text, rate));
      };

      if (!sound) return silently(null);
      const voices = bestVoices();
      const chosen = voices.find((v) => v.voiceURI === voice) ?? voices[0];
      if (chosen === undefined) return silently("This browser has no English voice that runs on this machine, so the words are only shown.");

      const utterance = new SpeechSynthesisUtterance(spoken(text));
      utterance.voice = chosen;
      utterance.lang = chosen.lang;
      utterance.rate = rate;
      utterance.onstart = () => {
        if (mine !== current) return;
        clearTimeout(timer);
        start();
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
    },
  };
}
