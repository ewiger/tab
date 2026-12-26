import { act, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FixtureClient } from "../api/fixture";
import { App } from "../App";
import { parseCommand, readNumber } from "./commands";
import { GuideController, type Page } from "./controller";
import type { Ear, Hearing, Words } from "./ear";
import { firstSentence, fold, type Item, type Link, type LinkView, type News } from "./session";
import { sentences, spoken, type Saying, type Speaker } from "./speech";
import { find, readIndex, targetKey, targetsOf } from "./targets";

describe("what Tab understands itself", () => {
  it("reads numbers as they are written and as they are said", () => {
    expect(["13", "0013", "thirteen", "zero zero one three", "one three", "twenty one", "forty"].map(readNumber)).toEqual([13, 13, 13, 13, 13, 21, 40]);
    expect(["thirteen things", "", "constructor"].map(readNumber)).toEqual([null, null, null]);
  });

  it("opens sections and things by name or number", () => {
    expect(parseCommand("Open the board.")).toEqual({ do: "place", place: "boards" });
    expect(parseCommand("inbox")).toEqual({ do: "place", place: "inbox" });
    expect(parseCommand("Show me issue number thirteen, please")).toEqual({ do: "open", kind: "issue", name: "thirteen" });
    expect(parseCommand("open TAB-0012")).toEqual({ do: "open", kind: "proposal", name: "0012" });
    expect(parseCommand("tab twelve")).toEqual({ do: "open", kind: "proposal", name: "twelve" });
    expect(parseCommand("open the ui shell session")).toEqual({ do: "open", kind: "session", name: "ui shell" });
    expect(parseCommand("open tab as the workplace")).toEqual({ do: "open", kind: null, name: "tab as workplace" });
  });

  it("takes a stop phrase only when it is all that was said", () => {
    expect(parseCommand("Emergency shutdown!")).toEqual({ do: "shutdown" });
    expect(parseCommand("Stop.")).toEqual({ do: "stop" });
    for (const message of ["do not do an emergency shutdown", "stop Bob from editing that file", "tell Alice to go back", "constructor"]) {
      expect(parseCommand(message)).toEqual({ do: "other" });
    }
  });

  it("finds an issue once, not also as its card", async () => {
    const targets = targetsOf("tab", await readIndex(new FixtureClient(), "tab"));
    const issue = targets.find((t) => t.kind === "issue");
    if (issue === undefined) throw new Error("the fixtures have no issue");
    expect(find(targets, null, issue.title).filter((t) => t.path === issue.path)).toEqual([issue]);
    expect(find(targets, null, "xylophone orchard")).toEqual([]);
  });

  it("says names so that they can be understood", () => {
    expect(spoken("TAB-0012 and issue 0013 use HQL")).toBe("Tab 12 and issue 13 use H Q L");
    expect(sentences("Issue 13. Is it done? It is at 20:12.")).toEqual(["Issue 13.", "Is it done?", "It is at 20:12."]);
  });
});

/** A voice whose sentences begin and end when the test says so. */
function fakeVoice() {
  let now: { text: string; saying: Saying } | null = null;
  const speaker: Speaker = {
    say: (text, saying) => {
      now = { text, saying };
    },
    cancel: () => {
      now = null;
    },
  };
  return {
    speaker,
    text: () => now?.text ?? null,
    begin: () => now?.saying.onStart(0),
    end: () => now?.saying.onEnd(),
  };
}

/** A microphone that hears what the test says. */
function fakeEar() {
  let now: Hearing | null = null;
  const ear = {
    start: vi.fn((h: Hearing) => {
      now = h;
    }),
    finish: vi.fn(),
    cancel: vi.fn(() => {
      now = null;
    }),
  } satisfies Ear;
  return { ear, now: () => now, words: (text: string, more: Partial<Words> = {}) => now?.onWords({ text, speech: true, stop: "no", ...more }) };
}

/** An orchestrator that runs nothing and does what the test says. */
function fakeLink() {
  let view: LinkView = { state: "none", items: [], waiting: [], model: null, mode: null, asks: 0, stopped: false };
  let ear: (n: News) => void = () => undefined;
  const nothing = () => Promise.resolve();
  const link = {
    get: () => view,
    subscribe: () => () => undefined,
    listen: (l: (n: News) => void) => {
      ear = l;
      return () => undefined;
    },
    start: vi.fn<Link["start"]>(() => {
      view = { ...view, state: "ready" };
      return Promise.resolve();
    }),
    resume: nothing,
    setMode: vi.fn<Link["setMode"]>((mode) => Promise.resolve(mode)),
    hear: vi.fn<Link["hear"]>(() => Promise.resolve({ kind: "sent", waits: false, held: false })),
    send: vi.fn<Link["send"]>(() => Promise.resolve({ kind: "sent", waits: false, held: false })),
    endDetached: nothing,
    stopAll: vi.fn<Link["stopAll"]>(() => Promise.resolve([])),
    stop: nothing,
    end: nothing,
    release: nothing,
    drop: nothing,
    answer: vi.fn<Link["answer"]>(nothing),
    open: () => undefined,
    close: () => undefined,
  } satisfies Link;
  return { link, set: (patch: Partial<LinkView>) => (view = { ...view, ...patch }), news: (n: News) => ear(n) };
}

const START = "#/p/tab/status/log";

function setup() {
  let hash = START;
  let unsaved: string | null = null;
  const store = new Map<string, unknown>();
  const restored: number[] = [];
  const voice = fakeVoice();
  const client = new FixtureClient();
  const agent = fakeLink();
  const mic = fakeEar();
  const page: Page = {
    hash: () => hash,
    go: (h) => {
      hash = h;
      guide.moved(0);
    },
    top: () => 120,
    restore: (top) => restored.push(top),
    unsaved: () => unsaved,
    load: (k) => store.get(k) ?? null,
    save: (k, v) => store.set(k, v),
  };
  const guide: GuideController = new GuideController(client, "tab", page, () => voice.speaker, agent.link, mic.ear);
  return { guide, agent, mic, voice, client, page, store, restored, hash: () => hash, type: (field: string | null) => (unsaved = field) };
}

describe("the tour", () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it("changes the screen as the sentence begins, and not before", async () => {
    const { guide, voice, hash } = setup();
    await guide.startTour();
    expect(voice.text()).toContain("This is tab");
    expect(hash()).toBe(START);
    voice.begin();
    expect(hash()).toContain("#/p/tab/boards");
    expect(guide.get().caption).toBe(voice.text());
  });

  it("goes on by itself, pauses when the person acts, and says the cut sentence again", async () => {
    vi.useFakeTimers();
    const { guide, voice } = setup();
    await guide.startTour();
    voice.begin();
    voice.end();
    vi.advanceTimersByTime(1000);
    expect(guide.get().tour?.at).toBe(1);
    voice.begin();
    const cut = voice.text();
    guide.personActs();
    expect(voice.text()).toBeNull();
    vi.advanceTimersByTime(60_000);
    expect(guide.get().tour).toMatchObject({ at: 1, playing: false });
    guide.goOn();
    expect(voice.text()).toBe(cut);
  });

  it("stays where a text is not saved, and goes on when it is", async () => {
    const { guide, voice, hash, type } = setup();
    type("Feedback text");
    await guide.startTour();
    voice.begin();
    expect(guide.get().caption).toContain("“Feedback text” holds text that is not saved");
    expect(hash()).toBe(START);
    expect(guide.get().tour?.playing).toBe(false);
    type(null);
    guide.goOn();
    voice.begin();
    expect(hash()).toContain("/boards");
  });

  it("does not leave a text typed between the check and the start of the sentence", async () => {
    const { guide, voice, hash, type } = setup();
    await guide.hear("open the board");
    type("Subject");
    voice.begin();
    expect(hash()).toBe(START);
  });

  it("returns the person to the screen and the place they were at", async () => {
    const { guide, voice, hash, restored } = setup();
    await guide.startTour();
    voice.begin();
    guide.next();
    voice.begin();
    await guide.hear("take me back");
    voice.begin();
    expect(hash()).toBe(START);
    expect(restored).toEqual([120]);
    expect(guide.get().tour).toBeNull();
  });

  it("leaves one screen to go back to when it is ended where it stands", async () => {
    const { guide, voice, hash } = setup();
    await guide.startTour();
    voice.begin();
    guide.next();
    voice.begin();
    await guide.hear("end the tour");
    voice.begin();
    await guide.hear("go back");
    voice.begin();
    expect(hash()).toBe(START);
  });

  it("calls nothing that writes", async () => {
    const { guide, voice, client } = setup();
    const writes = (["saveCard", "moveIssue", "postFeedback", "createDiscussion", "saveSettings", "addProject", "removeProject", "createSeed"] as const).map((m) => vi.spyOn(client, m));
    await guide.startTour();
    const steps = guide.get().tour?.steps.length ?? 0;
    expect(steps).toBeGreaterThan(5);
    for (let i = 0; i < steps; i += 1) {
      voice.begin();
      guide.next();
    }
    for (const w of writes) expect(w).not.toHaveBeenCalled();
  });
});

describe("the orchestrator", () => {
  it("says what it writes in order, and shows a screen between two sentences", async () => {
    const { guide, voice, agent, hash } = setup();
    agent.set({ state: "ready" });
    await guide.hear("what is next");
    agent.news({ kind: "sentence", text: "One." });
    agent.news({ kind: "show", route: "/boards" });
    agent.news({ kind: "sentence", text: "Two." });
    expect(voice.text()).toBe("One.");
    voice.begin();
    expect(hash()).toBe(START);
    voice.end();
    await waitFor(() => expect(voice.text()).toBe("Two."));
    expect(hash()).toBe("#/p/tab/boards");
  });

  it("does not leave an unsaved text for a screen it names", async () => {
    const { guide, agent, hash, type } = setup();
    agent.set({ state: "ready" });
    type("Subject");
    agent.news({ kind: "show", route: "/boards" });
    await waitFor(() => expect(guide.get().note).toContain("not saved"));
    expect(hash()).toBe(START);
  });

  it("never lets words answer a request for permission", async () => {
    const { guide, voice, agent } = setup();
    agent.set({ state: "waiting", asks: 1 });
    for (const words of ["yes", "Allow it.", "go ahead", "ok"]) await guide.hear(words);
    voice.begin();
    expect(guide.get().caption).toContain("only a click");
    expect(agent.link.answer).not.toHaveBeenCalled();
    expect(agent.link.hear).not.toHaveBeenCalled();
  });

  it("is quiet after “stop” until it is spoken to again", async () => {
    const { guide, voice, agent } = setup();
    agent.set({ state: "working" });
    await guide.hear("stop");
    agent.news({ kind: "sentence", text: "And another thing." });
    expect(voice.text()).toBeNull();
    await guide.hear("what now");
    agent.news({ kind: "sentence", text: "This." });
    expect(voice.text()).toBe("This.");
  });

  it("says what a shutdown left running, and when it cannot tell", async () => {
    const { guide, agent } = setup();
    agent.set({ state: "working" });
    const report = { name: "Orchestrator", ok: false, how: "interrupted", ms: 120, programs: [], left: ["sleep 73"], detached: [], blind: false, troubles: [] };
    agent.link.stopAll.mockResolvedValueOnce([report]);
    await guide.hear("emergency shutdown");
    expect(guide.get().caption).toContain("did NOT stop everything");
    expect(guide.get().caption).toContain("sleep 73");
    agent.link.stopAll.mockRejectedValueOnce(new Error("no answer"));
    await guide.shutdown();
    expect(guide.get().caption).toContain("CANNOT TELL");
  });

  it("asks about words close to the stop phrase", async () => {
    const { guide, voice, agent } = setup();
    agent.set({ state: "working" });
    agent.link.hear.mockResolvedValueOnce({ kind: "unsure" });
    await guide.hear("emergency stop");
    voice.begin();
    expect(guide.get().caption).toContain("stop every agent?");
    await guide.wasMessage();
    expect(agent.link.send).toHaveBeenCalledWith("emergency stop");
    expect(guide.get().unsure).toBeNull();
  });

  it("speaks the first sentence, whole and without marks", () => {
    expect(firstSentence("**Issue 13** is open", false)).toBeNull();
    expect(firstSentence("**Issue 13** is open. It", false)).toBe("Issue 13 is open.");
    expect(firstSentence("See [the card](doc/x.hmd) now\nmore", false)).toBe("See the card now");
    expect(firstSentence("Version 1.5 is", false)).toBeNull();
  });

  it("joins the pieces of a text and settles a request", () => {
    const events = [
      { type: "text", id: "a", role: "thought", delta: "hm" },
      { type: "text", id: "b", role: "agent", delta: "He" },
      { type: "text", id: "b", role: "agent", delta: "llo" },
      { type: "ask", id: "r", name: "Bash", title: "Run", input: { command: "ls", run_in_background: true }, options: [{ id: "x", label: "Allow once" }] },
      { type: "asked", id: "r", answer: "x" },
    ];
    const items = events.reduce<Item[]>((all, e, i) => fold(all, e, String(i)), []);
    expect(items).toMatchObject([{ kind: "text", text: "Hello" }, { kind: "ask", answer: "Allow once" }]);
    expect(items[1]).toHaveProperty("detail", expect.stringContaining("run_in_background"));
  });
});

describe("hearing", () => {
  it("shows words as they come, and sends none before the person has read them", async () => {
    const { guide, agent, mic } = setup();
    agent.set({ state: "ready" });
    guide.press();
    expect(guide.get()).toMatchObject({ phase: "listening", hearing: { open: false } });
    mic.now()?.onOpen();
    mic.now()?.onLive("what is nest");
    expect(guide.get().hearing).toMatchObject({ open: true, live: "what is nest" });
    guide.press();
    expect(mic.ear.finish).toHaveBeenCalledOnce();
    expect(guide.get().phase).toBe("thinking");
    mic.words("What is next?");
    expect(guide.get()).toMatchObject({ phase: "ready", hearing: null, draft: { text: "What is next?" } });
    expect(agent.link.hear).not.toHaveBeenCalled();
    await guide.hear("What is next for issue 13?");
    expect(agent.link.hear).toHaveBeenCalledWith("What is next for issue 13?");
    expect(guide.get().draft).toBeNull();
  });

  it("does at once what Tab answers itself, and nothing that could be a message", async () => {
    const { guide, voice, mic, hash } = setup();
    const speak = (text: string) => {
      guide.press();
      guide.press();
      mic.words(text);
    };
    speak("Open the board.");
    voice.begin();
    expect(hash()).toBe("#/p/tab/boards");
    for (const text of ["Yes.", "Show me issue 13 and tell Bob about it.", "Open the glossary."]) {
      speak(text);
      expect(guide.get().draft?.text).toBe(text);
    }
  });

  it("stops every agent on the phrase, and asks about words close to it until they are said again", () => {
    const { guide, agent, mic } = setup();
    guide.press();
    mic.words("Emergency shutdown.", { stop: "yes" });
    expect(agent.link.stopAll).toHaveBeenCalledTimes(1);
    guide.press();
    mic.words("Emergency stop.", { stop: "maybe" });
    expect(agent.link.stopAll).toHaveBeenCalledTimes(1);
    expect(guide.get()).toMatchObject({ unsure: "Emergency stop.", draft: null });
    guide.press();
    mic.words("emergency stop", { stop: "maybe" });
    expect(agent.link.stopAll).toHaveBeenCalledTimes(2);
  });

  it("writes nothing for silence, and closes the microphone for whatever else begins", async () => {
    const { guide, mic } = setup();
    guide.press();
    mic.words("", { speech: false });
    expect(guide.get()).toMatchObject({ phase: "ready", draft: null, note: expect.stringContaining("nobody") as string });
    guide.press();
    const old = mic.now();
    await guide.hear("open the board");
    expect(mic.ear.cancel).toHaveBeenCalled();
    old?.onWords({ text: "too late", speech: true, stop: "no" });
    expect(guide.get().draft).toBeNull();
  });
});

describe("the voice button", () => {
  it("ends the speech at once and listens", async () => {
    const { guide, voice } = setup();
    await guide.startTour();
    voice.begin();
    guide.press();
    expect(voice.text()).toBeNull();
    expect(guide.get()).toMatchObject({ phase: "listening", tour: { playing: false } });
  });

  it("keeps what is for the orchestrator, and offers to start one", async () => {
    const { guide, voice, store, agent } = setup();
    await guide.hear("ask Bob how the editor is going");
    voice.begin();
    expect(guide.get().caption).toContain("None runs in Tab");
    expect(guide.get().offer).toBe(true);
    expect(store.get("kept.tab")).toMatchObject([{ text: "ask Bob how the editor is going" }]);
    await guide.hear("yes");
    voice.begin();
    // Words do not start one; the button does, and sends what was just said.
    expect(agent.link.start).not.toHaveBeenCalled();
    expect(guide.get()).toMatchObject({ offer: true, kept: [{ text: "ask Bob how the editor is going" }] });
    await guide.startOrchestrator("haiku");
    expect(agent.link.send).toHaveBeenCalledWith("ask Bob how the editor is going");
    expect(guide.get().kept).toEqual([]);
  });

  it("sends what was written before the start in order, and leaves what is older to a click", async () => {
    const { guide, agent } = setup();
    await guide.hear("first");
    await guide.hear("second");
    await guide.startOrchestrator("haiku");
    expect(agent.link.send.mock.calls).toEqual([["first"], ["second"]]);
    expect(guide.get()).toMatchObject({ kept: [], sending: [], phase: "ready" });
  });

  it("passes bare words to a running orchestrator, and keeps clear commands to itself", async () => {
    const { guide, voice, agent, hash } = setup();
    agent.set({ state: "ready" });
    const words = ["status", "inbox", "continue", "next", "wait", "yes", "no", "13", "show me what changed today"];
    for (const w of words) await guide.hear(w);
    expect(agent.link.hear.mock.calls.map(([w]) => w)).toEqual(words);
    expect(hash()).toBe(START);
    await guide.hear("open the board");
    voice.begin();
    expect(hash()).toBe("#/p/tab/boards");
    expect(agent.link.hear).toHaveBeenCalledTimes(words.length);
  });

  it("starts with the permissions chosen before, and says when the model has no Auto", async () => {
    const { guide, agent } = setup();
    await guide.allow("acceptEdits");
    expect(agent.link.setMode).not.toHaveBeenCalled();
    await guide.startOrchestrator("haiku");
    expect(agent.link.start).toHaveBeenCalledWith("haiku", "acceptEdits");
    agent.link.setMode.mockResolvedValueOnce("acceptEdits");
    await guide.allow("auto");
    expect(guide.get().note).toContain("no Auto");
    await guide.allow("default");
    expect(guide.get()).toMatchObject({ mode: "default", note: null });
  });

  it("keeps a message that did not arrive, and can send it again", async () => {
    const { guide, agent } = setup();
    agent.set({ state: "ready" });
    agent.link.hear.mockRejectedValueOnce(new Error("no answer"));
    await guide.hear("what is next");
    expect(guide.get()).toMatchObject({ sending: [], kept: [{ text: "what is next" }], note: expect.stringContaining("no answer") as string });
    await guide.send(guide.get().kept[0]?.id ?? 0);
    expect(agent.link.send).toHaveBeenCalledWith("what is next");
    expect(guide.get().kept).toEqual([]);
  });

  it("offers what a name could mean, and takes the number of one", async () => {
    const { guide, voice, hash } = setup();
    await guide.hear("open tab");
    voice.begin();
    const [first, second] = guide.get().choices;
    if (first === undefined || second === undefined) throw new Error("one thing at most fits “tab”");
    await guide.hear("the second one");
    voice.begin();
    expect(guide.get().choices).toEqual([]);
    expect(hash()).toBe(targetKey(second));
  });

  it("holds the tour on “stop”, and passes neither stop phrase on", async () => {
    const { guide, voice } = setup();
    await guide.startTour();
    voice.begin();
    await guide.hear("stop");
    expect(voice.text()).toBeNull();
    expect(guide.get().tour?.playing).toBe(false);
    await guide.hear("emergency shutdown");
    expect(voice.text()).toBeNull();
    expect(guide.get().caption).toContain("no agent runs in Tab");
    expect(guide.get().kept).toEqual([]);
  });

  it("reaches the orchestrator's server when React mounts it twice", async () => {
    const opened: string[] = [];
    class Socket {
      static CLOSING = 2;
      onmessage: ((m: { data: string }) => void) | null = null;
      onclose = null;
      constructor(url: string) {
        opened.push(url);
        setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: "sessions", sessions: [] }) }));
      }
      send() {}
      close() {}
    }
    vi.stubGlobal("WebSocket", Socket);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url === "/session/token" ? Response.json({ token: "t" }) : Response.json({ voices: [] }))));
    try {
      window.location.hash = "#/p/tab/boards";
      render(
        <StrictMode>
          <App client={new FixtureClient()} />
        </StrictMode>,
      );
      await userEvent.setup().click(within(screen.getByRole("group", { name: "Voice" })).getByRole("button", { name: "Chat" }));
      await waitFor(() => expect((screen.getAllByRole("button", { name: "Start an orchestrator" })[0] as HTMLButtonElement).disabled).toBe(false));
      expect(opened).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("is one chat on every screen: what is written appears in it, and an unsaved entry keeps its screen", async () => {
    const user = userEvent.setup();
    window.location.hash = "#/p/tab/sessions/2026-11-30-ui-shell-01";
    window.localStorage.clear();
    render(<App client={new FixtureClient()} />);
    expect(await screen.findByRole("complementary")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Chat" }));
    // One sidebar at a time.
    expect(screen.queryByRole("complementary")).toBeNull();
    const talk = screen.getByRole("log", { name: "The conversation" });
    // By name each time: there must never be a second place to write.
    const field = () => screen.getByRole("textbox", { name: "Message" });
    await user.type(field(), "open the board{Enter}");
    await waitFor(() => expect(window.location.hash).toBe("#/p/tab/boards"));
    expect(within(talk).getByText("open the board")).toBeTruthy();
    await user.type(field(), "tell Bob hello{Enter}");
    expect(talk.textContent).toContain("tell Bob hello waits for an orchestrator");
    expect(within(talk).getAllByText(/tell Bob hello/)).toHaveLength(1);
    expect(document.activeElement).toBe(field());

    act(() => {
      window.location.hash = "#/p/tab/sessions/2026-11-30-ui-shell-01?tab=conversation";
    });
    await user.type(await screen.findByRole("textbox", { name: "Feedback text" }), "half a thought");
    await user.type(field(), "open the board{Enter}");
    await waitFor(() => expect(talk.textContent).toContain("not saved"));
    expect(window.location.hash).toContain("/sessions/");
  });
});
