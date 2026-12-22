import type { SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import { FieldShell, invalidProps } from "./field-shell";

export function SelectField({
  label,
  id,
  error,
  hint,
  options,
  placeholder = "Select…",
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & {
  label: string;
  id: string;
  error?: string;
  hint?: string;
  options: Record<string, string>;
  placeholder?: string;
}) {
  return (
    <FieldShell id={id} label={label} error={error} hint={hint}>
      <select id={id} {...invalidProps(id, error)} className="h-9 px-3 text-sm" {...props}>
        <option value="">{placeholder}</option>
        {Object.entries(options).map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </FieldShell>
  );
}

export function TextAreaField({
  label,
  id,
  error,
  hint,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string; id: string; error?: string; hint?: string }) {
  return (
    <FieldShell id={id} label={label} error={error} hint={hint}>
      <textarea id={id} rows={3} {...invalidProps(id, error)} className="px-3 py-2 text-sm" {...props} />
    </FieldShell>
  );
}
