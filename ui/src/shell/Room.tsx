import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useGuide } from "../guide/Guide";

// How much room a screen gets. A screen that writes code or a card asks for all
// of it, and the menu and the chat fold away by themselves. What the person
// folds or opens is kept, apart for such screens and for the others.

interface Room {
  /** The screen in view has asked for all the room. */
  wide: boolean;
  menuFolded: boolean;
  toggleMenu: () => void;
  /** Called by a part that needs the room while it is there; returns how to give it back. */
  claim: () => () => void;
}

const RoomContext = createContext<Room>({ wide: false, menuFolded: false, toggleMenu: () => undefined, claim: () => () => undefined });

export function useRoom(): Room {
  return useContext(RoomContext);
}

/** Asks for all the room for as long as `needed` holds. */
export function useWide(needed: boolean): void {
  const { claim } = useRoom();
  useEffect(() => (needed ? claim() : undefined), [claim, needed]);
}

const STORE = "tab.menu-folded";
type Folded = { wide: boolean; other: boolean };

function stored(): Folded {
  try {
    const kept = JSON.parse(window.localStorage.getItem(STORE) ?? "null") as Partial<Folded> | null;
    return { wide: kept?.wide !== false, other: kept?.other === true };
  } catch {
    return { wide: true, other: false };
  }
}

export function RoomProvider({ children }: { children: ReactNode }) {
  const { guide } = useGuide();
  const [claims, setClaims] = useState(0);
  const [folded, setFolded] = useState<Folded>(stored);
  const wide = claims > 0;

  const claim = useCallback(() => {
    setClaims((n) => n + 1);
    return () => setClaims((n) => n - 1);
  }, []);
  const toggleMenu = useCallback(() => {
    setFolded((f) => {
      const next = wide ? { ...f, wide: !f.wide } : { ...f, other: !f.other };
      try {
        window.localStorage.setItem(STORE, JSON.stringify(next));
      } catch {
        // A browser without storage keeps it for this visit only.
      }
      return next;
    });
  }, [wide]);

  // The chat folds as the room is asked for, and comes back afterwards if it was open.
  const chatWasOpen = useRef(false);
  useEffect(() => {
    if (wide) {
      chatWasOpen.current = guide.get().chat;
      guide.openChat(false);
    } else if (chatWasOpen.current) {
      chatWasOpen.current = false;
      guide.openChat(true);
    }
  }, [guide, wide]);

  // VS Code's keys for its two side bars. Taken here first, so that they work in the editor too.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "KeyB" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.repeat) return;
      if (e.ctrlKey && /Mac/.test(navigator.platform)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.altKey) guide.openChat(!guide.get().chat);
      else toggleMenu();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [guide, toggleMenu]);

  const menuFolded = wide ? folded.wide : folded.other;
  const room = useMemo(() => ({ wide, menuFolded, toggleMenu, claim }), [wide, menuFolded, toggleMenu, claim]);
  return (
    <RoomContext.Provider value={room}>{children}</RoomContext.Provider>
  );
}
