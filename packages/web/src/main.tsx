import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, NavLink, Outlet, RouterProvider } from "react-router";
import { useTheme } from "./components.tsx";
import "./index.css";
import { AgentsPage } from "./pages/agents.tsx";
import { IdeaPage } from "./pages/idea.tsx";
import { IdeasPage } from "./pages/ideas.tsx";
import { RunsPage } from "./pages/runs.tsx";

function Shell() {
  const { dark, toggle } = useTheme();
  const link = ({ isActive }: { isActive: boolean }) =>
    `rounded-md px-2.5 py-1.5 text-sm font-medium ${
      isActive ? "bg-zinc-200/70 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100" : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
    }`;
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-40 border-b border-zinc-200 bg-zinc-50/90 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/90">
        <div className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-2.5">
          <NavLink to="/" className="mr-3 flex items-center gap-2 font-semibold tracking-tight">
            <span className="grid h-6 w-6 place-items-center rounded-md bg-indigo-600 text-xs text-white">S</span>
            <span className="hidden sm:inline">Specbook</span>
          </NavLink>
          <nav className="flex items-center gap-1 overflow-x-auto">
            <NavLink to="/" end className={link}>
              Ideas
            </NavLink>
            <NavLink to="/agents" className={link}>
              Agents
            </NavLink>
            <NavLink to="/runs" className={link}>
              Runs
            </NavLink>
          </nav>
          <button className="btn ml-auto" onClick={toggle} aria-label="Toggle theme" title="Toggle light / dark">
            {dark ? "Light" : "Dark"}
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
}

function NotFound() {
  return <p className="muted">Page not found.</p>;
}

const router = createBrowserRouter([
  {
    element: <Shell />,
    children: [
      { path: "/", element: <IdeasPage /> },
      { path: "/ideas/:slug", element: <IdeaPage /> },
      { path: "/agents", element: <AgentsPage /> },
      { path: "/runs", element: <RunsPage /> },
      { path: "*", element: <NotFound /> },
    ],
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
