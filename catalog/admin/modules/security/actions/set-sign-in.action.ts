import { action, z } from "@stackforge/sdk";

import { SignIn } from "../../../shared/views.ts";

export const setSignIn = action(
  {
    name: "security.setSignIn",
    description: "Turns Sign in with Forgeron on or off for everyone.",
    access: "admin",
    input: z.object({ forgeron: z.boolean() }),
    output: SignIn,
  },
  (methods, { admin }) => admin.signIn.set(methods),
);
