import { StrictMode } from "react";
import sansUrl from "./assets/fonts/archivo-roman.woff2?url";
import serifUrl from "./assets/fonts/sourceserif4-roman.woff2?url";
import basteleurUrl from "./assets/fonts/basteleur-bold.woff2?url";
import monoUrl from "./assets/fonts/jbmono-500.woff2?url";
import { createRoot } from "react-dom/client";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./ui/ui.css";
import "./styles/shell.css";
import "./styles/split.css";
import "./styles/surfaces.css";
import "./styles/editor.css";
import "./styles/zettel.css";
import "./styles/library.css";
import "./note/localgraph.css";
import App from "./App";
import "./styles/glass.css";
import "./styles/relations.css";
import "./styles/align.css";
import "./styles/voice.css";
import "./styles/thoughts.css";
import "./styles/coherence.css";
import "./styles/undertones.css";
import "./styles/folder-index.css";
import "./styles/botanical.css";
import "./styles/update.css";
import "./styles/window-glass.css";
import "./styles/loading.css";
import { AppProvider } from "./state/store";

const syncHidden = () => {
  document.documentElement.dataset.hidden = document.hidden ? "1" : "0";
};
document.addEventListener("visibilitychange", syncHidden);
syncHidden();

for (const href of [sansUrl, serifUrl, basteleurUrl, monoUrl]) {
  const link = document.createElement("link");
  link.rel = "preload";
  link.as = "font";
  link.type = "font/woff2";
  link.crossOrigin = "anonymous";
  link.href = href;
  document.head.appendChild(link);
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppProvider>
      <App />
    </AppProvider>
  </StrictMode>,
);
