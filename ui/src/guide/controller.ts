// What Tab does with what it hears, and how it leads a tour. Kept apart from
// React so that the rules can be tested on their own.
//
// It reads through the client and changes the address of the page. It calls
// none of the client's methods that write.

import type { TabClient } from "../api/client";
import { errorMessage } from "../api/errors";
import { hrefFor, type Route } from "../lib/router";
import { parseCommand, type Command, type Place } from "./commands";
import type { SpeechSettings, Speaker } from "./speech";
import { find, readIndex, targetKey, targetsOf, type Target } from "./targets";
import { buildTour, stepHash, type Step } from "./tour";

export type Phase = "ready" | "listening" | "thinking" | "speaking";

export interface Line {
  id: number;
  who: "tab" | "you";
  text: string;
}

export interface Tour {
  steps: Step[];
  at: number;
  /** Goes on by itself; false while it waits for the person. */
  playing: boolean;
  /** The current sentence was said to its end. */
  said: boolean;
}

export interface Kept {
  id: number;
  text: string;
}

export interface Settings extends SpeechSettings {
  /** The tour goes to its next step by itself. */
  auto: boolean;
}

export interface GuideState {
  phase: Phase;
  /** The last thing said by Tab, always in view. */
  caption: string;
  /** Something the person should know that is shown and not spoken. */
  note: string | null;
  log: Line[];
  tour: Tour | null;
  /** The things a name could mean, for the person to pick one. */
  choices: Target[];
  /** Tab has just offered to start an orchestrator. */
  offer: boolean;
  /** What was said for the orchestrator while there is none. */
  kept: Kept[];
  settings: Settings;
  /** How long the last sentence took to begin, in milliseconds. */
  delay: number | null;
}

/** Where the person was: a screen, and how far down it they had read. */
export interface Spot {
  hash: string;
  top: number;
}

/** The page, as the controller needs it. */
export interface Page {
  hash(): string;
  go(hash: string): void;
  /** How far down the current screen the person is. */
  top(): number;
  /** Scrolls the screen there once it has loaded. */
  restore(top: number): void;
  /** The name of a field with text that is not saved, or null. */
  unsaved(): string | null;
  load(key: string): unknown;
  save(key: string, value: unknown): void;
}

const DEFAULTS: Settings = { sound: true, voice: null, rate: 1, auto: true };
const BETWEEN_STEPS_MS = 900;
const LOG_LENGTH = 60;

const BACK = "Back to where you were.";
const FOR_ORCHESTRATOR = "That is for the orchestrator. None runs in Tab for this project, so I kept it; shall I start one?";

const PLACE_NAMES: Record<Place, string> = {
  boards: "The board",
  sessions: "The sessions",
  inbox: "Your inbox",
  knowledge: "Knowledge",
  activity: "Activity",
  hive: "Hive",
  discussions: "Discussions, which come later",
  agents: "Agents, which come later",
  team: "Team, which comes later",
  layouts: "The layouts",
  hub: "The hub",
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function readSettings(v: unknown): Settings {
  if (!isObject(v)) return DEFAULTS;
  return {
    sound: typeof v.sound === "boolean" ? v.sound : DEFAULTS.sound,
    voice: typeof v.voice === "string" && /^(kokoro|system):/.test(v.voice) ? v.voice : null,
    rate: typeof v.rate === "number" && v.rate >= 0.5 && v.rate <= 2 ? v.rate : DEFAULTS.rate,
    auto: typeof v.auto === "boolean" ? v.auto : DEFAULTS.auto,
  };
}

function readKept(v: unknown): Kept[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((k: unknown) => (isObject(k) && typeof k.id === "number" && typeof k.text === "string" ? [{ id: k.id, text: k.text }] : []));
}

export class GuideController {
  private state: GuideState;
  private readonly listeners = new Set<() => void>();
  private readonly speaker: Speaker;
  private readonly client: TabClient;
  private readonly project: string;
  private readonly page: Page;
  private ids = 0;
  /** Counts what Tab set out to do; work begun for an earlier count is dropped. */
  private turn = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The screens to go back through, oldest first. A whole tour leaves one. */
  private trail: Spot[] = [];
  private origin: Spot | null = null;
  private here: string;
  /** The sentences Tab says often were made ready. */
  private ready = false;
  /** The address Tab itself is going to, so that it is not taken for the person's move. */
  private going: string | null = null;

  constructor(client: TabClient, project: string, page: Page, speakerFor: (settings: () => SpeechSettings) => Speaker) {
    this.client = client;
    this.project = project;
    this.page = page;
    this.here = page.hash();
    this.state = {
      phase: "ready",
      caption: "",
      note: null,
      log: [],
      tour: null,
      choices: [],
      offer: false,
      kept: readKept(page.load(this.keptKey())),
      settings: readSettings(page.load("settings")),
      delay: null,
    };
    this.ids = Math.max(0, ...this.state.kept.map((k) => k.id));
    this.speaker = speakerFor(() => this.state.settings);
  }

  private keptKey(): string {
    return `kept.${this.project}`;
  }

  // For React.
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  readonly get = () => this.state;

  private set(patch: Partial<GuideState>) {
    this.state = { ...this.state, ...patch };
    for (const l of [...this.listeners]) l();
  }

  private setTour(patch: Partial<Tour>) {
    if (this.state.tour !== null) this.set({ tour: { ...this.state.tour, ...patch } });
  }

  private write(who: Line["who"], text: string) {
    this.ids += 1;
    this.set({ log: [...this.state.log, { id: this.ids, who, text }].slice(-LOG_LENGTH) });
  }

  /** Ends the speech and whatever was to follow it. Answers the number of what begins now. */
  private interrupt(): number {
    clearTimeout(this.timer);
    this.speaker.cancel();
    this.turn += 1;
    return this.turn;
  }

  /** Everything ends here: the person left the project. */
  dispose() {
    this.interrupt();
    this.set({ phase: "ready" });
    this.setTour({ playing: false });
  }

  /** The settings were changed elsewhere; they hold from the next sentence on. */
  adoptSettings() {
    this.set({ settings: readSettings(this.page.load("settings")) });
  }

  configure(patch: Partial<Settings>) {
    const settings = { ...this.state.settings, ...patch };
    this.set({ settings });
    this.page.save("settings", settings);
    // The sentence under way is said again as now wanted, so sound off is silent at once.
    const speaking = this.state.phase === "speaking" || (this.state.phase === "thinking" && this.state.tour?.playing === true);
    if (speaking && ("sound" in patch || "voice" in patch || "rate" in patch)) {
      if (this.state.tour?.playing === true) this.play(this.state.tour.at);
      else this.say(this.state.caption, { quietly: true });
    }
  }

  /** Shows a sentence and says it. `then` runs when it has been said to its end. */
  private say(text: string, how: { begins?: () => void; then?: () => void; quietly?: boolean } = {}) {
    const turn = this.interrupt();
    // The voice takes a moment to begin; until then nothing is said to be said.
    this.set({ phase: "thinking", note: null });
    this.speaker.say(text, {
      onStart: (delay) => {
        if (turn !== this.turn) return;
        this.set({ phase: "speaking", caption: text, delay });
        if (how.quietly !== true) this.write("tab", text);
        how.begins?.();
        if (!this.ready) {
          this.ready = true;
          this.speaker.prepare?.([FOR_ORCHESTRATOR, BACK, `${PLACE_NAMES.boards}.`]);
        }
      },
      onTrouble: (why) => turn === this.turn && this.set({ note: why }),
      onEnd: () => {
        if (turn !== this.turn) return;
        this.set({ phase: "ready" });
        how.then?.();
      },
    });
  }

  /** Shows a sentence without saying it, after the person asked for quiet. */
  private show(text: string) {
    this.interrupt();
    this.set({ phase: "ready", caption: text, note: null });
    this.write("tab", text);
  }

  // Moving between screens.

  /** Says where the text is that keeps the screen from changing, or null when it may change. */
  private held(hash: string): string | null {
    if (hash === this.page.hash()) return null;
    const field = this.page.unsaved();
    return field === null ? null : `I stay here, because “${field}” holds text that is not saved.`;
  }

  /** The page's address changed, by Tab or by the person. `top` is how far down the old screen they were. */
  moved(top: number) {
    const hash = this.page.hash();
    if (hash === this.here) return;
    if (this.going !== hash) this.trail.push({ hash: this.here, top });
    this.going = null;
    this.here = hash;
  }

  private goTo(hash: string, remember: boolean) {
    if (hash === this.page.hash()) return;
    if (remember) this.trail.push({ hash: this.page.hash(), top: this.page.top() });
    this.going = hash;
    this.page.go(hash);
  }

  /** Opens a screen as its sentence begins. */
  private open(route: Route, sentence: string) {
    const hash = hrefFor(route);
    const held = this.held(hash);
    if (held !== null) return this.say(`${held} Save or cancel it, then ask again.`);
    this.say(sentence, { begins: () => this.held(hash) === null && this.goTo(hash, true) });
  }

  private goBack() {
    while (this.trail[this.trail.length - 1]?.hash === this.page.hash()) this.trail.pop();
    const spot = this.trail[this.trail.length - 1];
    if (spot === undefined) return this.say("There is nothing to go back to.");
    this.returnTo(spot, BACK, () => this.trail.pop());
  }

  private returnTo(spot: Spot, sentence: string, done: () => void) {
    const held = this.held(spot.hash);
    if (held !== null) return this.say(`${held} Save or cancel it, then ask again.`);
    this.say(sentence, {
      begins: () => {
        if (this.held(spot.hash) !== null) return;
        done();
        this.goTo(spot.hash, false);
        this.page.restore(spot.top);
      },
    });
  }

  // The voice button.

  press() {
    const { phase } = this.state;
    if (phase === "listening") return this.quiet();
    // While Tab speaks or thinks, that ends at once.
    this.interrupt();
    this.setTour({ playing: false });
    this.set({ phase: "listening", note: null });
  }

  /** Back to ready, with nothing said. */
  quiet() {
    this.interrupt();
    this.set({ phase: "ready" });
    this.setTour({ playing: false });
  }

  /** A click or a key outside the voice bar: the person comes first. */
  personActs() {
    const { tour, phase } = this.state;
    if (tour?.playing !== true) return;
    this.interrupt();
    this.set({ phase: phase === "speaking" ? "ready" : phase, note: "Paused, because you clicked or typed. “Go on” continues." });
    this.setTour({ playing: false });
  }

  /** What was heard, or typed. The same for both. */
  async hear(text: string): Promise<void> {
    const words = text.trim();
    if (words === "") return this.quiet();
    this.interrupt();
    this.setTour({ playing: false });
    this.set({ note: null });
    this.write("you", words);
    const { choices, offer } = this.state;
    this.set({ choices: [], offer: false });
    await this.act(parseCommand(words), words, choices, offer);
  }

  private async act(command: Command, words: string, choices: Target[], offer: boolean): Promise<void> {
    const { tour } = this.state;
    switch (command.do) {
      case "shutdown":
        return this.shutdown();
      case "stop":
        return this.show(tour === null ? "Stopped. Agents are not affected." : "Stopped. The tour waits, and agents are not affected.");
      case "place":
        return this.open(this.placeRoute(command.place), `${PLACE_NAMES[command.place]}.`);
      case "open":
        return this.find(command, words);
      case "pick": {
        const target = choices[command.at - 1];
        if (target !== undefined) return this.openTarget(target);
        return choices.length > 0 ? this.offerChoices(choices, `There are only ${choices.length}.`) : this.forOrchestrator(words);
      }
      case "back":
        if (tour !== null && !this.wandered(tour)) return this.previous();
        return this.goBack();
      case "return":
        return this.origin === null ? this.goBack() : this.endTour(true);
      case "tour":
        return this.startTour();
      case "yes":
        return offer ? this.startOrchestrator() : this.forOrchestrator(words);
      case "no":
        return offer ? this.say("All right. What you said stays here until there is one.") : this.forOrchestrator(words);
      case "other":
        return this.forOrchestrator(words);
      case "next":
      case "go-on":
      case "wait":
      case "repeat":
      case "end-tour":
        if (tour === null) return this.say("There is no tour open; say “start the tour” for one.");
        if (command.do === "next") return this.next();
        if (command.do === "go-on") return this.goOn();
        if (command.do === "wait") return this.wait();
        if (command.do === "repeat") return this.play(tour.at);
        return this.endTour(false);
    }
  }

  private placeRoute(place: Place): Route {
    const { project } = this;
    switch (place) {
      case "hub":
        return { screen: "hub" };
      case "boards":
        return { screen: "boards", project, board: null, issue: null };
      case "knowledge":
        return { screen: "knowledge", project, path: null };
      case "hive":
        return { screen: "hive", project, tab: null };
      case "layouts":
        return { screen: "layouts", project, layout: "stage", issue: null };
      case "discussions":
      case "agents":
      case "team":
        return { screen: "later", project, section: place };
      default:
        return { screen: place, project };
    }
  }

  private async find(command: Extract<Command, { do: "open" }>, words: string): Promise<void> {
    const turn = this.turn;
    this.set({ phase: "thinking" });
    let found: Target[];
    try {
      found = find(targetsOf(this.project, await readIndex(this.client, this.project)), command.kind, command.name);
    } catch (error: unknown) {
      if (turn === this.turn) this.say(`I could not read the project: ${errorMessage(error)}`);
      return;
    }
    if (turn !== this.turn) return;
    const [only] = found;
    if (only !== undefined && found.length === 1) return this.openTarget(only);
    if (found.length > 1) return this.offerChoices(found.slice(0, 5), found.length > 5 ? `${found.length} things fit; here are five.` : `${found.length} things fit.`);
    // Naming a kind makes it a command, unless it goes on like a message.
    if (command.kind !== null && !/\b(and|then|to|tell|ask|with)\b/i.test(command.name)) {
      return this.say(`I find no ${command.kind} “${command.name}” in this project.`);
    }
    this.forOrchestrator(words);
  }

  private offerChoices(choices: Target[], how: string) {
    this.set({ choices });
    this.say(`${how} Which one do you mean?`);
  }

  openTarget(target: Target) {
    this.set({ choices: [] });
    this.open(target.route, target.kind === "card" || target.kind === "session" ? `${target.title}.` : `${target.label}. ${target.title}.`);
  }

  choose(target: Target) {
    if (this.state.choices.some((c) => targetKey(c) === targetKey(target))) this.openTarget(target);
  }

  // Agents. This prototype runs none, and says so.

  shutdown() {
    const waits = this.state.tour !== null;
    this.show(`Emergency shutdown heard. There is nothing to stop: this prototype runs no agents, and cannot reach those you run elsewhere.${waits ? " The tour waits." : ""}`);
    this.setTour({ playing: false });
  }

  private forOrchestrator(words: string) {
    this.ids += 1;
    const kept = [...this.state.kept, { id: this.ids, text: words }];
    this.keep(kept);
    this.set({ offer: true });
    this.say(FOR_ORCHESTRATOR);
  }

  private keep(kept: Kept[]) {
    this.set({ kept });
    this.page.save(this.keptKey(), kept);
  }

  drop(id: number) {
    this.keep(this.state.kept.filter((k) => k.id !== id));
  }

  startOrchestrator() {
    this.set({ offer: false });
    this.say("This prototype cannot start one yet, and what you said stays kept.");
  }

  // The tour.

  /** The person has gone to another screen than the one the tour showed last. */
  private wandered(tour: Tour): boolean {
    for (let i = tour.at; i >= 0; i -= 1) {
      const step = tour.steps[i];
      const hash = step === undefined ? null : stepHash(step);
      if (hash !== null) return hash !== this.page.hash();
    }
    return false;
  }

  async startTour(): Promise<void> {
    const turn = this.interrupt();
    this.set({ phase: "thinking", note: null, choices: [], offer: false });
    try {
      const steps = await buildTour(this.client, this.project);
      if (turn !== this.turn) return;
      // A tour begun again from inside a tour still returns to where the first began.
      this.origin ??= { hash: this.page.hash(), top: this.page.top() };
      this.set({ tour: { steps, at: 0, playing: true, said: false } });
      this.play(0);
    } catch (error: unknown) {
      if (turn === this.turn) this.say(`I could not read the project: ${errorMessage(error)}`);
    }
  }

  play(at: number) {
    const { tour } = this.state;
    const step = tour?.steps[at];
    if (tour === null || step === undefined) return;
    const hash = stepHash(step);
    const held = hash === null ? null : this.held(hash);
    this.set({ tour: { ...tour, at, playing: held === null, said: false } });
    if (held !== null) return this.say(`${held} Save or cancel it, then say “go on”.`);
    this.say(step.say, {
      begins: () => {
        if (hash !== null) this.goTo(hash, false);
        this.speaker.prepare?.(tour.steps.slice(at + 1, at + 3).map((s) => s.say));
      },
      then: () => {
        const last = at === tour.steps.length - 1;
        const { auto } = this.state.settings;
        this.setTour({ said: true, playing: auto && !last });
        if (auto && !last) this.timer = setTimeout(() => this.play(at + 1), BETWEEN_STEPS_MS);
      },
    });
  }

  next() {
    const { tour } = this.state;
    if (tour === null) return;
    if (tour.at + 1 < tour.steps.length) return this.play(tour.at + 1);
    this.setTour({ playing: false });
    this.say("That was the last step; “take me back” returns you to where you started.");
  }

  /** The sentence that was cut short again, or the next one. */
  goOn() {
    const { tour } = this.state;
    if (tour === null) return;
    if (tour.said) this.next();
    else this.play(tour.at);
  }

  previous() {
    const { tour } = this.state;
    if (tour === null) return;
    if (tour.at > 0) this.play(tour.at - 1);
    else this.endTour(true);
  }

  wait() {
    this.interrupt();
    this.setTour({ playing: false });
    this.set({ phase: "ready", note: "The tour waits. “Go on” continues." });
  }

  /** Closes the tour, and returns the person to where they were when it began if `home`. */
  endTour(home: boolean) {
    const { origin } = this;
    const close = () => {
      this.origin = null;
      this.set({ tour: null });
    };
    if (home && origin !== null) return this.returnTo(origin, BACK, close);
    if (origin !== null) this.trail.push(origin);
    close();
    this.say("The tour is over; “go back” returns you to where it began.");
  }
}
