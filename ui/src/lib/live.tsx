import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { StreamStatus } from "../api/client";
import type { Event, StreamDiagnostic, StreamError } from "../api/types";
import { useApp } from "./app";

/** One message of the project's stream. */
export type LiveMessage =
  | { type: "entry"; event: Event }
  | { type: "diagnostic"; diagnostic: StreamDiagnostic }
  | { type: "discussion"; discussion: string }
  | { type: "error"; error: StreamError };

type Listener = (message: LiveMessage) => void;

interface LiveState {
  /** Where the project's stream stands; `off` outside a project. */
  status: StreamStatus | "off";
  /**
   * Bumped shortly after the stream reports anything, and when it is open
   * again after a drop: the views that count (the inbox, the menu's count,
   * the session list) read again on it.
   */
  revision: number;
  /**
   * Bumped when a stream is open again after a drop, or a session appears:
   * the views that keep what the stream delivered (the conversation,
   * Activity) read everything again only then.
   */
  resync: number;
  /** The stream's read failures not followed by an entry of the same session; `discussion` null for the project. */
  errors: StreamError[];
  /** Hears every message as it arrives. Returns the function that stops listening. */
  listen: (listener: Listener) => () => void;
}

const OFF: LiveState = { status: "off", revision: 0, resync: 0, errors: [], listen: () => () => undefined };

const LiveContext = createContext<LiveState>(OFF);

/** How long the views wait after a message before reading again, so a burst of entries costs one read. */
export const SETTLE_MS = 150;

/**
 * Follows one project's stream, `GET /api/projects/{p}/events/stream`, for
 * every screen of the project: one connection, whatever the screen.
 */
export function LiveProvider({ project, children }: { project: string | null; children: ReactNode }) {
  const { client } = useApp();
  const [status, setStatus] = useState<StreamStatus | "off">("off");
  const [revision, setRevision] = useState(0);
  const [resync, setResync] = useState(0);
  const [errors, setErrors] = useState<StreamError[]>([]);
  const listeners = useRef(new Set<Listener>());

  useEffect(() => {
    if (project === null) {
      setStatus("off");
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const settle = () => {
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        setRevision((r) => r + 1);
      }, SETTLE_MS);
    };
    const tell = (message: LiveMessage) => {
      for (const l of [...listeners.current]) l(message);
    };
    setErrors([]);
    const stop = client.subscribe(
      { project },
      {
        onEntry: (event) => {
          setErrors((es) => (es.some((e) => e.discussion === event.discussion) ? es.filter((e) => e.discussion !== event.discussion) : es));
          tell({ type: "entry", event });
          settle();
        },
        onDiagnostic: (diagnostic) => {
          tell({ type: "diagnostic", diagnostic });
          settle();
        },
        onDiscussion: (discussion) => {
          tell({ type: "discussion", discussion });
          setResync((r) => r + 1);
          settle();
        },
        onError: (error) => {
          setErrors((es) => [...es.filter((e) => e.discussion !== error.discussion), error]);
          tell({ type: "error", error });
        },
        onStatus: (s, resumed) => {
          setStatus(s);
          if (resumed) {
            setResync((r) => r + 1);
            setRevision((r) => r + 1);
          }
        },
      },
    );
    return () => {
      stop();
      if (timer !== null) clearTimeout(timer);
    };
  }, [client, project]);

  const listen = useCallback((listener: Listener) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  const value = useMemo(() => ({ status, revision, resync, errors, listen }), [status, revision, resync, errors, listen]);
  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}

export function useLive(): LiveState {
  return useContext(LiveContext);
}

/**
 * A counter that goes up every `ms` while the page is visible, for views
 * that poll instead of following a stream.
 */
export function usePoll(ms: number): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState !== "hidden") setTick((t) => t + 1);
    }, ms);
    return () => clearInterval(id);
  }, [ms]);
  return tick;
}

/** The small mark that says whether the project's stream is open. */
export function LiveIndicator() {
  const { status } = useLive();
  if (status === "off") return null;
  const label = status === "live" ? "live" : status === "connecting" ? "connecting" : "reconnecting";
  const title =
    status === "live"
      ? "New entries appear as agents write them."
      : status === "connecting"
        ? "Opening the stream of new entries."
        : "The stream of new entries dropped; trying again.";
  return (
    <span className={`live live--${status}`} aria-live="polite" title={title} data-testid="live-indicator">
      <span className="live__dot" aria-hidden="true" />
      {label}
    </span>
  );
}
