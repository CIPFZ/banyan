import { createRoot } from "react-dom/client";
import "@/index.css";
import "@/state/theme";
import "@/state/shortcuts";
import App from "@/app/App";
import { terminals } from "@/terminal/term";
import { waitingIn } from "@/app/Attention";
import { getRoute } from "@/state/route";
import { getWorkbench } from "@/state/store";

createRoot(document.getElementById("root")!).render(<App />);

// Read-only access for an automated browser driver and for troubleshooting. It can send nothing.
(window as unknown as { __banyan: unknown }).__banyan = {
  ...terminals.inspect(),
  route: () => ({ ...getRoute() }),
  state: () => getWorkbench().state,
  connected: () => getWorkbench().connected,
  loggedOut: () => getWorkbench().loggedOut,
  /** What waits for the person in sessions other than the one on screen, as the bell lists it. */
  waiting: () => waitingIn(getWorkbench().state?.nodes ?? [], getRoute().nodeId),
};
