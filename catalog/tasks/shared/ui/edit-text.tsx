// Text edited where it is read: it grows with what it holds and is saved on the way out.
import { useEffect, useRef, useState } from "react";

export function EditText(props: {
  label: string;
  value: string;
  placeholder?: string;
  className: string;
  maxLength?: number;
  /** Enter saves instead of breaking the line, and an empty text is not kept. */
  single?: boolean;
  onSave: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const cancelled = useRef(false);
  const text = draft ?? props.value;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  return (
    <textarea
      ref={ref}
      rows={1}
      spellCheck={false}
      aria-label={props.label}
      placeholder={props.placeholder}
      maxLength={props.maxLength}
      className={`tk-edit ${props.className}`}
      value={text}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          // Leaves the text as it was, and the panel open.
          event.stopPropagation();
          cancelled.current = true;
          event.currentTarget.blur();
        }
        if (event.key === "Enter" && (props.single || event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
      onBlur={() => {
        const kept = cancelled.current ? null : draft;
        cancelled.current = false;
        setDraft(null);
        if (kept === null || kept === props.value || (props.single && !kept.trim())) return;
        props.onSave(kept);
      }}
    />
  );
}
