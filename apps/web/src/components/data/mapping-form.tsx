"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { SelectField, TextAreaField } from "@/components/ui/fields";
import { Alert } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { MODE_LABELS, type ImportTypeInfo, type ImportView, type Mapping, type Template } from "./types";

const linesOf = (values: Record<string, string> | undefined) => Object.entries(values ?? {}).map(([from, to]) => `${from} = ${to}`).join("\n");
const parseLines = (text: string) =>
  Object.fromEntries(text.split("\n").map((l) => l.split("=").map((p) => p.trim())).filter((p) => p.length === 2 && p[0] && p[1]));

export function MappingForm({ schoolId, job, type, templates, canSaveTemplates }: { schoolId: string; job: ImportView; type: ImportTypeInfo; templates: Template[]; canSaveTemplates: boolean }) {
  const { run, busy, error, problems, setError } = useMutation();
  const [fields, setFields] = useState(job.mapping.fields);
  const [words, setWords] = useState<Record<string, string>>(() => Object.fromEntries(type.fields.filter((f) => f.mappable).map((f) => [f.key, linesOf(job.mapping.values?.[f.key])])));
  const [extra, setExtra] = useState(job.mapping.extra ?? []);
  const [mode, setMode] = useState(job.mode);
  const [dateFormat, setDateFormat] = useState(job.options.dateFormat ?? "DMY");
  const [submitRegisters, setSubmitRegisters] = useState(job.options.submitRegisters ?? false);
  const [templateName, setTemplateName] = useState("");
  const [saved, setSaved] = useState<string | null>(null);

  const used = new Set(Object.values(fields));
  const unused = job.headers.filter((h) => !used.has(h));
  const mapping = (): Mapping => {
    const values = Object.fromEntries(Object.entries(words).map(([k, text]) => [k, parseLines(text)]).filter(([k, v]) => fields[k as string] && Object.keys(v as object).length));
    const kept = extra.filter((h) => unused.includes(h));
    return { fields, ...(Object.keys(values).length && { values }), ...(kept.length && { extra: kept }) };
  };

  function choose(key: string, header: string) {
    setFields((now) => {
      const next = { ...now };
      if (header) next[key] = header;
      else delete next[key];
      return next;
    });
  }

  function apply(id: string) {
    const template = templates.find((t) => t.id === id);
    if (!template) return;
    const present = (h: string) => job.headers.find((x) => x.toLowerCase() === h.toLowerCase());
    const found = Object.entries(template.mapping.fields).flatMap(([k, h]) => (present(h) ? [[k, present(h)!]] : []));
    setFields(Object.fromEntries(found));
    setWords((now) => Object.fromEntries(Object.keys(now).map((k) => [k, linesOf(template.mapping.values?.[k])])));
    setExtra((template.mapping.extra ?? []).flatMap((h) => present(h) ?? []));
    const missing = Object.keys(template.mapping.fields).length - found.length;
    setError(missing ? `${missing} column(s) of this template are not in the file. Check the mapping below.` : null);
  }

  return (
    <form
      aria-label="Column mapping"
      className="flex flex-col gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        await run("map", `/schools/${schoolId}/imports/${job.id}/mapping`, {
          method: "PUT",
          json: { mapping: mapping(), mode, options: { dateFormat, ...(job.type === "ATTENDANCE" && { submitRegisters }) } },
        });
      }}
    >
      {error && <Alert tone="error">{problems.length ? <ul>{problems.map((p) => <li key={p}>{p}</li>)}</ul> : error}</Alert>}
      {templates.length > 0 && (
        <SelectField id="template" label="Use a saved template" options={Object.fromEntries(templates.map((t) => [t.id, t.stale ? `${t.name} (older fields: check it)` : t.name]))} defaultValue="" onChange={(e) => apply(e.target.value)} />
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {type.fields.map((f) => (
          <div key={f.key} className="flex flex-col gap-2">
            <SelectField
              id={`map-${f.key}`}
              label={f.required ? `${f.label} (required)` : f.label}
              placeholder="Not in the file"
              options={Object.fromEntries(job.headers.map((h) => [h, h]))}
              value={fields[f.key] ?? ""}
              onChange={(e) => choose(f.key, e.target.value)}
              error={f.required && !fields[f.key] ? "Choose a column" : undefined}
            />
            {f.mappable && fields[f.key] && (
              <TextAreaField
                id={`words-${f.key}`}
                label={`Your words for ${f.label.toLowerCase()}`}
                hint={`One per line, such as P = Present${f.values ? `. Values: ${f.values.join(", ")}` : ""}`}
                value={words[f.key] ?? ""}
                onChange={(e) => setWords((now) => ({ ...now, [f.key]: e.target.value }))}
              />
            )}
          </div>
        ))}
      </div>
      {type.extraFields && unused.length > 0 && (
        <fieldset className="text-sm">
          <legend className="font-medium">Keep other columns as additional fields</legend>
          <div className="mt-1 flex flex-wrap gap-3">
            {unused.map((h) => (
              <label key={h} className="flex items-center gap-2">
                <input type="checkbox" checked={extra.includes(h)} onChange={(e) => setExtra((now) => (e.target.checked ? [...now, h] : now.filter((x) => x !== h)))} />
                {h}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField id="mode" label="What this import may do" options={Object.fromEntries(type.modes.map((m) => [m, MODE_LABELS[m]]))} value={mode} onChange={(e) => setMode(e.target.value)} />
        <SelectField id="dates" label="Dates like 03/04/2026 mean" options={{ DMY: "3 April (day first)", MDY: "4 March (month first)" }} value={dateFormat} onChange={(e) => setDateFormat(e.target.value as "DMY" | "MDY")} />
      </div>
      {job.type === "ATTENDANCE" && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={submitRegisters} onChange={(e) => setSubmitRegisters(e.target.checked)} />
          Submit registers that are complete (otherwise they stay drafts)
        </label>
      )}
      <div><Button type="submit" disabled={busy !== null}>Check the file</Button></div>
      {canSaveTemplates && (
        <div className="flex flex-wrap items-end gap-3 border-t border-foreground/10 pt-3">
          <TextField id="template-name" label="Save this mapping as" value={templateName} onChange={(e) => setTemplateName(e.target.value)} />
          <Button
            type="button"
            variant="secondary"
            disabled={busy !== null || templateName.trim().length < 2}
            onClick={async () => {
              const result = await run("template", `/schools/${schoolId}/imports/templates`, { json: { type: job.type, name: templateName.trim(), mapping: mapping() } });
              if (result.ok) setSaved(templateName.trim());
            }}
          >
            Save template
          </Button>
          {saved && <p role="status" className="text-sm">Saved “{saved}”.</p>}
        </div>
      )}
    </form>
  );
}
