// W104 — the honest surface a switched-on module opens before its features
// exist: what the module is for, what exists so far (never a dead control) and
// the sub-features it will carry. Each module's own screen swaps parts of this
// out as its real work lands.

import type { ReactNode } from "react";
import { Button, PageHead, StateChip } from "../ui";
import { useW12Optional } from "../sync/SyncProvider";
import type { ModuleDef } from "./registry";
import "../styles/modules.css";

export function ModuleSurface({ def, action }: { def: ModuleDef; action?: ReactNode }) {
  const w12 = useW12Optional();
  return (
    <div className="mod-surface" data-testid={`module-surface-${def.id}`}>
      <div className="mod-wrap">
        <PageHead
          eyebrow={<span className="t-eyebrow">Module</span>}
          title={def.name}
          sub={def.purpose}
          actions={
            w12 ? (
              <Button variant="secondary" size="sm" icon="settings" onClick={() => w12.openSettings("modules")}>
                Modules
              </Button>
            ) : undefined
          }
        />
        <div className="mod-so-far">
          <div className="mod-so-far-head">
            <span className="t-eyebrow">So far</span>
            <StateChip hue={def.ready ? "green" : "dim"}>{def.ready ? "Works today" : "Not built yet"}</StateChip>
          </div>
          <p className="mod-so-far-line">{def.now}</p>
          {action && <div className="mod-so-far-action">{action}</div>}
        </div>
        <section className="mod-will">
          <div className="t-eyebrow">What this will do</div>
          <ul className="mod-will-list">
            {def.willDo.map((step) => (
              <li key={step.name}>
                <span className="mod-will-name">{step.name}</span>
                <span className="mod-will-about">{step.about}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
