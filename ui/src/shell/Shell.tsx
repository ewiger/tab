import { useEffect, type ReactNode } from "react";
import { useApp } from "../lib/app";
import { HIVE_ENABLED } from "../lib/features";
import { Chat } from "../guide/Chat";
import { VoiceDock } from "../guide/Composer";
import { GuideProvider, useGuide } from "../guide/Guide";
import { LiveProvider } from "../lib/live";
import { navigate, projectOf, type Route } from "../lib/router";
import { PanelProvider } from "./ContextPanel";
import { Dialogs } from "./Dialogs";
import { ProjectMenu } from "./ProjectMenu";
import { StatusBanner } from "./StatusBanner";
import { TopBar } from "./TopBar";

function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

/** The keyboard shortcuts listed in the Keyboard shortcuts dialog. */
function useShortcuts(project: string | null) {
  const { setDialog } = useApp();
  useEffect(() => {
    let pendingG = false;
    const onKey = (e: KeyboardEvent) => {
      if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        document.getElementById("tab-search")?.focus();
        return;
      }
      if (e.key === "?") {
        setDialog("shortcuts");
        return;
      }
      if (pendingG) {
        pendingG = false;
        if (e.key === "h") navigate({ screen: "hub" });
        if (project === null) return;
        if (e.key === "i") navigate({ screen: "inbox", project });
        if (e.key === "s") navigate({ screen: "sessions", project });
        if (e.key === "k") navigate({ screen: "knowledge", project, path: null });
        if (e.key === "t") navigate({ screen: "status", project, view: "report", show: "all" });
        if (e.key === "a") navigate({ screen: "status", project, view: "log", show: "all" });
        if (e.key === "g") navigate({ screen: "genome", project });
        if (e.key === "v" && HIVE_ENABLED) navigate({ screen: "hive", project, tab: null });
        if (e.key === "b") navigate({ screen: "boards", project, board: null, issue: null });
        return;
      }
      if (e.key === "g") pendingG = true;
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [project, setDialog]);
}

/** A project's menu and screen, with the chat beside them unless the screen holds it itself. */
function Frame({ beside, children }: { beside: boolean; children: ReactNode }) {
  const { guide, state } = useGuide();
  const chat = beside && state.chat;
  return (
    <div className={`project-frame${chat ? " project-frame--chat" : ""}`}>
      <PanelProvider chat={chat}>{children}</PanelProvider>
      {chat && <Chat onClose={() => guide.openChat(false)} />}
      <VoiceDock chat={chat || !beside} />
    </div>
  );
}

/**
 * The frame every screen sits in. On the hub view, the top bar alone; in a
 * project, the top bar, the project menu, and the screen's workspace.
 */
export function Shell({ route, children }: { route: Route; children: ReactNode }) {
  const project = projectOf(route);
  useShortcuts(project);

  return (
    <LiveProvider project={project}>
      <div className={`shell${project === null ? " shell--hub" : " shell--project"}`}>
        <TopBar project={project} route={route} />
        <div className="shell__status">
          <StatusBanner />
        </div>
        {project === null ? (
          <div className="hub-frame">{children}</div>
        ) : (
          <GuideProvider key={project} project={project}>
            <Frame beside={route.screen !== "layouts"}>
              <ProjectMenu project={project} route={route} />
              {children}
            </Frame>
          </GuideProvider>
        )}
        <Dialogs />
      </div>
    </LiveProvider>
  );
}
