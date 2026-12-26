import { query, z } from "@stackforge/sdk";

import { SignIn } from "../../../shared/views.ts";

export const getSignIn = query(
  {
    name: "security.signIn",
    description: "Which ways to sign in are on, besides a passkey and a mailed code.",
    access: "admin",
    input: z.object({}),
    output: SignIn,
  },
  (_, { admin }) => admin.signIn.get(),
);
