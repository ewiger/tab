import { createContext, useContext, useState, type ReactNode } from "react";

const PanelContext = createContext<{ open: boolean; setOpen: (open: boolean) => void }>({
  open: true,
  setOpen: () => undefined,
});

/** Holds whether the context panel is open, across the screens of a project. */
export function PanelProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return <PanelContext.Provider value={{ open, setOpen }}>{children}</PanelContext.Provider>;
}

interface Props {
  /** What the panel is about, such as "Roster" or "Backlinks". */
  title: string;
  /** The panel's content; a screen without one has no panel. */
  panel?: ReactNode;
  children: ReactNode;
}

/**
 * The main area and the context panel beside it. Closing the panel gives the
 * main area its width; the shell around them does not move.
 */
export function Workspace({ title, panel, children }: Props) {
  const { open, setOpen } = useContext(PanelContext);
  const hasPanel = panel !== undefined;
  return (
    <div className={`workspace${hasPanel && open ? " workspace--with-panel" : ""}`}>
      <main className="main" id="main">
        {children}
      </main>
      {hasPanel &&
        (open ? (
          <aside className="context-panel" aria-label={title}>
            <div className="context-panel__head">
              <span className="context-panel__title">{title}</span>
              <button type="button" className="icon-button" aria-label="Close the panel" onClick={() => setOpen(false)}>
                ×
              </button>
            </div>
            <div className="context-panel__body">{panel}</div>
          </aside>
        ) : (
          <button type="button" className="context-panel__reopen" onClick={() => setOpen(true)} aria-label={`Show ${title}`}>
            {title}
          </button>
        ))}
    </div>
  );
}
