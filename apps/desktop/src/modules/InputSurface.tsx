// W108/W112 — the Input module's surface: its sources side by side. The page title
// is the source switch — YouTube (reference channels → videos → transcripts),
// Essays (Substack, Medium and RSS → the feed → a reader), Books, or Reddit
// (subreddits → the week's top posts → a reader → a saved shelf). The switch
// remembers which one was last open, so coming back from an essay lands on
// Essays again.

import { useCallback, useState } from "react";
import { YouTube } from "../screens/YouTube";
import { Essays } from "../screens/Essays";
import { Books } from "../screens/Books";
import { Reddit } from "../screens/Reddit";
import { InputCtx, readInputSource, writeInputSource, type InputSource } from "./inputSource";

export function InputSurface() {
  const [source, setSourceState] = useState<InputSource>(readInputSource);
  const setSource = useCallback((next: InputSource) => {
    setSourceState(next);
    writeInputSource(next);
  }, []);
  return (
    <InputCtx.Provider value={{ source, setSource }}>
      {source === "essays" ? (
        <Essays />
      ) : source === "books" ? (
        <Books />
      ) : source === "reddit" ? (
        <Reddit />
      ) : (
        <YouTube />
      )}
    </InputCtx.Provider>
  );
}
