import React from "react";
import ReactDOM from "react-dom/client";
import HudApp from "./HudApp";
import "./styles/tokens.css";

ReactDOM.createRoot(document.getElementById("hud-root")!).render(
  <React.StrictMode>
    <HudApp />
  </React.StrictMode>
);
