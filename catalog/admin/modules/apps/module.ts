import { module } from "@stackforge/sdk";

export default module({
  name: "apps",
  description: "The apps of the Organization: who gets which role, and their versions.",
  uses: ["people"],
});
