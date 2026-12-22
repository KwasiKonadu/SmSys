"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useTransition } from "react";

/**
 * What a filter toolbar does beyond its form: a choice applies as soon as it is made, and the list can be
 * fetched again. The form still works without this, through its (visually hidden) submit button.
 */
export function ToolbarControls() {
  const router = useRouter();
  const [refreshing, start] = useTransition();
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const form = button.current?.form;
    if (!form) return;
    let timer: ReturnType<typeof setTimeout>;
    const apply = () => form.checkValidity() && form.requestSubmit();
    const onChange = (event: Event) => {
      const field = event.target as HTMLInputElement;
      clearTimeout(timer);
      // A number reports a change for each part typed, so wait for the typing to stop. A date or time is typed as
      // text, which reports once when the field is left, or is chosen from its list.
      timer = setTimeout(apply, field.type === "number" ? 900 : 0);
    };
    form.addEventListener("change", onChange);
    return () => {
      clearTimeout(timer);
      form.removeEventListener("change", onChange);
    };
  }, []);

  return (
    <button ref={button} type="button" aria-label="Refresh" title="Refresh" disabled={refreshing} onClick={() => start(() => router.refresh())} className="btn btn-outline toolbar-refresh">
      <RefreshCw aria-hidden className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
    </button>
  );
}
