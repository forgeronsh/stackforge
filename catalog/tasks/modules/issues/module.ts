import { module } from "@stackforge/sdk";

export default module({
  name: "issues",
  description: "Issues and their keys, sub-issues, relations, comments and history.",
  uses: ["teams", "planning", "views"],
});
