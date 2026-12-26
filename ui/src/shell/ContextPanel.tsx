import { createContext, useContext, useState, type ReactNode } from "react";

interface Panels {
  isOpen: (title: string, wanted: boolean) => boolean;
  setOpen: (title: string, open: boolean) => void;
}

const PanelContext = createContext<Panels>({ isOpen: () => true, setOpen: () => undefined });

/**
 * Holds whether the context panel is open, across the screens of a project.
 * Beside the chat there is no room for a second sidebar, so there it stays
 * folded unless the person picked what it shows, or opened it.
 */
export function PanelProvider({ chat, children }: { chat: boolean; children: ReactNode }) {
  const [alone, setAlone] = useState(true);
  const [beside, setBeside] = useState<{ title: string; open: boolean } | null>(null);
  const panels: Panels = chat
    ? { isOpen: (title, wanted) => (beside?.title === title ? beside.open : wanted), setOpen: (title, open) => setBeside({ title, open }) }
    : { isOpen: () => alone, setOpen: (_, open) => setAlone(open) };
  return <PanelContext.Provider value={panels}>{children}</PanelContext.Provider>;
}

interface Props {
  /** What the panel is about, such as "Roster" or "Backlinks". */
  title: string;
  /** The panel's content; a screen without one has no panel. */
  panel?: ReactNode;
  /** The panel shows something the person has just picked. */
  picked?: boolean;
  children: ReactNode;
}

/**
 * The main area and the context panel beside it. Closing the panel gives the
 * main area its width; the shell around them does not move.
 */
export function Workspace({ title, panel, picked = false, children }: Props) {
  const { isOpen, setOpen } = useContext(PanelContext);
  const open = isOpen(title, picked);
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
              <button type="button" className="icon-button" aria-label="Close the panel" onClick={() => setOpen(title, false)}>
                ×
              </button>
            </div>
            <div className="context-panel__body">{panel}</div>
          </aside>
        ) : (
          <button type="button" className="context-panel__reopen" onClick={() => setOpen(title, true)} aria-label={`Show ${title}`}>
            {title}
          </button>
        ))}
    </div>
  );
}
