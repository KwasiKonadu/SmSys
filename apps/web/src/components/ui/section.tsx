export function Section({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-lg border border-foreground/15">
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-foreground/10 px-4 py-3">
        <div>
          <h2 className="font-medium">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-foreground/70">{description}</p>}
        </div>
        {actions}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}

const alertTones = {
  error: "bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200",
  info: "bg-foreground/5",
  warn: "bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-100",
  good: "bg-green-50 text-green-900 dark:bg-green-950 dark:text-green-100",
};

export function Alert({
  tone = "info",
  children,
  role,
}: {
  tone?: keyof typeof alertTones;
  children: React.ReactNode;
  role?: "alert" | "status";
}) {
  return (
    <div role={role ?? (tone === "error" ? "alert" : "status")} className={`rounded-md px-3 py-2 text-sm ${alertTones[tone]}`}>
      {children}
    </div>
  );
}
