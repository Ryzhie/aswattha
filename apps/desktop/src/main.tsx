import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./ui/ui.css";
import "./styles/shell.css";
import "./styles/split.css";
import App from "./App";
import "./styles/glass.css";
import "./styles/align.css";
import "./styles/thoughts.css";
import "./styles/coherence.css";
import "./styles/undertones.css";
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

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppProvider>
      <App />
    </AppProvider>
  </StrictMode>,
);
