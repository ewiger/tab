import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useApp } from "../lib/app";
import { GuideController, type GuideState, type Page } from "./controller";
import { createSpeaker } from "./speech";
import { createEar } from "./ear";
import { connect } from "./session";
import { fieldName, watchUnsaved, type Unsaved } from "./unsaved";

const GuideContext = createContext<GuideController | null>(null);

export function useGuide(): { guide: GuideController; state: GuideState } {
  const guide = useContext(GuideContext);
  if (guide === null) throw new Error("useGuide outside GuideProvider");
  return { guide, state: useSyncExternalStore(guide.subscribe, guide.get) };
}

const STORE = "tab.guide-prototype.";
const RESTORE_WITHIN_MS = 2500;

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
