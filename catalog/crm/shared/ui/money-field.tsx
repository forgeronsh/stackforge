// An amount in the one currency of the CRM: the kit's money field without its choice of currency.
import { InputGroup, InputGroupAddon, InputGroupInput } from "@stackforge/ui/input-group";
import { useState, type KeyboardEvent } from "react";

import { amountText, parseAmount } from "../domain/amount.ts";
import { symbolOf } from "./format.ts";
import { useCrm } from "./store.tsx";

export function MoneyField(props: {
  label: string;
  value: number | null;
  /** As it is typed; null while there is no amount. */
  onChange: (amount: number | null) => void;
  onBlur?: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  autoFocus?: boolean;
  placeholder?: string;
  className?: string;
}) {
  const { currency } = useCrm().setup.settings;
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <InputGroup {...(props.className ? { className: props.className } : {})}>
      <InputGroupAddon>{symbolOf(currency)}</InputGroupAddon>
      <InputGroupInput
        autoFocus={props.autoFocus}
        inputMode="decimal"
        aria-label={props.label}
        placeholder={props.placeholder}
        value={draft ?? amountText(props.value)}
        onFocus={(event) => event.target.select()}
        onChange={(event) => {
          setDraft(event.target.value);
          props.onChange(parseAmount(event.target.value));
        }}
        onBlur={() => {
          setDraft(null);
          props.onBlur?.();
        }}
        onKeyDown={props.onKeyDown}
      />
    </InputGroup>
  );
}
