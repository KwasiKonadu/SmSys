import { Logo } from "@/components/ui/logo";

/** Signed-out screens: the navy brand panel beside a white panel holding the form. */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-brand flex min-h-screen flex-col lg:flex-row">
      <div className="flex flex-col gap-10 p-8 lg:flex-1 lg:p-12">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-white shadow-md ring-1 ring-white/20">
            <Logo className="h-8 w-8" />
          </span>
          <span className="text-lg font-bold text-white">School Management</span>
        </div>
        <div className="mt-auto hidden max-w-lg lg:block">
          <p className="text-2xl font-semibold leading-snug tracking-tight text-white">Your whole school, in one place.</p>
          <p className="mt-3 text-sm text-slate-300">Students, staff, fees, attendance and examinations.</p>
        </div>
      </div>
      <div className="flex w-full flex-1 flex-col bg-white lg:w-120 lg:flex-none lg:rounded-l-3xl lg:shadow-2xl">{children}</div>
    </div>
  );
}
