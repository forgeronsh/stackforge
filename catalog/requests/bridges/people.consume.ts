// What Requests asks People. The schemas are Requests' own copy of the contract People publishes
// as `manager-of` (major 1).
import { consume, z } from "@stackforge/sdk";

export const managerOf = consume({
  name: "manager-of",
  app: "forgeron.people",
  operation: "manager-of",
  major: 1,
  description: "The managers above a person, nearest first, to know who approves their requests.",
  input: z.object({ person: z.string() }),
  output: z.object({ managers: z.array(z.string()) }),
});
