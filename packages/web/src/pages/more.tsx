import { Link } from "react-router";
import { useTheme } from "../components.tsx";
import { useTitle } from "../lib/title.ts";
import { ChevronIcon } from "../shell/icons.tsx";

/** The phone's fourth tab: what the tab bar has no room for. */
export function MorePage() {
  useTitle("More");
  const { dark, toggle } = useTheme();
  const row = "flex items-center justify-between px-4 py-3 text-base";
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold tracking-tight">More</h1>
      <div className="card divide-y divide-zinc-200 dark:divide-zinc-800">
        <Link to="/about" className={row}>
          About
          <ChevronIcon className="h-4 w-4 text-zinc-400" />
        </Link>
        <button className={`${row} w-full`} onClick={toggle}>
          Appearance
          <span className="muted text-sm">{dark ? "Dark" : "Light"}</span>
        </button>
      </div>
    </div>
  );
}
