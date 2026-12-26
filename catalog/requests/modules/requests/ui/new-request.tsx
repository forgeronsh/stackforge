import { Add01Icon } from "@forgeron/icons";
import { navigate } from "@stackforge/sdk/pages";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";

/** The key to a new request (C does the same), the main one where nothing else is. */
export function NewRequest({ main }: { main?: boolean }) {
  return (
    <Button size="sm" variant={main ? "primary" : "secondary"} onClick={() => navigate("/new")}>
      <Icon icon={Add01Icon} size={12} variant="mono" />
      New request
    </Button>
  );
}
