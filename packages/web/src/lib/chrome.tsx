import { createContext, useContext, useEffect, type ReactNode } from "react";

/** One level of the path from a section down to this page; the last one is the page itself. */
export interface Crumb {
  label: string;
  to?: string;
  mono?: boolean;
  /** Shown on hover (a full id, an absolute time). */
  title?: string;
}

/** A page's own entry in the ⋯ menu. */
export interface PageAction {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
}

export interface Chrome {
  setTrail: (trail: Crumb[] | null) => void;
  setActions: (actions: PageAction[] | null) => void;
}

export const ChromeContext = createContext<Chrome>({ setTrail: () => {}, setActions: () => {} });

/** Shows `crumbs` in the header's hierarchy row while this page is mounted (suppressed when empty). */
export function useTrail(crumbs: Crumb[]) {
  const { setTrail } = useContext(ChromeContext);
  const key = JSON.stringify(crumbs);
  useEffect(() => {
    setTrail(JSON.parse(key) as Crumb[]);
    return () => setTrail(null);
  }, [key, setTrail]);
}

/** Adds the page's own actions at the top of the ⋯ menu while this page is mounted. */
export function usePageActions(actions: PageAction[], deps: unknown[]) {
  const { setActions } = useContext(ChromeContext);
  useEffect(() => {
    setActions(actions);
    return () => setActions(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

export function ChromeProvider({ value, children }: { value: Chrome; children: ReactNode }) {
  return <ChromeContext.Provider value={value}>{children}</ChromeContext.Provider>;
}
