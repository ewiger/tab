import type { Roots } from "./api";
export interface Position { line: number; character: number }
/** What the shell needs of an editor. Each candidate implements it. */
export interface Editor {
  /** Shows a file, keeping its undo history and its place when it was open before. */
  open(path: string, text: string, at?: Position): void;
  close(path: string): void;
  text(path: string): string | null;
  /** Brings a version from disk into an open file as an edit. */
  reload(path: string, text: string): void;
  /** Shows `proposed` against `base`; each change can be taken or refused. A change left undecided is kept or dropped. */
  review(path: string, base: string, proposed: string, undecided: "keep" | "drop", done: (text: string) => void): void;
  endReview(): void;
  dispose(): void;
}
export interface EditorHost {
  roots: Roots;
  cards: () => string[];
  changed(path: string): void;
  /** An edit reached a file that has no tab, as a rename does. The editor holds its text from now on. */
  touched(path: string): void;
  save(path: string): void;
  /** Go to definition left the file. */
  goto(path: string, at: Position): Promise<void>;
}
export type CreateEditor = (element: HTMLElement, host: EditorHost) => Editor;
