import { useApp } from "../lib/app";
import { hrefFor } from "../lib/router";
import { usePopover } from "./usePopover";

/** The person's avatar at the right of the top bar, and its menu. */
export function UserMenu() {
  const { person, server, client, setDialog } = useApp();
  const { open, setOpen, ref } = usePopover<HTMLDivElement>();
  const name = person?.name ?? "…";
  const version = server.state === "up" ? server.health.version : "—";

  return (
    <div className="user-menu" ref={ref}>
      <button
        type="button"
        className="avatar"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`User menu for ${name}`}
        onClick={() => setOpen(!open)}
      >
        {name.charAt(0)}
      </button>
      {open && (
        <div className="popover popover--right" role="menu" aria-label="User menu">
          <div className="popover__section user-menu__who">
            <strong>{name}</strong>
            <span className="muted">
              writes feedback as <code>{person?.feedback_as ?? "—"}</code>
            </span>
          </div>
          <div className="popover__section">
            <a role="menuitem" className="popover__item" href={hrefFor({ screen: "hub" })} onClick={() => setOpen(false)}>
              Projects
            </a>
            <button
              type="button"
              role="menuitem"
              className="popover__item"
              onClick={() => {
                setOpen(false);
                setDialog("settings");
              }}
            >
              Settings
            </button>
            <button
              type="button"
              role="menuitem"
              className="popover__item"
              onClick={() => {
                setOpen(false);
                setDialog("shortcuts");
              }}
            >
              Keyboard shortcuts <kbd>?</kbd>
            </button>
          </div>
          <div className="popover__section user-menu__about" aria-label="About Tab">
            <span>About Tab</span>
            <span className="muted">· {version} ·</span>
            <span className={`server server--${server.state}`}>
              <span className="server__dot" aria-hidden="true" />
              {server.state === "up" ? "up" : server.state === "down" ? "down" : "checking"}
            </span>
            {client.source === "fixtures" && <span className="tag">fixture data</span>}
          </div>
        </div>
      )}
    </div>
  );
}
