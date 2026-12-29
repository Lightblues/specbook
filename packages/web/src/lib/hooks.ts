import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api.ts";

/** Minimal fetch hook: data, error, loading and a reload callback. */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const pathRef = useRef<string | null>(path);
  useEffect(() => {
    if (!path) return;
    let alive = true;
    setLoading(true);
    // A new path never shows the previous path's data (an entry page reused for another slug).
    setData((d) => (pathRef.current === path ? d : null));
    pathRef.current = path;
    api<T>(path)
      .then((d) => alive && (setData(d), setError(null)))
      .catch((e: Error) => alive && setError(e.message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [path, tick]);
  return { data, error, loading, reload, setData };
}
