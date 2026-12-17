// What the app is and what it asks for, read without running it. `stackforge create` writes
// the id; the version is the one of package.json.
import { app } from "@stackforge/sdk";

export default app({
  id: "local.hello",
  name: "Hello",
  summary: "Say hello and remember who was greeted.",
  modules: ["greetings"],
  interfaces: ["web", "api", "mcp", "cli"],
  permissions: {
    "mcp.expose": { level: "sensitive", why: "Let Claude greet people and read who was greeted." },
  },
});
