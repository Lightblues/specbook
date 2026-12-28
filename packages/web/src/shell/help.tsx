import { useEffect } from "react";

/** Every global key (registered in shell.tsx). */
export const KEYS: [string, string][] = [
  ["⌘K", "Jump to an idea, build or agent"],
  ["?", "Show this help"],
  ["Esc", "Close the topmost layer"],
  ["↑ ↓ ↵", "Move and open in the palette"],
  ["⇥ / ⇧⇥", "Switch the palette's tab"],
];

export function HelpSheet({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/40 p-4 pt-[15vh]" onClick={onClose}>
      <div role="dialog" aria-label="Keyboard shortcuts" className="card w-full max-w-sm p-4 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <h2 className="mb-3 font-semibold">Keyboard shortcuts</h2>
        <dl className="space-y-2 text-sm">
          {KEYS.map(([k, v]) => (
            <div key={k} className="flex items-center gap-3">
              <dt className="w-16 shrink-0">
                <kbd className="mono rounded border border-zinc-300 px-1.5 py-0.5 text-xs dark:border-zinc-700">{k}</kbd>
              </dt>
              <dd className="text-zinc-600 dark:text-zinc-300">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
