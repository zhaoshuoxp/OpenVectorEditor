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

// On macOS the Edit menu carries Undo and Select All so that they work in text boxes. Outside
// a text box they would act on the page instead: Select All highlights the whole window, and
// Undo reverts typing in a box that no longer has the focus. Cancelling the key there leaves
// it to the editor's own shortcuts, which do not depend on the default action.
window.addEventListener("keydown", (event) => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
  const key = event.key.toLowerCase();
  if (key !== "a" && key !== "z" && key !== "y") return;
  if (!isTextEntry(event.target)) event.preventDefault();
}, true);

function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return !target.readOnly;
  if (!(target instanceof HTMLInputElement) || target.readOnly) return false;
  return !["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"].includes(target.type);
}

const rootNode = document.getElementById("root");
if (!rootNode) throw new Error("Application root node is missing.");

createRoot(rootNode).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
