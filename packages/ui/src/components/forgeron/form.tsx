import type {
  ComponentProps,
  HTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  TextareaHTMLAttributes,
} from "react";
import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { AlertCircleIcon } from "@forgeron/icons";
import { useId } from "react";
import { cx } from "./cx";
import { Icon } from "./icon";

export interface FieldProps extends Omit<HTMLAttributes<HTMLDivElement>, "children" | "className"> {
  label: ReactNode;
  /** Help under the control. */
  hint?: ReactNode;
  /** What happened, then what to do. */
  error?: ReactNode;
  className?: string;
  /** The control; it gets `id`, `aria-describedby` and `aria-invalid` from the function form. */
  children: (control: {
    id: string;
    "aria-describedby": string | undefined;
    "aria-invalid": true | undefined;
  }) => ReactNode;
}

/** A label, a control, a hint and an error, tied together for assistive technology. */
export function Field({ label, hint, error, className, children, ...rest }: FieldProps) {
  const id = useId();
  const described = [hint ? `${id}-hint` : "", error ? `${id}-error` : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <div data-slot="field" {...rest} className={cx("fg-field", className)}>
      <label className="fg-field-label" htmlFor={id}>
        {label}
      </label>
      {children({
        id,
        "aria-describedby": described || undefined,
        "aria-invalid": error ? true : undefined,
      })}
      {hint ? (
        <p id={`${id}-hint`} className="fg-field-hint">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="fg-field-error">
          <Icon icon={AlertCircleIcon} size={12} />
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Text input, 30px, a sunken field with small radii. `mono` for what gets copy-pasted (domains, identifiers). */
export function Input({
  mono,
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { mono?: boolean }) {
  return (
    <input
      data-slot="input"
      {...rest}
      className={cx("fg-input", mono && "fg-input-mono", className)}
    />
  );
}

export function Textarea({
  mono,
  className,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { mono?: boolean }) {
  return (
    <textarea
      data-slot="textarea"
      {...rest}
      className={cx("fg-input fg-textarea", mono && "fg-input-mono", className)}
    />
  );
}

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  label: ReactNode;
  /** Partly checked (a dash): some of the items it stands for are checked. */
  indeterminate?: boolean;
}

/**
 * With `label`: a square box that fills with `inverse` when checked, the label beside it. Without:
 * shadcn's Checkbox (Base UI): `checked`, `defaultChecked`, `onCheckedChange`, no label, D-156.
 */
export function Checkbox(props: CheckboxProps | CheckboxRootProps) {
  return props.label !== undefined ? (
    <LabelledCheckbox {...(props as CheckboxProps)} />
  ) : (
    <CheckboxRoot {...(props as CheckboxRootProps)} />
  );
}

/** Trame's `.check`: the input is hidden, the span after it is the box, the label follows. */
function LabelledCheckbox({ label, indeterminate, className, ...rest }: CheckboxProps) {
  return (
    <label className={cx("fg-check", indeterminate && "mixed", className)}>
      <input
        data-slot="checkbox"
        {...rest}
        ref={(el) => {
          if (el) el.indeterminate = Boolean(indeterminate);
        }}
        type="checkbox"
        className="fg-check-input"
      />
      <span aria-hidden="true" />
      {label}
    </label>
  );
}

/** `label` stays undefined: with a label, `Checkbox` is the native one. */
export type CheckboxRootProps = Omit<ComponentProps<typeof BaseCheckbox.Root>, "className"> & {
  className?: string;
  label?: undefined;
};

function CheckboxRoot({ className, label: _label, ...rest }: CheckboxRootProps) {
  return (
    <BaseCheckbox.Root data-slot="checkbox" {...rest} className={cx("fg-checkbox", className)}>
      <BaseCheckbox.Indicator className="fg-checkbox-indicator" />
    </BaseCheckbox.Root>
  );
}
