// Fills a saved reply. Pages do it before the person reads the text, rules before it is sent.
const first = (name: string): string => name.trim().split(/\s+/)[0] ?? "";

export interface FillWith {
  customer: string;
  agent: string;
  ticket: number;
}

/** A name that is not known stays as it is, between its braces: the person sees what is missing. */
export function fillReply(text: string, { customer, agent, ticket }: FillWith): string {
  const known: Record<string, string> = {
    first_name: first(customer),
    agent_first_name: first(agent),
    ticket: String(ticket),
  };
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name: string) => known[name] ?? whole);
}
