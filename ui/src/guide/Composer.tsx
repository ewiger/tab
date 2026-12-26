// Where the person speaks and types to the orchestrator and to Tab: the foot of
// the chat, and a small dock in the corner while the chat is closed.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import type { GuideController, GuideState, Phase } from "./controller";
import { useGuide } from "./Guide";
import { isRunning, MODES, type Link, type Mode } from "./session";
import { bestVoices, DEFAULT_VOICE, kokoroVoices, type KokoroVoice } from "./speech";
import { targetKey } from "./targets";
import { stepHash } from "./tour";

const SETTLE_WITHIN_MS = 1200;

export function useLink(): { link: Link; view: ReturnType<Link["get"]> } {
  const { guide } = useGuide();
  return { link: guide.link, view: useSyncExternalStore(guide.link.subscribe, guide.link.get) };
}

const PHASES: Record<Phase, { label: string; press: string }> = {
  ready: { label: "Ready", press: "Press to talk" },
  listening: { label: "Listening", press: "Press when you are done" },
  thinking: { label: "Thinking", press: "Press to cancel and talk" },
  speaking: { label: "Speaking", press: "Press to interrupt" },
};

function Glyph({ phase }: { phase: Phase }) {
  if (phase === "speaking" || phase === "thinking") {
    return (
      <span className={`voice-glyph voice-glyph--${phase}`} aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </span>
    );
  }
  return (
    <svg className="voice-glyph voice-glyph--mic" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/** Draws a ring around what the current step points out, without touching the screen under it. */
function Pointer({ state }: { state: GuideState }) {
  const ring = useRef<HTMLDivElement>(null);
  const step = state.tour?.steps[state.tour.at];
  const selector = step?.point ?? null;
  const hash = step === undefined ? null : stepHash(step);

  useEffect(() => {
    const el = ring.current;
    if (selector === null || el === null) return;
    let frame = 0;
    let seen: Element | null = null;
    let since = 0;
    const follow = () => {
      frame = requestAnimationFrame(follow);
      const target = hash === window.location.hash ? document.querySelector(selector) : null;
      if (target === null) {
        el.hidden = true;
        return;
      }
      const main = document.getElementById("main");
      if (target !== seen) {
        seen = target;
        since = performance.now();
      }
      let box = target.getBoundingClientRect();
      const room = main !== null && main.contains(target) ? main.getBoundingClientRect() : { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight };
      // A screen that is still loading, or scrolling itself, can move it away again.
      const tall = box.height > (room.bottom - room.top) / 2;
      const away = box.top < room.top || (tall ? box.top > (room.top + room.bottom) / 2 : box.bottom > room.bottom);
      if (away && performance.now() - since < SETTLE_WITHIN_MS) {
        target.scrollIntoView({ block: tall ? "start" : "center", inline: "nearest" });
        box = target.getBoundingClientRect();
      }
      const top = Math.max(box.top - 4, room.top + 2);
      const left = Math.max(box.left - 4, room.left + 2);
      const right = Math.min(box.right + 4, room.right - 2);
      const bottom = Math.min(box.bottom + 4, room.bottom - 2);
      el.hidden = right - left < 8 || bottom - top < 8;
      el.style.transform = `translate(${left}px, ${top}px)`;
      el.style.width = `${right - left}px`;
      el.style.height = `${bottom - top}px`;
    };
    follow();
    return () => {
      cancelAnimationFrame(frame);
      el.hidden = true;
    };
  }, [selector, hash]);

  return <div ref={ring} className="guide-ring" hidden aria-hidden="true" />;
}

function useVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(bestVoices);
  useEffect(() => {
    if (!("speechSynthesis" in window)) return;
    const read = () => setVoices(bestVoices());
    read();
    window.speechSynthesis.addEventListener("voiceschanged", read);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", read);
  }, []);
  return voices;
}

function SettingsSheet({ state, guide }: { state: GuideState; guide: GuideController }) {
  const voices = useVoices();
  const [kokoro, setKokoro] = useState<KokoroVoice[] | null>(null);
  const { settings, delay } = state;
  useEffect(() => {
    let live = true;
    void kokoroVoices().then((v) => live && setKokoro(v));
    return () => {
      live = false;
    };
  }, []);
  return (
    <div className="guide-sheet__section">
      <h3 className="panel-heading">Tab's voice</h3>
      <div className="guide-settings">
        <label>
          Voice
          <select value={settings.voice ?? DEFAULT_VOICE} onChange={(e) => guide.configure({ voice: e.target.value })}>
            {/* A voice that was picked and is gone stays visible as what was picked. */}
            {kokoro !== null && kokoro.length > 0 && settings.voice?.startsWith("kokoro:") && !kokoro.some((v) => `kokoro:${v.id}` === settings.voice) && (
              <option value={settings.voice}>{settings.voice.slice(7)} (not there)</option>
            )}
            <optgroup label={kokoro?.length === 0 ? "Kokoro does not run" : "Kokoro"}>
              {kokoro?.map((v) => (
                <option key={v.id} value={`kokoro:${v.id}`}>
                  {v.name}, {v.about}
                </option>
              ))}
            </optgroup>
            <optgroup label="The system's own">
              {voices.map((v) => (
                <option key={v.voiceURI} value={`system:${v.voiceURI}`}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <label>
          Speed
          <select value={String(settings.rate)} onChange={(e) => guide.configure({ rate: Number(e.target.value) })}>
            {[0.8, 0.9, 1, 1.1, 1.25, 1.5].map((r) => (
              <option key={r} value={String(r)}>
                {r}×
              </option>
            ))}
          </select>
        </label>
        <label className="guide-settings__check">
          <input type="checkbox" checked={settings.auto} onChange={(e) => guide.configure({ auto: e.target.checked })} /> The tour goes on by itself
        </label>
      </div>
      <p className="small">
        <a href="/voices.html" target="_blank" rel="noreferrer">
          Compare the voices by ear
        </a>
        {delay !== null && <span className="muted"> · the last sentence began after {delay} ms</span>}
      </p>
      <p className="muted small">Every voice listed runs on this machine. Chrome's own “Google” voices send the text to Google, and are left out.</p>
    </div>
  );
}

/** The steps of the tour, the settings, and what Tab does by itself. */
function Sheet({ state, guide }: { state: GuideState; guide: GuideController }) {
  const { tour } = state;
  return (
    <div className="guide-sheet" role="region" aria-label="Settings and help">
      {tour !== null && (
        <div className="guide-sheet__section">
          <h3 className="panel-heading">The tour, step by step</h3>
          <ol className="guide-steps">
            {tour.steps.map((s, i) => (
              <li key={i} className={i === tour.at ? "is-current" : undefined}>
                <button type="button" className="link-button" onClick={() => guide.play(i)} aria-current={i === tour.at ? "step" : undefined}>
                  {s.say}
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}
      <SettingsSheet state={state} guide={guide} />
      <div className="guide-sheet__section">
        <h3 className="panel-heading">What Tab does itself</h3>
        <ul className="guide-help">
          <li>“open the board”, “show the inbox”, “go to status”</li>
          <li>“issue 13”, “open TAB-0012”</li>
          <li>“go back”, “start the tour”; in a tour “next”, “back”, “wait”, “go on”, “repeat”, “end the tour”</li>
          <li>“stop” ends Tab's own speech and holds its tour, and no agent.</li>
          <li>“emergency shutdown” stops every agent that Tab runs, at once.</li>
        </ul>
        <p className="muted small">Anything else is for the orchestrator. Nothing you say starts it, and nothing you say gives a permission.</p>
      </div>
    </div>
  );
}

const MODE_NAMES: Record<Mode, string> = { default: "Ask for everything", acceptEdits: "Accept edits", auto: "Auto" };
const MODE_ABOUT: Record<Mode, string> = {
  default: "The orchestrator asks before every action, reading included.",
  acceptEdits: "It changes files in its folder without asking, and asks before commands that change something.",
  auto: "Claude Code decides by itself what is safe, and does it without asking.",
};

/** What the orchestrator may do without asking. */
function Permissions({ state, guide }: { state: GuideState; guide: GuideController }) {
  const { view } = useLink();
  const mode = isRunning(view.state) ? (view.mode ?? "default") : state.mode;
  return (
    <label className={`talk__mode talk__mode--${mode}`} title={MODE_ABOUT[mode]}>
      Permissions{" "}
      <select value={mode} onChange={(e) => void guide.allow(e.target.value as Mode)}>
        {MODES.map((m) => (
          <option key={m} value={m}>
            {MODE_NAMES[m]}
          </option>
        ))}
      </select>
    </label>
  );
}

function VoiceButton({ state, guide }: { state: GuideState; guide: GuideController }) {
  const { label, press } = PHASES[state.phase];
  return (
    <button id="voice-button" type="button" className={`voice-button voice-button--${state.phase}`} onClick={() => guide.press()} aria-label={`${label}. ${press}`} title={`${press} (v)`}>
      <Glyph phase={state.phase} />
    </button>
  );
}

/** Stops every agent; in reach whenever one runs, with the chat open or closed. */
function Shutdown({ guide }: { guide: GuideController }) {
  return (
    <button type="button" className="button button--danger button--small" onClick={() => void guide.shutdown()} title="Stops every agent that Tab runs, and the programs they started">
      Emergency shutdown
    </button>
  );
}

function TourControls({ state, guide }: { state: GuideState; guide: GuideController }) {
  const { tour } = state;
  if (tour === null) return null;
  return (
    <div className="talk__row" role="group" aria-label="Tour">
      <span className="talk__step" data-testid="tour-step">
        Tour, {tour.at + 1} of {tour.steps.length}
      </span>
      <button type="button" className="button button--small" onClick={() => guide.previous()}>
        Back
      </button>
      {tour.playing ? (
        <button type="button" className="button button--small" onClick={() => guide.wait()}>
          Wait
        </button>
      ) : (
        <button type="button" className="button button--small button--primary" onClick={() => guide.goOn()}>
          Go on
        </button>
      )}
      <button type="button" className="button button--small" onClick={() => guide.next()}>
        Next
      </button>
      <button type="button" className="button button--small" onClick={() => guide.endTour(true)} title="Ends the tour and returns to where you were">
        Take me back
      </button>
    </div>
  );
}

/** What the microphone hears, while it is on and until the final words are there. */
function Hearing({ hearing, listening }: { hearing: NonNullable<GuideState["hearing"]>; listening: boolean }) {
  // The newest words stay in view.
  const words = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (words.current !== null) words.current.scrollTop = words.current.scrollHeight;
  }, [hearing.live]);
  return (
    <div className="talk__hearing">
      <p ref={words}>
        {hearing.live !== "" ? (
          <>
            {hearing.live} <span className="muted">{listening ? "…" : "writing the final words…"}</span>
          </>
        ) : !listening ? (
          "Writing down what you said…"
        ) : hearing.open ? (
          "Listening. Press the button when you are done, or Escape to forget it."
        ) : (
          "Opening the microphone…"
        )}
      </p>
      {listening && (
        <div className="talk__level" aria-hidden="true">
          <i style={{ transform: `scaleX(${hearing.level.toFixed(2)})` }} />
        </div>
      )}
    </div>
  );
}

/** The one place to speak and type, at the foot of the chat. */
export function Composer() {
  const { guide, state } = useGuide();
  const { view } = useLink();
  const { phase, settings, hearing, draft } = state;
  const [text, setText] = useState("");
  const [sheet, setSheet] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const taken = useRef(0);
  const listening = phase === "listening";

  // What was spoken comes into the field, after what is there already.
  useEffect(() => {
    if (draft === null || taken.current === draft.id) return;
    taken.current = draft.id;
    setText((t) => (t.trim() === "" ? draft.text : `${t.trimEnd()} ${draft.text}`));
    input.current?.focus();
  }, [draft]);

  // The field is as high as its words, so that all of them can be read.
  useLayoutEffect(() => {
    const field = input.current;
    if (field === null) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`;
  }, [text]);

  function submit(e: FormEvent) {
    e.preventDefault();
    input.current?.focus();
    if (text.trim() === "") return;
    setText("");
    void guide.hear(text);
  }

  return (
    <div className="talk" role="group" aria-label="Voice" data-phase={phase}>
      {sheet && <Sheet state={state} guide={guide} />}
      <TourControls state={state} guide={guide} />
      {state.choices.length > 0 && !listening && (
        <ol className="talk__choices">
          {state.choices.map((c, i) => (
            <li key={targetKey(c)}>
              <button type="button" className="button button--small" onClick={() => guide.choose(c)}>
                {i + 1}. {c.label}: {c.title}
              </button>
            </li>
          ))}
        </ol>
      )}
      {state.unsure !== null && !listening && (
        <div className="talk__row">
          <button type="button" className="button button--danger button--small" onClick={() => void guide.shutdown()}>
            Stop every agent
          </button>
          <button type="button" className="button button--small" onClick={() => void guide.wasMessage()}>
            No, it is a message
          </button>
        </div>
      )}
      {hearing !== null && <Hearing hearing={hearing} listening={listening} />}
      {state.note !== null && !listening && (
        <p className="talk__note" role="status">
          {state.note}
        </p>
      )}
      <div className="talk__voice">
        <VoiceButton state={state} guide={guide} />
        <span aria-hidden="true">{phase === "ready" ? PHASES.ready.press : `${PHASES[phase].label}. ${PHASES[phase].press}`}</span>
      </div>
      <form className="talk__form" onSubmit={submit}>
        <textarea
          ref={input}
          rows={1}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (e.target.value === "") guide.forget();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
            if (e.key === "Escape") {
              guide.quiet();
              e.currentTarget.blur();
            }
          }}
          aria-label="Message"
          placeholder={isRunning(view.state) ? "Write to the orchestrator…" : "Write a message…"}
          autoComplete="off"
        />
        <button type="submit" className="button button--primary" disabled={text.trim() === ""}>
          Send
        </button>
      </form>
      <Permissions state={state} guide={guide} />
      <div className="talk__row talk__row--foot">
        <button type="button" className="button button--quiet button--small" aria-pressed={settings.sound} onClick={() => guide.configure({ sound: !settings.sound })}>
          {settings.sound ? "Sound on" : "Sound off"}
        </button>
        <button type="button" className="button button--quiet button--small" aria-expanded={sheet} onClick={() => setSheet(!sheet)}>
          Settings
        </button>
        {state.tour === null && (
          <button type="button" className="button button--quiet button--small" onClick={() => void guide.startTour()}>
            Tour
          </button>
        )}
        <Shutdown guide={guide} />
      </div>
    </div>
  );
}

/** Beside every screen: the tour's ring, and while no chat is in view the way to it. */
export function VoiceDock({ chat }: { chat: boolean }) {
  const { guide, state } = useGuide();
  const { view } = useLink();
  return (
    <div data-guide>
      <Pointer state={state} />
      {!chat && (
        <div className="voice-dock" role="group" aria-label="Voice">
          {isRunning(view.state) && <Shutdown guide={guide} />}
          <button type="button" className={`button${view.asks > 0 ? " button--primary" : ""}`} onClick={() => guide.openChat(true)}>
            {view.asks > 0 ? "Chat: waits for you" : view.state === "working" ? "Chat: working…" : "Chat"}
          </button>
          <VoiceButton state={state} guide={guide} />
        </div>
      )}
    </div>
  );
}
