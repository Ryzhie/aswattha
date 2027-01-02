// W108/W112 — the Input module's surface: its sources side by side. The page title
// is the source switch — YouTube (reference channels → videos → transcripts)
// or Essays (Substack, Medium and RSS → the feed → a reader). The switch
// remembers which one was last open, so coming back from an essay lands on
// Essays again.

import { useCallback, useState } from "react";
import { YouTube } from "../screens/YouTube";
import { Essays } from "../screens/Essays";
import { Books } from "../screens/Books";
import { InputCtx, readInputSource, writeInputSource, type InputSource } from "./inputSource";

export function InputSurface() {
  const [source, setSourceState] = useState<InputSource>(readInputSource);
  const setSource = useCallback((next: InputSource) => {
    setSourceState(next);
    writeInputSource(next);
  }, []);
  return (
    <InputCtx.Provider value={{ source, setSource }}>
      {source === "essays" ? <Essays /> : source === "books" ? <Books /> : <YouTube />}
    </InputCtx.Provider>
  );
}
