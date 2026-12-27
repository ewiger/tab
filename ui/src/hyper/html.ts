import { isExternal, resolveCardLink } from "../lib/paths";

export interface Links {
  /** The in-app address of a card, and of a place in it. */
  href: (path: string, at?: string) => string;
  /** Whether the vault has a card at this path. */
  has: (path: string) => boolean;
}

/** Turns a link into plain text that says why it leads nowhere. */
function leadsNowhere(a: HTMLAnchorElement, why: string): void {
  a.removeAttribute("href");
  a.classList.add("unresolved-link");
  a.title = why;
}

function fixReference(a: HTMLAnchorElement, links: Links): void {
  const { hmdPath: path, hmdFragment: fragment, hmdFragmentKind: kind, hmdTarget: target = "" } = a.dataset;
  if (path !== undefined) {
    a.href = links.href(path, fragment === undefined ? undefined : kind === "block" ? `^${fragment}` : fragment);
    a.classList.add("card-link");
  } else if (a.classList.contains("hmd-ambiguous")) {
    leadsNowhere(a, `${target} names several cards: ${(a.dataset.hmdCandidates ?? "").split(",").join(", ")}`);
  } else {
    leadsNowhere(a, a.classList.contains("hmd-escapes") ? `${target} is outside the vault` : `No card is named ${target}`);
  }
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function fixLink(a: HTMLAnchorElement, from: string, links: Links): void {
  const href = a.getAttribute("href") ?? "";
  // The two ends of a footnote find each other on the page; see `followFootnote`.
  if (/^#fn(ref)?\d/.test(href)) return;
  if (/^(https?|mailto):/i.test(href)) {
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.classList.add("external-link");
    a.title = href;
    return;
  }
  const hash = href.indexOf("#");
  const at = hash < 0 || hash === href.length - 1 ? undefined : decoded(href.slice(hash + 1));
  const card = href.startsWith("#") ? from : resolveCardLink(from, decoded(hash < 0 ? href : href.slice(0, hash)));
  if (card !== null && links.has(card)) {
    a.href = links.href(card, at);
    a.classList.add("card-link");
  } else {
    leadsNowhere(a, isExternal(href) ? `Tab does not open ${href}` : `No card at ${decoded(href)}`);
  }
}

/** Says which image stands here. Nothing is fetched because a card was opened. */
function fixImage(img: HTMLImageElement, doc: Document): void {
  const src = img.getAttribute("src") ?? "";
  const remote = /^https?:/i.test(src);
  const box = doc.createElement(remote && img.closest("a") === null ? "a" : "span");
  box.className = "hyper-image";
  box.textContent = `Image: ${img.alt === "" ? decoded(src) : img.alt}`;
  box.title = decoded(src);
  if (box.tagName === "A") {
    box.setAttribute("href", src);
    box.setAttribute("target", "_blank");
    box.setAttribute("rel", "noopener noreferrer");
  }
  img.replaceWith(box);
}

/**
 * Makes a block of the renderer's HTML fit Tab: a link to a card opens it in
 * Tab, any other opens outside in a new window, and one that leads nowhere is
 * no link. The renderer has escaped any HTML the card itself holds.
 */
export function fitHtml(html: string, from: string, links: Links): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  // The links first: an image that becomes one is finished already.
  for (const a of doc.querySelectorAll("a")) {
    if (a.dataset.hmdTarget !== undefined) fixReference(a, links);
    else fixLink(a, from, links);
  }
  for (const img of doc.querySelectorAll("img")) fixImage(img, doc);
  // A box is ticked in the card's text, not on the page.
  for (const box of doc.querySelectorAll("input")) box.disabled = true;
  return doc.body.innerHTML;
}
