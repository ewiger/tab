/** The folder of a vault path: `a/b/c.hmd` is `a/b`. */
export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

/** True for links that leave Tab: a scheme or a protocol-relative URL. */
export function isExternal(href: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//");
}

/**
 * Resolves a link in the card at `from` to the vault path of the card it
 * names, or null when it does not name a card inside the vault.
 */
export function resolveCardLink(from: string, href: string): string | null {
  if (isExternal(href) || href.startsWith("#")) return null;
  const target = href.split("#")[0] ?? "";
  if (!target.endsWith(".hmd")) return null;
  const parts = target.startsWith("/") ? [] : dirname(from).split("/").filter((p) => p !== "");
  for (const segment of target.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  return parts.join("/");
}

/** The links in a card's Markdown source, as written. */
export function linksIn(body: string): string[] {
  return [...body.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1] ?? "").filter((h) => h !== "");
}
