// The titled card the school dashboard is made of.
import type { LucideIcon } from "lucide-react";

export function Card({ title, icon: Icon, description, actions, children, wide }: { title: string; icon: LucideIcon; description?: string; actions?: React.ReactNode; children: React.ReactNode; /** two of the three columns */ wide?: boolean }) {
  return (
    <section className={`panel flex min-w-0 flex-col gap-3 p-4 ${wide ? "lg:col-span-2" : ""}`}>
      <header className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <span aria-hidden className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-navy-50 text-navy-800"><Icon className="h-3.5 w-3.5" /></span>
            {title}
          </h2>
          {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="shrink-0 text-xs">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

