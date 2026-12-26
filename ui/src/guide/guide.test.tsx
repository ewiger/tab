import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FixtureClient } from "../api/fixture";
import { App } from "../App";
import { parseCommand, readNumber } from "./commands";
import { GuideController, type Page } from "./controller";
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

const START = "#/p/tab/activity";

function setup() {
  let hash = START;
  let unsaved: string | null = null;
  const store = new Map<string, unknown>();
  const restored: number[] = [];
  const voice = fakeVoice();
  const client = new FixtureClient();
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
  const guide: GuideController = new GuideController(client, "tab", page, () => voice.speaker);
  return { guide, voice, client, page, store, restored, hash: () => hash, type: (field: string | null) => (unsaved = field) };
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
    const { guide, voice, store } = setup();
    await guide.hear("ask Bob how the editor is going");
    voice.begin();
    expect(guide.get().caption).toContain("None runs in Tab");
    expect(guide.get().offer).toBe(true);
    expect(store.get("kept.tab")).toMatchObject([{ text: "ask Bob how the editor is going" }]);
    await guide.hear("yes");
    voice.begin();
    expect(guide.get().caption).toContain("cannot start one yet");
    expect(guide.get().kept).toHaveLength(1);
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
    expect(guide.get().caption).toContain("runs no agents");
    expect(guide.get().kept).toEqual([]);
  });

  it("is on every screen of a project, and keeps an unsaved entry in place", async () => {
    const user = userEvent.setup();
    window.location.hash = "#/p/tab/sessions/2026-11-30-ui-shell-01";
    render(<App client={new FixtureClient()} />);
    const bar = screen.getByRole("group", { name: "Voice" });
    await user.click(await screen.findByRole("button", { name: /^Ready/ }));
    expect(bar.getAttribute("data-phase")).toBe("listening");
    expect(within(bar).getByText("simulated")).toBeTruthy();
    await user.type(within(bar).getByRole("textbox"), "open the board{Enter}");
    await waitFor(() => expect(window.location.hash).toBe("#/p/tab/boards"));

    act(() => {
      window.location.hash = "#/p/tab/sessions/2026-11-30-ui-shell-01";
    });
    await user.type(await screen.findByRole("textbox", { name: "Feedback text" }), "half a thought");
    await user.type(within(bar).getByRole("textbox"), "open the board{Enter}");
    await waitFor(() => expect(screen.getByTestId("caption").textContent).toContain("not saved"));
    expect(window.location.hash).toContain("/sessions/");
  });
});
