// Loading timing — the app shows nothing for work that finishes inside a
// blink (150 ms), and a deliberate, named state for anything slower.

import { useEffect, useState } from "react";

/** True once `active` has stayed true for at least `ms`. Drives every
 *  placeholder in the app so quick work never flickers a spinner or a
 *  skeleton, and slow work always gets a state instead of a blank frame. */
export function useAfter(active: boolean, ms = 150): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!active) {
      setOn(false);
      return;
    }
    const id = window.setTimeout(() => setOn(true), ms);
    return () => window.clearTimeout(id);
  }, [active, ms]);
  return on;
}

/** A tiny module-level event for "the user asked again while this is in
 *  flight" — the quiet line that acknowledges the second ask. */
let stillSeq = 0;
export function acknowledgeStill(topic: string): number {
  stillSeq += 1;
  window.dispatchEvent(new CustomEvent("aswattha:still-working", { detail: { topic, seq: stillSeq } }));
  return stillSeq;
}
