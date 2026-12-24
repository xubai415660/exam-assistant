import React from "react";
import ReactDOM from "react-dom/client";
import CropApp from "./CropApp";
import "./styles/tokens.css";

ReactDOM.createRoot(document.getElementById("crop-root")!).render(
  <React.StrictMode>
    <CropApp />
  </React.StrictMode>
);
