import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/base.css";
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
import { AppProvider } from "./state/store";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppProvider>
      <App />
    </AppProvider>
  </StrictMode>,
);
