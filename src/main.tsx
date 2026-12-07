import { createRoot } from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./ui/ErrorBoundary";

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary scope="app">
    <App />
  </ErrorBoundary>,
);
