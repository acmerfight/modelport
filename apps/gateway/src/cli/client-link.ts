import { startLink } from "../http/client-link.ts";

if (import.meta.main) {
    const link = await startLink({ base: process.env["LOCAL_GATEWAY_BASE"], port: 18742 });
    console.log("ModelPort recovery link", link.url);
    process.once("SIGTERM", () => link.close());
    process.once("SIGINT", () => link.close());
}
