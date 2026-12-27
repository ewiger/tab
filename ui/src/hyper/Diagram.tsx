import type { DiagramBlock } from "@hypermarkdown/core";
import { useEffect, useState } from "react";
import type { TabClient } from "../api/client";
import { errorMessage } from "../api/errors";
import type { DiagramEngine, Drawing } from "../api/types";
import { useApp } from "../lib/app";

/** The drawings of this visit, by engine and source: the same source draws the same picture. */
const drawn = new Map<string, Drawing>();

async function draw(client: TabClient, engine: DiagramEngine, source: string): Promise<Drawing> {
  const key = `${engine}\n${source}`;
  const known = drawn.get(key);
  if (known !== undefined) return known;
  const drawing = await client.draw(engine, source);
  // A failure is asked for again: the program may have been installed since.
  if ("svg" in drawing) drawn.set(key, drawing);
  return drawing;
}

/** The drawing's own width, since an image of an SVG that names none fills its place. */
function widthOf(svg: string): number | undefined {
  const box = /<svg[^>]*\sviewBox="([^"]+)"/.exec(svg)?.[1]?.trim().split(/[\s,]+/).map(Number);
  const width = box?.[2];
  return width !== undefined && Number.isFinite(width) ? Math.ceil(width) : undefined;
}

/**
 * A D2 or Mermaid diagram, with its source on request. The drawing is an
 * image, where nothing in it can run. The last good one stays, faded, while
 * the source does not draw.
 */
export function Diagram({ block }: { block: DiagramBlock }) {
  const { client } = useApp();
  const engine: DiagramEngine = block.language.toLowerCase().startsWith("mermaid") ? "mermaid" : "d2";
  const [svg, setSvg] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);

  useEffect(() => {
    let live = true;
    const show = (d: Drawing) => {
      if (!live) return;
      setFailure("failure" in d ? d.failure : null);
      if ("svg" in d) setSvg(d.svg);
    };
    draw(client, engine, block.source).then(show, (e: unknown) => show({ failure: errorMessage(e) }));
    return () => {
      live = false;
    };
  }, [client, engine, block.source]);

  const source = asked || (svg === null && failure !== null);
  return (
    <figure className={`hyper-diagram${svg !== null && failure !== null ? " hyper-diagram--stale" : ""}`} data-line={block.span.line}>
      {svg !== null && <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} width={widthOf(svg)} alt={`${engine === "d2" ? "D2" : "Mermaid"} diagram`} />}
      {svg === null && failure === null && <p className="muted small">Drawing…</p>}
      {source && (
        <pre>
          <code>{block.source}</code>
        </pre>
      )}
      <figcaption>
        {failure !== null && <span className="hyper-diagram__failure">{failure}</span>}
        {svg !== null && (
          <button type="button" className="button button--small button--quiet" aria-expanded={asked} onClick={() => setAsked(!asked)}>
            {asked ? "Hide source" : "Source"}
          </button>
        )}
      </figcaption>
    </figure>
  );
}
