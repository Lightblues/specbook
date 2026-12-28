import { useEffect } from "react";

export const APP_TITLE = "Specbook";

/** Most specific first and the app name last, so a narrow tab (Chrome's vertical tabs) cuts off the least useful part. */
export function pageTitle(parts: (string | null | undefined)[]): string {
  return [...parts.map((p) => p?.trim()).filter(Boolean), APP_TITLE].join(" · ");
}

/** Sets the tab title while this page is mounted. */
export function useTitle(...parts: (string | null | undefined)[]) {
  const title = pageTitle(parts);
  useEffect(() => {
    document.title = title;
    return () => void (document.title = APP_TITLE);
  }, [title]);
}
