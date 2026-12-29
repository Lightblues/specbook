import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, RouterProvider } from "react-router";
import "./index.css";
import "./lib/viewport.ts";
import { registerServiceWorker } from "./lib/version.ts";
import { useTitle } from "./lib/title.ts";
import { AboutPage } from "./pages/about.tsx";
import { AgentsPage } from "./pages/agents.tsx";
import { BuildPage } from "./pages/build.tsx";
import { EntriesPage } from "./pages/entries.tsx";
import { EntryPage, IdeaRedirect } from "./pages/entry.tsx";
import { MorePage } from "./pages/more.tsx";
import { RunPage } from "./pages/run.tsx";
import { RunsPage } from "./pages/runs.tsx";
import { Shell } from "./shell/shell.tsx";

function NotFound() {
  useTitle("Not found");
  return <p className="muted">Page not found.</p>;
}

const router = createBrowserRouter([
  {
    element: <Shell />,
    children: [
      { path: "/", element: <EntriesPage /> },
      { path: "/ideas", element: <Navigate to="/" replace /> },
      { path: "/e", element: <Navigate to="/" replace /> },
      { path: "/e/:slug", element: <EntryPage /> },
      { path: "/ideas/:slug", element: <IdeaRedirect /> },
      { path: "/ideas/:slug/builds/:id", element: <BuildPage /> },
      { path: "/builds/:id", element: <BuildPage /> }, // short form; the trail names the idea
      { path: "/agents", element: <AgentsPage /> },
      { path: "/agents/:slug", element: <AgentsPage /> },
      { path: "/runs", element: <RunsPage /> },
      { path: "/runs/:id", element: <RunPage /> },
      { path: "/about", element: <AboutPage /> },
      { path: "/more", element: <MorePage /> },
      { path: "*", element: <NotFound /> },
    ],
  },
]);

registerServiceWorker();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
