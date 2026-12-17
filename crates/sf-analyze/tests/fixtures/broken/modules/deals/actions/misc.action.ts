import * as sf from "@stackforge/sdk";

export default sf.action(
  { name: "deals.misc", description: "Misc.", access: "read", input: sf.z.object({}) },
  async () => {},
);

export const moved = sf.action(
  { name: "invoices.move", description: "Wrong module.", access: "write", input: sf.z.object({}) },
  async () => {},
);

export const again = sf.action(
  { name: "invoices.move", description: "Twice.", access: "write", input: sf.z.object({}) },
  async () => {},
);

export const crud = defineCrud("deals");

export function later() {
  return sf.action(
    { name: "deals.later", description: "Nested.", access: "read", input: sf.z.object({}) },
    async () => {},
  );
}

export const wrapped = withLogging(
  sf.query(
    { name: "deals.wrapped", description: "Wrapped.", access: "read", input: sf.z.object({}) },
    async () => {},
  ),
);

export const noOptions = sf.action(OPTIONS, async () => {});

export const incomplete = sf.action(
  { name: "deals.incomplete", description: "No access." },
  async () => {},
);
