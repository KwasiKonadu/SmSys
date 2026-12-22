/** A label and its value. The label sits beside the value when there is room, and above it when not. */
export function DetailRow({ label, children }: { label: string; children?: React.ReactNode }) {
  return (
    <div className="@container min-w-0 border-b border-navy-50 py-2 last:border-0">
      <div className="flex flex-col gap-0.5 @sm:flex-row @sm:items-baseline @sm:gap-3">
        <dt className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground @sm:w-40">{label}</dt>
        <dd className="min-w-0 flex-1 text-sm wrap-break-word">{children || "—"}</dd>
      </div>
    </div>
  );
}
