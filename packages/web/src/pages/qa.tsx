import { Pill } from "../components.tsx";
import type { QaReport, ReviewReport, SmokeReport } from "../lib/api.ts";
import { duration } from "../lib/format.ts";

export function ReviewBadge({ review }: { review: ReviewReport }) {
  const cls: Record<string, string> = {
    passed: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300",
    failed: "bg-rose-100 text-rose-800 dark:bg-rose-500/15 dark:text-rose-300",
    error: "bg-rose-100 text-rose-800 dark:bg-rose-500/15 dark:text-rose-300",
    skipped: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
  };
  if (!cls[review.status]) return null;
  const label = { passed: "Review Pass", failed: "Review Fail", error: "Review Error", skipped: "Review Skipped" }[review.status as "passed"];
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${cls[review.status]}`} title={review.reason ?? review.model ?? ""}>
      {label}
    </span>
  );
}

function List({ items, tone }: { items: string[]; tone: "bad" | "warn" | "muted" }) {
  const color = tone === "bad" ? "text-rose-700 dark:text-rose-300" : tone === "warn" ? "text-amber-700 dark:text-amber-300" : "muted";
  return (
    <ul className={`list-disc space-y-0.5 pl-4 ${color}`}>
      {items.map((f, i) => (
        <li key={i} className="break-words">
          {f}
        </li>
      ))}
    </ul>
  );
}

function ReviewDetails({ review }: { review: ReviewReport }) {
  const v = review.verdict;
  return (
    <div className="space-y-1.5">
      <h3 className="font-semibold">Cross-model review</h3>
      <div className="muted">
        {review.status}
        {review.model && (
          <>
            {" "}
            · QA model <span className="font-medium">{review.model}</span>
            {review.builder_model && <> (builder {review.builder_model})</>}
          </>
        )}
        {review.tokens != null && <> · {review.tokens} tokens</>}
        {review.duration_ms != null && <> · {duration(String(review.duration_ms))}</>}
      </div>
      {review.model_choice?.fallback && <p className="muted italic">{review.model_choice.reason}</p>}
      {review.reason && review.status !== "failed" && <p className={review.status === "error" ? "text-rose-700 dark:text-rose-300" : "muted"}>{review.reason}</p>}
      {v && (
        <>
          {v.summary && <p>{v.summary}</p>}
          <div className="flex flex-wrap gap-1">
            {Object.entries(v.scores).map(([k, n]) => (
              <Pill key={k}>
                {k.replace(/_/g, " ")} {n}/10
              </Pill>
            ))}
            {v.change_request && <Pill>change request: {v.change_request.replace(/_/g, " ")}</Pill>}
          </div>
          {v.blockers.length > 0 && (
            <div>
              <div className="font-medium text-rose-700 dark:text-rose-300">Blockers</div>
              <List items={v.blockers} tone="bad" />
            </div>
          )}
          {v.majors.length > 0 && (
            <div>
              <div className="font-medium text-amber-700 dark:text-amber-300">Majors</div>
              <List items={v.majors} tone="warn" />
            </div>
          )}
          {v.minors.length > 0 && (
            <div>
              <div className="muted font-medium">Minors</div>
              <List items={v.minors} tone="muted" />
            </div>
          )}
          {v.checks.length > 0 && (
            <ul className="space-y-0.5">
              {v.checks.map((c, i) => (
                <li key={i} className="break-words">
                  <span className={c.status === "met" ? "text-emerald-700 dark:text-emerald-300" : c.status === "unmet" ? "text-rose-700 dark:text-rose-300" : "muted"}>
                    {c.status === "met" ? "✓" : c.status === "unmet" ? "✗" : c.status === "partial" ? "◐" : "?"}
                  </span>{" "}
                  {c.item}
                  {c.note && <span className="muted"> — {c.note}</span>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

export function QaDetails({ base, report }: { base: string; report: QaReport }) {
  // Builds before the two-layer gate stored the smoke report at the top level.
  const smoke: SmokeReport | null = report.smoke !== undefined ? report.smoke : report;
  const guard = smoke?.spec_guard;
  return (
    <div className="mt-2 space-y-3 text-xs">
      {report.gate === "smoke_only" && (
        <p className="text-amber-700 dark:text-amber-300">Live on the deterministic smoke only: the cross-model review was skipped.</p>
      )}
      {report.review && report.review.status !== "not_run" && <ReviewDetails review={report.review} />}
      <h3 className="font-semibold">Deterministic smoke</h3>
      {!smoke ? (
        <List items={report.failures} tone="bad" />
      ) : smoke.failures.length > 0 ? (
        <List items={smoke.failures} tone="bad" />
      ) : (
        <p className="text-emerald-700 dark:text-emerald-300">All deterministic checks passed.</p>
      )}
      {guard && (guard.added.length > 0 || guard.dropped_by_idea_edit.length > 0) && (
        <p className="muted">
          SPEC.md guard: {guard.added.length} item(s) added by the builder
          {guard.dropped_by_idea_edit.length > 0 && `, ${guard.dropped_by_idea_edit.length} removed by an idea spec edit since the parent build`}.
        </p>
      )}
      {(smoke?.viewports ?? []).map((v) => (
        <div key={v.name} className="space-y-1">
          <div className="muted">
            {v.name} {v.width}×{v.height} · HTTP {v.status ?? "—"} · {v.element_count} elements · pixel σ {v.pixel_stddev} · {v.console_errors.length} console errors
          </div>
          {v.screenshot && (
            <a href={`${base}${v.screenshot}`} target="_blank" rel="noreferrer">
              <img
                src={`${base}${v.screenshot}`}
                alt={`${v.name} screenshot`}
                loading="lazy"
                className="max-h-48 rounded border border-zinc-200 dark:border-zinc-800"
              />
            </a>
          )}
        </div>
      ))}
    </div>
  );
}
