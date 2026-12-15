import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./style.css";

// OVE opens its help links with `window.open(url).focus()`. The main process hands such links
// to the system browser and denies the window, so window.open returns null and the call threw.
const openWindow = window.open.bind(window);
window.open = (...args: Parameters<typeof window.open>) => {
  const opened = openWindow(...args);
  if (opened || !/^https?:/i.test(String(args[0] ?? ""))) return opened;
  return { closed: true, focus() {}, blur() {}, close() {} } as unknown as Window;
};

const rootNode = document.getElementById("root");
if (!rootNode) throw new Error("Application root node is missing.");

createRoot(rootNode).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
