import { ModuleSurface } from "./ModuleSurface";
import { MODULE_BY_ID } from "./registry";

export function LifeSurface() {
  return <ModuleSurface def={MODULE_BY_ID.life} />;
}
