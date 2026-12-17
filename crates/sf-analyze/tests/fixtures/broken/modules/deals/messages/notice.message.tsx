import { message, z } from "@stackforge/sdk";

export const notice = message(
  { name: "notice", payload: z.object({}) },
  {
    sms: () => ({ text: "hi" }),
  },
);
