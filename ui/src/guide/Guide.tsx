import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { useApp } from "../lib/app";
import { GuideController, type GuideState, type Page, type Phase } from "./controller";
import { bestVoices, createSpeaker, DEFAULT_VOICE, kokoroVoices, type KokoroVoice } from "./speech";
import { targetKey } from "./targets";
import { createEar } from "./ear";
import { connect, isRunning } from "./session";
import { StartOrchestrator, useLink } from "./Chat";
import { stepHash } from "./tour";
import { fieldName, watchUnsaved, type Unsaved } from "./unsaved";

const GuideContext = createContext<GuideController | null>(null);

export function useGuide(): { guide: GuideController; state: GuideState } {
  const guide = useContext(GuideContext);
  if (guide === null) throw new Error("useGuide outside GuideProvider");
  return { guide, state: useSyncExternalStore(guide.subscribe, guide.get) };
}

const STORE = "tab.guide-prototype.";
const RESTORE_WITHIN_MS = 2500;
const SETTLE_WITHIN_MS = 1200;

function mainTop(): number {
  return document.getElementById("main")?.scrollTop ?? 0;
}

/** The real page, for the controller. */
function browserPage(unsaved: () => Unsaved | null): Page {
  return {
    hash: () => window.location.hash,
    go: (hash) => {
      window.location.hash = hash;
    },
    top: mainTop,
    restore: (top) => {
      if (top <= 0) return;
      const began = Date.now();
      // The screen loads what it shows first; before that it is too short to scroll.
      const id = setInterval(() => {
        const main = document.getElementById("main");
        const fits = main !== null && main.scrollHeight - main.clientHeight >= top;
        if (fits) main.scrollTop = top;
        if (fits || Date.now() - began > RESTORE_WITHIN_MS) clearInterval(id);
      }, 60);
    },
    unsaved: () => {
      const field = unsaved()?.field() ?? null;
      return field === null ? null : fieldName(field);
    },
    load: (key) => {
      try {
        return JSON.parse(window.localStorage.getItem(STORE + key) ?? "null") as unknown;
      } catch {
        return null;
      }
    },
    save: (key, value) => {
      try {
        window.localStorage.setItem(STORE + key, JSON.stringify(value));
      } catch {
        // A browser without storage keeps it for this visit only.
      }
    },
  };
}

const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);

function inField(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/** Holds the voice of one project, across all its screens. */
export function GuideProvider({ project, children }: { project: string; children: ReactNode }) {
  const { client } = useApp();
  const unsaved = useRef<Unsaved | null>(null);
  const [guide] = useState(() => new GuideController(client, project, browserPage(() => unsaved.current), createSpeaker, connect(), createEar()));

  useEffect(() => {
    // Here and not where it is made: React mounts twice in development, and closes between.
    guide.link.open();
    const watch = watchUnsaved();
    unsaved.current = watch;
    let top = mainTop();
    const onScroll = (e: Event) => {
      if (e.target instanceof HTMLElement && e.target.id === "main") top = e.target.scrollTop;
    };
    const onHash = () => {
      guide.moved(top);
      top = 0;
    };
    const onPointer = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-guide]") !== null) return;
      guide.personActs();
    };
    const onKey = (e: KeyboardEvent) => {
      if (MODIFIERS.has(e.key)) return;
      if (e.key === "Escape" && guide.get().phase === "listening") {
        guide.quiet();
        return;
      }
      const onControl = e.target instanceof Element && e.target.closest("[data-guide]") !== null && !inField(e.target);
      if (!onControl) guide.personActs();
      if (e.key === "v" && !inField(e.target) && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat) {
        e.preventDefault();
        document.getElementById("voice-button")?.click();
      }
    };
    // The page that compares the voices, in another tab, has chosen one.
    const onStorage = (e: StorageEvent) => {
      if (e.key === `${STORE}settings`) guide.adoptSettings();
    };
    window.addEventListener("storage", onStorage);
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("hashchange", onHash);
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      watch.stop();
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("hashchange", onHash);
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
      guide.dispose();
      guide.link.close();
    };
  }, [guide]);

  return <GuideContext.Provider value={guide}>{children}</GuideContext.Provider>;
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

/** Everything said and heard, the steps of the tour, and the settings. */
function Sheet({ state, guide }: { state: GuideState; guide: GuideController }) {
  const { tour, log } = state;
  return (
    <div className="guide-sheet" role="region" aria-label="Everything said">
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
      <div className="guide-sheet__section">
        <h3 className="panel-heading">Said and heard</h3>
        {log.length === 0 ? (
          <p className="muted small">Nothing yet.</p>
        ) : (
          <ol className="guide-log">
            {[...log].reverse().map((l) => (
              <li key={l.id}>
                <strong>{{ tab: "Tab", you: "You", orchestrator: "Orchestrator" }[l.who]}</strong> {l.text}
              </li>
            ))}
          </ol>
        )}
      </div>
      <SettingsSheet state={state} guide={guide} />
      <div className="guide-sheet__section">
        <h3 className="panel-heading">What Tab answers itself</h3>
        <ul className="guide-help">
          <li>“open the board”, “inbox”, “sessions”, “knowledge”, “status”, “layouts”</li>
          <li>“issue 13”, “open TAB-0012”, “open the latest session”, “show the glossary card”</li>
          <li>“go back”, “start the tour”; in a tour “next”, “back”, “wait”, “go on”, “repeat”, “end the tour”, “take me back”</li>
          <li>“stop” ends Tab's own speech and holds its tour, and no agent. This is a proposal.</li>
          <li>“emergency shutdown” stops every agent that Tab runs, at once. For words close to it Tab asks; said again within ten seconds, they stop too.</li>
        </ul>
        <p className="muted small">Anything else is for the orchestrator. Nothing you say starts it, and nothing you say gives a permission.</p>
      </div>
    </div>
  );
}

function KeptMessages({ state, guide }: { state: GuideState; guide: GuideController }) {
  const { view } = useLink();
  const running = isRunning(view.state);
  return (
    <div className="guide-sheet" role="region" aria-label="Kept for the orchestrator">
      <div className="guide-sheet__section">
        <h3 className="panel-heading">Kept for the orchestrator</h3>
        <p className="small">This stays in your browser until you send it.</p>
        <ul className="guide-kept">
          {state.kept.map((k) => (
            <li key={k.id}>
              <span>{k.text}</span>
              {running && (
                <button type="button" className="button button--small" onClick={() => void guide.send(k.id)}>
                  Send
                </button>
              )}
              <button type="button" className="icon-button" aria-label={`Remove “${k.text}”`} onClick={() => guide.drop(k.id)}>
                ×
              </button>
            </li>
          ))}
        </ul>
        {state.kept.length === 0 && <p className="muted small">Nothing is kept.</p>}
        {!running && <StartOrchestrator />}
      </div>
    </div>
  );
}

/** The one voice button and what goes with it: the same, in the same place, on every screen of a project. */
export function VoiceBar() {
  const { guide, state } = useGuide();
  const { phase, tour, settings } = state;
  const { view } = useLink();
  const [text, setText] = useState("");
  const [sheet, setSheet] = useState<"said" | "kept" | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const listening = phase === "listening";
  const { hearing, draft } = state;

  // What was spoken comes into the field, after what is there already.
  useEffect(() => {
    if (draft === null) return;
    setText((t) => (t.trim() === "" ? draft.text : `${t.trimEnd()} ${draft.text}`));
    input.current?.focus();
  }, [draft]);

  // The newest words stay in view.
  const caption = useRef<HTMLParagraphElement>(null);
  const live = hearing?.live;
  useLayoutEffect(() => {
    if (live !== undefined && caption.current !== null) caption.current.scrollTop = caption.current.scrollHeight;
  }, [live]);

  // The field is as high as its words, so that all of them can be read.
  useLayoutEffect(() => {
    const field = input.current;
    if (field === null) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`;
  }, [text]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const words = text;
    setText("");
    // After speaking, the button is at hand again; after typing, the field is.
    if (listening || draft !== null) button.current?.focus();
    void guide.hear(words);
  }

  const toggle = (which: "said" | "kept") => setSheet((s) => (s === which ? null : which));

  return (
    <div className={`voice-bar voice-bar--${phase}`} role="group" aria-label="Voice" data-guide data-phase={phase}>
      <Pointer state={state} />
      {sheet === "said" && <Sheet state={state} guide={guide} />}
      {sheet === "kept" && <KeptMessages state={state} guide={guide} />}

      <button ref={button} id="voice-button" type="button" className="voice-button" onClick={() => guide.press()} aria-label={`${PHASES[phase].label}. ${PHASES[phase].press}`} title={`${PHASES[phase].press} (v)`}>
        <Glyph phase={phase} />
        <span className="voice-button__text">
          <span className="voice-button__label">{PHASES[phase].label}</span>
          <span className="voice-button__press">{PHASES[phase].press}</span>
        </span>
      </button>

      <div className="voice-bar__middle">
        <p ref={caption} className={`voice-bar__caption${hearing === null ? "" : " voice-bar__caption--live"}`} aria-live={hearing === null ? "polite" : "off"} data-testid="caption">
          {hearing !== null ? (
            hearing.live !== "" ? (
              <>
                {hearing.live} <span className="voice-bar__soon">{listening ? "…" : "writing the final words…"}</span>
              </>
            ) : !listening ? (
              "Writing down what you said…"
            ) : hearing.open ? (
              "The microphone is on. Speak; press the button when you are done, or Escape to forget it."
            ) : (
              "Opening the microphone…"
            )
          ) : state.caption === "" ? (
            "Press the button, or type a command such as “start the tour” or “issue 13”."
          ) : (
            state.caption
          )}
        </p>
        {state.note !== null && !listening && <p className="voice-bar__note">{state.note}</p>}
        {state.choices.length > 0 && !listening && (
          <ol className="voice-bar__choices">
            {state.choices.map((c, i) => (
              <li key={targetKey(c)}>
                <button type="button" className="button button--small" onClick={() => guide.choose(c)}>
                  {i + 1}. {c.label}: {c.title}
                </button>
              </li>
            ))}
          </ol>
        )}
        {listening && hearing !== null && (
          <div className="voice-bar__level" aria-hidden="true">
            <i style={{ transform: `scaleX(${hearing.level.toFixed(2)})` }} />
          </div>
        )}
        <form className="voice-bar__form" onSubmit={submit}>
          <textarea
            ref={input}
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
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
            aria-label={draft === null ? "Type a command" : "What you said, to read before it is sent"}
            placeholder="Type a command…"
            autoComplete="off"
          />
          <button type="submit" className={`button button--small${draft === null ? "" : " button--primary"}`}>
            {draft === null ? "Enter" : "Pass it on"}
          </button>
          {text !== "" && (
            <button
              type="button"
              className="button button--quiet button--small"
              onClick={() => {
                setText("");
                guide.forget();
              }}
            >
              Clear
            </button>
          )}
          {state.unsure !== null && !listening && (
            <>
              <button type="button" className="button button--danger button--small" onClick={() => void guide.shutdown()}>
                Stop every agent
              </button>
              <button type="button" className="button button--small" onClick={() => void guide.wasMessage()}>
                No, it is a message
              </button>
            </>
          )}
          {state.offer && !listening && !isRunning(view.state) && (
            <StartOrchestrator small />
          )}
        </form>
      </div>

      <div className="voice-bar__side">
        {tour === null ? (
          <div className="voice-bar__row">
            <button type="button" className="button button--primary" onClick={() => void guide.startTour()}>
              Start the tour
            </button>
          </div>
        ) : (
          <div className="voice-bar__row" role="group" aria-label="Tour">
            <span className="voice-bar__step" data-testid="tour-step">
              {tour.at + 1} of {tour.steps.length}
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
        )}
        <div className="voice-bar__row">
          <button type="button" className="button button--quiet button--small" aria-pressed={settings.sound} onClick={() => guide.configure({ sound: !settings.sound })}>
            {settings.sound ? "Sound on" : "Sound off"}
          </button>
          <button type="button" className="button button--quiet button--small" aria-expanded={sheet === "said"} onClick={() => toggle("said")}>
            Said, and settings
          </button>
          {state.kept.length > 0 && (
            <button type="button" className="button button--quiet button--small" aria-expanded={sheet === "kept"} onClick={() => toggle("kept")}>
              Kept ({state.kept.length})
            </button>
          )}
          <button type="button" className={`button button--small${view.asks > 0 ? " button--primary" : " button--quiet"}`} aria-pressed={state.chat} onClick={() => guide.openChat(!state.chat)}>
            {view.asks > 0 ? "Chat: waits for you" : view.state === "working" ? "Chat: working…" : "Chat"}
          </button>
          <button type="button" className="button button--danger button--small" onClick={() => void guide.shutdown()} title="Stops every agent that Tab runs, and the programs they started">
            Emergency shutdown
          </button>
        </div>
      </div>
    </div>
  );
}
