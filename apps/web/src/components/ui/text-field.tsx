"use client";

import { Eye, EyeOff } from "lucide-react";
import { type InputHTMLAttributes, useState } from "react";
import { DateInput, TimeInput } from "./date-input";
import { FieldShell, invalidProps } from "./field-shell";

export function TextField({
  label,
  error,
  hint,
  id,
  type,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  id: string;
  error?: string;
  hint?: string;
}) {
  const [visible, setVisible] = useState(false);
  const password = type === "password";
  if (type === "date" || type === "time") {
    const Picker = type === "date" ? DateInput : TimeInput;
    return (
      <FieldShell id={id} label={label} error={error} hint={hint}>
        <Picker id={id} {...invalidProps(id, error)} {...props} />
      </FieldShell>
    );
  }
  return (
    <FieldShell id={id} label={label} error={error} hint={hint}>
      <div className="relative flex">
        <input id={id} type={password && visible ? "text" : type} {...invalidProps(id, error)} className={`h-9 w-full min-w-0 px-3 text-sm ${password ? "pr-9" : ""}`} {...props} />
        {password && (
          <button
            type="button"
            onClick={() => setVisible((v) => !v)}
            // Not named after the field, so the field's own label stays the only match for it.
            aria-label={visible ? "Hide characters" : "Show characters"}
            aria-pressed={visible}
            className="absolute inset-y-0 right-0 flex w-9 cursor-pointer items-center justify-center text-muted-foreground hover:text-foreground"
          >
            {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        )}
      </div>
    </FieldShell>
  );
}
