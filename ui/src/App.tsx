import { useEffect, useState } from "react";

/** What `GET /api/health` answers. */
interface Health {
  name: string;
  version: string;
}

type Server =
  | { state: "checking" }
  | { state: "up"; health: Health }
  | { state: "down"; reason: string };

export function App() {
  const [server, setServer] = useState<Server>({ state: "checking" });

  useEffect(() => {
    fetch("/api/health")
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        setServer({ state: "up", health: (await response.json()) as Health });
      })
      .catch((error: unknown) => {
        setServer({ state: "down", reason: String(error) });
      });
  }, []);

  return (
    <main>
      <h1>TabHub</h1>
      <p>A collaboration workspace for humans and agents, over a HyperMarkDown vault.</p>
      <p>
        {server.state === "checking" && "Checking the local server…"}
        {server.state === "up" && `Connected to ${server.health.name} ${server.health.version}.`}
        {server.state === "down" && `The local server is not reachable (${server.reason}). Start it with \`cargo run -p tab\`.`}
      </p>
    </main>
  );
}
