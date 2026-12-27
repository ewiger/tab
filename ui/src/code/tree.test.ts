import { describe, expect, it } from "vitest";
import { buildFolders, foldersOf } from "./FileTree";

describe("the tree of files", () => {
  it("puts folders first and sorts by name, whatever the order they came in", () => {
    const root = buildFolders(["b.md", "src/model.rs", "a10.md", "a2.md", "src/board/mod.rs", "doc/index.hmd"]);
    expect(root.folders.map((f) => f.path)).toEqual(["doc", "src"]);
    expect(root.files.map((f) => f.name)).toEqual(["a2.md", "a10.md", "b.md"]);
    expect(root.folders[1]?.folders[0]?.files).toEqual([{ name: "mod.rs", path: "src/board/mod.rs" }]);
  });

  it("names the folders to open for a file", () => {
    expect(foldersOf("src/board/mod.rs")).toEqual(["src", "src/board"]);
    expect(foldersOf("README.md")).toEqual([]);
  });
});
