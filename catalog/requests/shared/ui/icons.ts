// The icon of a request type, by the name its entity keeps.
import {
  Airplane01Icon,
  Beach02Icon,
  Certificate01Icon,
  ContractsIcon,
  Door01Icon,
  EuroIcon,
  GraduationScrollIcon,
  HelpCircleIcon,
  Home01Icon,
  Key01Icon,
  LaptopIcon,
  ShoppingBag01Icon,
  UserAdd01Icon,
  type IconDefinition,
} from "@forgeron/icons";

const TYPE_ICONS: Readonly<Record<string, IconDefinition>> = {
  beach: Beach02Icon,
  home: Home01Icon,
  graduation: GraduationScrollIcon,
  certificate: Certificate01Icon,
  shopping: ShoppingBag01Icon,
  airplane: Airplane01Icon,
  euro: EuroIcon,
  key: Key01Icon,
  laptop: LaptopIcon,
  arrival: UserAdd01Icon,
  door: Door01Icon,
  contract: ContractsIcon,
};

export const typeIcon = (name: string): IconDefinition => TYPE_ICONS[name] ?? HelpCircleIcon;
