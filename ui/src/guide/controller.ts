// What Tab does with what it hears, how it leads a tour, and how it passes
// words to the orchestrator and says what comes back. Kept apart from React so
// that the rules can be tested on their own.
//
// It reads through the client and changes the address of the page. It calls
// none of the client's methods that write. It never answers a request for
// permission: that takes a click in the chat.

import type { TabClient } from "../api/client";
import { errorMessage } from "../api/errors";
import { hrefFor, type Route } from "../lib/router";
import { normalise, parseCommand, readNumber, type Command, type Place } from "./commands";
import { isRunning, reportWords, type Heard, type Link, type News, type Report, type Mode } from "./session";
import type { Ear, Words } from "./ear";
import type { SpeechSettings, Speaker } from "./speech";
import { find, readIndex, targetKey, targetsOf, type Target } from "./targets";
import { buildTour, stepHash, type Step } from "./tour";

export type Phase = "ready" | "listening" | "thinking" | "speaking";

export interface Line {
  id: number;
  who: "tab" | "you" | "orchestrator";
  text: string;
  at: number;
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
  /** While the microphone is on: what was understood so far, which may still change. */
  hearing: { open: boolean; live: string; level: number } | null;
  /** Words that were spoken and wait for the person to read and send them. */
  draft: { id: number; text: string } | null;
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
  /** Words close to the stop phrase, which Tab has just asked about. */
  unsure: string | null;
  /** On its way to the orchestrator. */
  sending: Kept[];
  /** What did not reach the orchestrator, because none runs or it could not be sent. */
  kept: Kept[];
  /** What the next orchestrator may do without asking. One that runs has its own. */
  mode: Mode;
  /** The chat with the orchestrator is in view beside the screen. */
  chat: boolean;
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
const FOR_ORCHESTRATOR = "None runs in Tab for this project, so this waits. It is sent when you start one.";
/** A command says what to do; a bare word like “status” is a message. */
const VERB = /^(open|show|go|take|bring|switch)\b/;
/** Words that could be meant for an open request. Tab does not guess. */
const ANSWERS = /^(yes|yes please|yeah|yep|ok|okay|sure|no|no thanks|nope|allow|allow it|allow once|approve|approved|accept|confirm|do it|go ahead|refuse|deny|reject)$/;
const UNSURE = "Do you want to stop every agent? Say it again, or press a button.";
const AGAIN_MS = 10_000;

const PLACE_NAMES: Record<Place, string> = {
  boards: "The board",
  sessions: "The sessions",
  inbox: "Your inbox",
  knowledge: "Knowledge",
  code: "Code",
  status: "Status",
  genome: "The genome",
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
  /** The line with the words that are being acted on. */
  private asked = 0;
  /** What was written since the page opened, and waits for an orchestrator. Older words wait for a click. */
  private readonly fresh = new Set<number>();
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
  readonly link: Link;
  private readonly ear: Ear;
  /** Spoken words that came close to the stop phrase, and when. */
  private doubt: { same: string; at: number } | null = null;
  /** What the orchestrator wants said and shown, in its order. */
  private news: News[] = [];
  /** Asked to be quiet, until the person sends something again. The chat still shows it all. */
  private hushed = false;
  /** A screen it named is being looked up. */
  private showing = false;

  constructor(client: TabClient, project: string, page: Page, speakerFor: (settings: () => SpeechSettings) => Speaker, link: Link, ear: Ear) {
    this.ear = ear;
    this.link = link;
    this.client = client;
    this.project = project;
    this.page = page;
    this.here = page.hash();
    this.state = {
      phase: "ready",
      hearing: null,
      draft: null,
      caption: "",
      note: null,
      log: [],
      tour: null,
      choices: [],
      offer: false,
      unsure: null,
      sending: [],
      mode: "default",
      kept: readKept(page.load(this.keptKey())),
      chat: page.load("chat") === true,
      settings: readSettings(page.load("settings")),
      delay: null,
    };
    this.ids = Math.max(0, ...this.state.kept.map((k) => k.id));
    this.speaker = speakerFor(() => this.state.settings);
    link.listen((news) => {
      this.news.push(news);
      this.pump();
    });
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
    this.set({ log: [...this.state.log, { id: this.ids, who, text, at: Date.now() }].slice(-LOG_LENGTH) });
  }

  /** Ends the speech and whatever was to follow it. Answers the number of what begins now. */
  private interrupt(): number {
    clearTimeout(this.timer);
    this.speaker.cancel();
    // Nothing else goes on while Tab listens, so whatever begins closes the microphone.
    this.ear.cancel();
    if (this.state.hearing !== null) this.set({ hearing: null });
    this.turn += 1;
    return this.turn;
  }

  /** Everything ends here: the person left the project. Its link is closed with it, and gives no more news. */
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
  private say(text: string, how: { begins?: () => void; then?: () => void; quietly?: boolean; who?: Line["who"] } = {}) {
    const turn = this.interrupt();
    // The voice takes a moment to begin; until then nothing is said to be said.
    this.set({ phase: "thinking", note: null });
    this.speaker.say(text, {
      onStart: (delay) => {
        if (turn !== this.turn) return;
        this.set({ phase: "speaking", caption: text, delay });
        if (how.quietly !== true) this.write(how.who ?? "tab", text);
        how.begins?.();
        if (!this.ready) {
          this.ready = true;
          this.speaker.prepare?.([BACK, `${PLACE_NAMES.boards}.`]);
        }
      },
      onTrouble: (why) => turn === this.turn && this.set({ note: why }),
      onEnd: () => {
        if (turn !== this.turn) return;
        this.set({ phase: "ready" });
        how.then?.();
        this.pump();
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
    this.news = [];
    const { phase } = this.state;
    if (phase === "listening") return this.finish();
    // What is heard is written there.
    this.openChat(true);
    // While Tab speaks or thinks, that ends at once.
    const turn = this.interrupt();
    this.setTour({ playing: false });
    this.set({ phase: "listening", note: null, hearing: { open: false, live: "", level: 0 } });
    const hearing = (patch: Partial<NonNullable<GuideState["hearing"]>>) => {
      if (turn === this.turn && this.state.hearing !== null) this.set({ hearing: { ...this.state.hearing, ...patch } });
    };
    this.ear.start({
      onOpen: () => hearing({ open: true }),
      onLive: (live) => hearing({ live }),
      onLevel: (level) => hearing({ level }),
      onFull: () => turn === this.turn && this.set({ phase: "thinking", note: "That was the longest recording, so I stopped listening." }),
      onWords: (words) => turn === this.turn && this.heard(words),
      onTrouble: (why) => turn === this.turn && this.set({ phase: "ready", hearing: null, note: why }),
    });
  }

  /** Closes the microphone. The whole is written once more, and those words count. */
  private finish() {
    this.set({ phase: "thinking" });
    this.ear.finish();
  }

  /**
   * What was spoken. The person reads it before it goes to an agent. Only what
   * Tab answers itself happens at once: the stop phrase, and commands that
   * change nothing but the screen.
   */
  private heard({ text, speech, stop }: Words) {
    this.set({ phase: "ready", hearing: null, unsure: null });
    if (!speech || text === "") {
      this.set({ note: speech ? "I could not make out words, so nothing was written." : "I heard nobody speak, so nothing was written." });
      return this.pump();
    }
    const same = normalise(text);
    const again = this.doubt?.same === same && Date.now() - this.doubt.at < AGAIN_MS;
    this.doubt = stop === "maybe" && !again ? { same, at: Date.now() } : null;
    if (stop === "yes" || (stop === "maybe" && again)) {
      this.write("you", text);
      void this.shutdown();
      return;
    }
    if (stop === "maybe") {
      this.write("you", text);
      this.set({ unsure: text });
      return this.say(`I heard “${text}” ${UNSURE}`);
    }
    const command = parseCommand(text);
    if (this.own(command) && this.isCommand(command, text)) {
      void this.hear(text);
      return;
    }
    this.ids += 1;
    this.set({ draft: { id: this.ids, text }, note: "This is what I heard. Correct it if needed; Enter sends it." });
    this.pump();
  }

  /** Whether Tab answers this itself for certain, so that nothing of it can reach an agent. */
  private own(command: Command): boolean {
    if (command.do === "open") return command.kind !== null && readNumber(command.name) !== null;
    if (command.do === "pick") return this.state.choices.length > 0;
    return !["other", "yes", "no", "shutdown"].includes(command.do);
  }

  /** Whether the words are for Tab. In doubt they are a message, so that nothing written to the agent is lost. */
  private isCommand(command: Command, words: string): boolean {
    const said = normalise(words);
    switch (command.do) {
      case "place":
        return VERB.test(said);
      case "open":
        return !isRunning(this.link.get().state) || this.own(command);
      case "back":
        return this.state.tour !== null || said === "go back";
      case "next":
      case "go-on":
      case "wait":
      case "repeat":
      case "end-tour":
        return this.state.tour !== null;
      default:
        return true;
    }
  }

  /** Back to ready, with nothing said. */
  quiet() {
    this.news = [];
    this.interrupt();
    this.set({ phase: "ready" });
    this.setTour({ playing: false });
  }

  /** The spoken words are not wanted. */
  forget() {
    this.set({ draft: null, note: null });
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
    if (words === "") return;
    this.news = [];
    this.interrupt();
    this.setTour({ playing: false });
    this.set({ note: null });
    this.write("you", words);
    this.asked = this.ids;
    const { choices, offer } = this.state;
    this.set({ choices: [], offer: false, unsure: null, draft: null });
    await this.act(parseCommand(words), words, choices, offer);
  }

  private async act(command: Command, words: string, choices: Target[], offer: boolean): Promise<void> {
    const { tour } = this.state;
    if (command.do === "shutdown") return this.shutdown();
    if (this.link.get().asks > 0 && ANSWERS.test(normalise(words))) {
      this.set({ chat: true });
      return this.say("I do not answer that for you: only a click in the chat allows or refuses it.");
    }
    if (!this.isCommand(command, words)) return this.forOrchestrator(words);
    switch (command.do) {
      case "stop":
        this.hushed = true;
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
        if (!offer || isRunning(this.link.get().state)) return this.forOrchestrator(words);
        this.set({ offer: true });
        return this.say("It uses your allowance, so it takes a click: press “Start an orchestrator”.");
      case "no":
        return offer && !isRunning(this.link.get().state) ? this.say("All right. What you said stays here until there is one.") : this.forOrchestrator(words);
      case "other":
        return this.forOrchestrator(words);
      case "next":
      case "go-on":
      case "wait":
      case "repeat":
      case "end-tour":
        if (tour === null) return;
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
      case "code":
        return { screen: "code", project, path: null };
      case "hive":
        return { screen: "hive", project, tab: null };
      case "layouts":
        return { screen: "layouts", project, layout: "stage", issue: null };
      case "discussions":
      case "agents":
      case "team":
        return { screen: "later", project, section: place };
      case "status":
        return { screen: "status", project, view: "report", show: "all" };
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

  // The orchestrator.

  /** Stops every agent, for real. What it says afterwards is what the server reports, and no more. */
  async shutdown(): Promise<void> {
    this.news = [];
    this.setTour({ playing: false });
    this.show("Emergency shutdown. Stopping every agent…");
    this.set({ unsure: null });
    const { turn } = this;
    let text: string;
    try {
      text = this.shutdownWords(await this.link.stopAll());
    } catch (error: unknown) {
      const why = errorMessage(error);
      text = `I CANNOT TELL whether the agents stopped: ${why}. In a terminal, run “node session/stop-cold.mjs” in Tab's own folder.`;
      this.set({ note: null });
    }
    // What the person did meanwhile is not interrupted, but the result is always shown.
    if (turn === this.turn) this.show(text);
    else {
      this.write("tab", text);
      this.set({ note: text });
    }
  }

  private shutdownWords(reports: Report[]): string {
    const waits = this.state.tour === null ? "" : " The tour waits.";
    if (reports.length === 0) return `Emergency shutdown: no agent runs in Tab, so there was nothing to stop. Those you run elsewhere are not reached.${waits}`;
    const bad = reports.some((r) => !r.ok);
    if (reports.some((r) => r.detached.length > 0)) this.openChat(true);
    return `Emergency shutdown ${bad ? "did NOT stop everything, or could not check" : "done"}. ${reports.map(reportWords).join(" ")}${waits}`;
  }

  /** The words that came close to the stop phrase were a message after all. */
  async wasMessage(): Promise<void> {
    const words = this.state.unsure;
    if (words === null) return;
    this.interrupt();
    this.set({ unsure: null });
    await this.forOrchestrator(words, true);
  }

  private async forOrchestrator(words: string, surely = false): Promise<void> {
    if (!isRunning(this.link.get().state)) {
      // A near miss of the stop phrase is not something to keep as a message.
      if (!surely && /^emergency( \w+){0,3}$/.test(normalise(words))) return this.shutdown();
      this.keepWords(words);
      return this.set({ phase: "ready", offer: true, caption: FOR_ORCHESTRATOR });
    }
    const turn = this.turn;
    this.unwrite();
    this.ids += 1;
    const { ids: id } = this;
    this.set({ sending: [...this.state.sending, { id, text: words }] });
    let heard: Heard;
    try {
      heard = await (surely ? this.link.send(words) : this.link.hear(words));
      // Whatever else the server takes it for, the person wrote it to the agent.
      if (heard.kind === "other") heard = await this.link.send(words);
    } catch (error: unknown) {
      this.keepWords(words);
      this.set({ note: `That did not reach the orchestrator: ${errorMessage(error)}.` });
      if (turn === this.turn) this.set({ phase: "ready" });
      return;
    } finally {
      this.set({ sending: this.state.sending.filter((s) => s.id !== id) });
    }
    if (heard.kind === "stopped") return this.show(this.shutdownWords(heard.reports));
    if (turn !== this.turn) return;
    if (heard.kind === "unsure") {
      this.set({ unsure: words });
      return this.say(UNSURE);
    }
    if (heard.kind === "sent") {
      this.hushed = false;
      this.openChat(true);
      this.set({ phase: "ready", caption: "", note: null });
    } else this.set({ phase: "ready" });
    this.pump();
  }

  /** Says and shows the next thing from the orchestrator, when nothing else is being said, heard or led. */
  private pump(): void {
    if (this.showing || this.state.phase !== "ready" || this.state.tour?.playing === true) return;
    const next = this.news.shift();
    if (next === undefined) return;
    if (next.kind === "sentence" && this.hushed) return this.pump();
    if (next.kind === "sentence") return this.say(next.text, { who: "orchestrator" });
    if (next.kind === "ask") {
      // Answered while something else was being said.
      if (this.link.get().asks === 0) return this.pump();
      this.openChat(true);
      return this.say("The orchestrator asks for your permission, in the chat.");
    }
    this.showing = true;
    void this.showScreen(next.route).finally(() => {
      this.showing = false;
      this.pump();
    });
  }

  /** Opens a screen that the orchestrator named, unless a text there is not saved. */
  private async showScreen(asked: string): Promise<void> {
    const [, first = "", name] = asked.split("/");
    const { project, turn } = this;
    let route: Route | null = null;
    if (name === undefined) {
      const command = parseCommand(first);
      route = command.do === "place" ? this.placeRoute(command.place) : null;
    } else {
      const kind = ({ issues: "issue", proposals: "proposal", sessions: "session" } as const)[first];
      try {
        const targets = kind === undefined ? [] : targetsOf(project, await readIndex(this.client, project)).filter((t) => t.kind === kind);
        const wanted = name.replace(/^TAB-/i, "").toLowerCase();
        route = targets.find((t) => hrefFor(t.route).toLowerCase().includes(wanted))?.route ?? null;
      } catch {
        // Told below, as a screen that is not there.
      }
      if (turn !== this.turn) return;
    }
    if (route === null) return this.set({ note: `The orchestrator named a screen that I do not find: ${asked}` });
    const hash = hrefFor(route);
    const held = this.held(hash);
    if (held !== null) return this.set({ note: `${held} The orchestrator wanted to show ${asked}.` });
    this.goTo(hash, true);
  }

  openChat(chat: boolean) {
    if (chat === this.state.chat) return;
    this.set({ chat });
    this.page.save("chat", chat);
  }

  /** The words stand in the conversation as a message now, and not also as something said to Tab. */
  private unwrite() {
    this.set({ log: this.state.log.filter((l) => l.id !== this.asked) });
  }

  private keepWords(text: string) {
    this.unwrite();
    this.ids += 1;
    this.fresh.add(this.ids);
    this.keep([...this.state.kept, { id: this.ids, text }]);
  }

  private keep(kept: Kept[]) {
    this.set({ kept });
    this.page.save(this.keptKey(), kept);
  }

  drop(id: number) {
    this.keep(this.state.kept.filter((k) => k.id !== id));
  }

  /** Sends one of the kept messages. */
  async send(id: number): Promise<void> {
    const kept = this.state.kept.find((k) => k.id === id);
    if (kept === undefined || !isRunning(this.link.get().state)) return;
    this.drop(id);
    this.interrupt();
    await this.forOrchestrator(kept.text, true);
  }

  /** Only a press of the button calls this. What was written since the page opened is sent to it, in order. */
  async startOrchestrator(model: string): Promise<void> {
    this.openChat(true);
    this.set({ offer: false });
    try {
      await this.link.start(model, this.state.mode);
    } catch (error: unknown) {
      this.set({ note: `The orchestrator did not start: ${errorMessage(error)}.` });
      return;
    }
    for (const k of this.state.kept.filter((k) => this.fresh.has(k.id))) await this.send(k.id);
  }

  /** What the agent may do without asking, from now on. Only a choice in the page calls this. */
  async allow(mode: Mode): Promise<void> {
    if (!isRunning(this.link.get().state)) return this.set({ mode, note: null });
    try {
      const now = await this.link.setMode(mode);
      this.set({ mode: now, note: now === mode ? null : "This model has no Auto, so it accepts edits and asks for the rest." });
    } catch (error: unknown) {
      this.set({ note: `The permissions did not change: ${errorMessage(error)}.` });
    }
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
    this.openChat(true);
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
