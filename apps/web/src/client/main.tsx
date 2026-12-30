import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { warnBeforeLeaving } from "./components/navigation.ts";
import { createSession } from "./view-models/session.ts";
import { App } from "./views/application.tsx";

const element = document.getElementById("root");
if (element) {
    const session = createSession();
    const stop = session.start(() => {
        window.removeEventListener("beforeunload", warnBeforeLeaving);
        location.reload();
    });
    const root = createRoot(element);
    root.render(
        <StrictMode>
            <App session={session} admin={location.pathname === "/admin"} />
        </StrictMode>,
    );
    window.addEventListener("pagehide", (event) => {
        if (!event.persisted) {
            stop();
            root.unmount();
        }
    });
}
