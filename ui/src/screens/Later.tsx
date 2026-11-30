import type { LaterSection } from "../lib/router";
import { LATER } from "../shell/ProjectMenu";
import { Workspace } from "../shell/ContextPanel";

/** A section of the menu that a later phase builds. Shown in the prototype only. */
export function Later({ section }: { section: LaterSection }) {
  const s = LATER.find((x) => x.id === section);
  return (
    <Workspace title={s?.label ?? section}>
      <div className="screen later">
        <h1>{s?.label ?? section}</h1>
        <p>{s?.shows}</p>
        <p className="muted">Arrives in {s?.phase ?? "a later phase"}. The prototype shows it so the whole menu can be judged; a release hides it.</p>
      </div>
    </Workspace>
  );
}
