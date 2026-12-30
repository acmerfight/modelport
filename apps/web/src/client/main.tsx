import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { setupText } from "../shared/locale/zh.ts";
import { warnBeforeLeaving } from "./components/navigation.ts";
import { createSession } from "./view-models/session.ts";
import { createSetup } from "./view-models/setup.ts";
import { App } from "./views/application.tsx";
import { SetupView } from "./views/setup.tsx";

const element = document.getElementById("root");
function screen() {
    if (location.pathname === "/setup" || location.pathname === "/setup/") {
        document.title = setupText.title + " · ModelPort";
        const model = createSetup(navigator.userAgent, navigator.maxTouchPoints);
        void model.load();
        return { view: <SetupView model={model} />, stop: model.stop };
    }
    const session = createSession();
    const stop = session.start(() => {
        window.removeEventListener("beforeunload", warnBeforeLeaving);
        location.reload();
    });
    return { view: <App session={session} admin={location.pathname === "/admin"} />, stop };
}
if (element) {
    const { view, stop } = screen();
    const root = createRoot(element);
    root.render(<StrictMode>{view}</StrictMode>);
    window.addEventListener("pagehide", (event) => {
        if (!event.persisted) {
            stop();
            root.unmount();
        }
    });
}
