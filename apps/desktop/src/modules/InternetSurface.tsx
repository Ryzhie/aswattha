import { ModuleSurface } from "./ModuleSurface";
import { MODULE_BY_ID } from "./registry";

export function InternetSurface() {
  return <ModuleSurface def={MODULE_BY_ID.internet} />;
}
