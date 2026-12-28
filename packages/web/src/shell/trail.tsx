import { Fragment } from "react";
import { Link } from "react-router";
import type { Crumb } from "../lib/chrome.tsx";

/** Every level but the last links to its page; on a phone the row scrolls sideways rather than wrapping. */
export function Trail({ crumbs }: { crumbs: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" data-trail="" className="min-w-0">
      <ol className="no-scrollbar flex items-center gap-1.5 overflow-x-auto text-sm">
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1;
          const style = `whitespace-nowrap ${c.mono ? "mono text-[13px]" : ""}`;
          return (
            <Fragment key={i}>
              {i > 0 && (
                <li aria-hidden className="text-zinc-400 dark:text-zinc-600">
                  /
                </li>
              )}
              <li className={last ? "min-w-0" : "shrink-0"} title={c.title}>
                {last || !c.to ? (
                  <span aria-current={last ? "page" : undefined} className={`${style} block truncate ${last ? "text-zinc-900 dark:text-zinc-100" : "text-zinc-500"}`}>
                    {c.label}
                  </span>
                ) : (
                  <Link to={c.to} className={`${style} text-zinc-500 hover:text-zinc-900 hover:underline dark:text-zinc-400 dark:hover:text-zinc-100`}>
                    {c.label}
                  </Link>
                )}
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
