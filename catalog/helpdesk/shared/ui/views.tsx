// The views of a page, in its title bar: pills where they fit, a menu where they do not.
import { ArrowDown01Icon } from "@forgeron/icons";
import { Button } from "@stackforge/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@stackforge/ui/dropdown-menu";
import { Icon } from "@stackforge/ui/icon";
import { Pills } from "@stackforge/ui/trame-marks";

interface ViewsProps<T extends string> {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string; count?: number | undefined }>;
  onChange: (value: T) => void;
  /** `menu`: always the menu (a narrow column). By default only on a phone. */
  as?: "pills" | "menu" | undefined;
}

export function Views<T extends string>(props: ViewsProps<T>) {
  const { label, value, options, onChange, as = "pills" } = props;
  const here = options.find((o) => o.value === value);
  return (
    <>
      {as === "pills" ? (
        <Pills
          label={label}
          value={value}
          onChange={onChange}
          options={options.map(({ count, ...o }) => (count ? { ...o, count } : o))}
        />
      ) : null}
      <span className={as === "pills" ? "ap-only-phone" : "hd-views"}>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button size="sm" variant="ghost" aria-label={`${label}: ${here?.label ?? ""}`}>
                {here?.label}
                {here?.count === undefined ? null : <span className="fg-faint">{here.count}</span>}
                <Icon icon={ArrowDown01Icon} size={12} variant="mono" className="fg-faint" />
              </Button>
            }
          />
          <DropdownMenuContent>
            {options.map((o) => (
              <DropdownMenuItem key={o.value} onClick={() => onChange(o.value)}>
                {o.label}
                {o.count === undefined ? null : (
                  <DropdownMenuShortcut>{o.count}</DropdownMenuShortcut>
                )}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
    </>
  );
}
