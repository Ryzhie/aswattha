import { useApp } from "../state/store";
import { Button } from "../ui";
import { ModuleSurface } from "./ModuleSurface";
import { MODULE_BY_ID } from "./registry";

export function InputSurface() {
  const app = useApp();
  return (
    <ModuleSurface
      def={MODULE_BY_ID.input}
      action={
        <Button variant="secondary" size="sm" icon="library" onClick={() => app.openSurface("library")}>
          Open the Library
        </Button>
      }
    />
  );
}
