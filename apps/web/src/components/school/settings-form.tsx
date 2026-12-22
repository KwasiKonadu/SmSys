"use client";

import { type ChangeEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { WEEKDAYS, YEAR_NAMING } from "@/lib/labels";
import type { SchoolSettings } from "@/lib/types";
import { useMutation } from "./use-mutation";

type Profile = SchoolSettings["profile"];
const TEXT = [
  "shortName", "motto", "officialEmail", "officialPhone", "website", "countryCode", "region", "district", "town",
  "addressLine", "digitalAddress", "timeZone", "currencyCode", "locale", "primaryColor",
] as const;

const initial = (p: Profile) => Object.fromEntries(TEXT.map((f) => [f, p[f] ?? ""])) as Record<(typeof TEXT)[number], string>;

/** The school's settings. Everything the platform manages (name, status, identifiers) is shown, not editable. */
export function SettingsForm({ schoolId, settings, canManage }: { schoolId: string; settings: SchoolSettings; canManage: boolean }) {
  const { run, busy, error, fields } = useMutation();
  const { profile } = settings;
  const [values, setValues] = useState(() => initial(profile));
  const [dateFormat, setDateFormat] = useState(profile.dateFormat);
  const [weekStartsOn, setWeekStartsOn] = useState(String(profile.weekStartsOn));
  const [workingDays, setWorkingDays] = useState(profile.workingDays);
  const [usesPeriods, setUsesPeriods] = useState(profile.usesAcademicPeriods);
  const [overlap, setOverlap] = useState(profile.allowOverlappingYears);
  const [naming, setNaming] = useState<string>(profile.yearNaming);
  const [saved, setSaved] = useState(false);
  const disabled = !canManage;

  const set = (name: keyof typeof values) => (event: ChangeEvent<HTMLInputElement>) => {
    setSaved(false);
    setValues((v) => ({ ...v, [name]: event.target.value }));
  };
  const text = (name: keyof typeof values, label: string, extra: Record<string, unknown> = {}) => (
    <TextField id={name} label={label} value={values[name]} onChange={set(name)} error={fields[name]} disabled={disabled} {...extra} />
  );

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaved(false);
    const json: Record<string, unknown> = {
      ...Object.fromEntries(TEXT.map((f) => [f, values[f].trim()])),
      dateFormat,
      weekStartsOn: Number(weekStartsOn),
      workingDays,
      usesAcademicPeriods: usesPeriods,
      allowOverlappingYears: overlap,
      yearNaming: naming,
      expectedUpdatedAt: profile.updatedAt,
    };
    if (!json.countryCode) delete json.countryCode;
    for (const f of ["timeZone", "currencyCode", "locale"]) if (!json[f]) delete json[f];
    const result = await run<SchoolSettings>("save", `/schools/${schoolId}/settings`, { method: "PATCH", json });
    if (result.ok) {
      // Show what the server stored, which may differ from what was typed (for example "ghs" becomes "GHS").
      const stored = result.data.profile;
      setValues(initial(stored));
      setDateFormat(stored.dateFormat);
      setWeekStartsOn(String(stored.weekStartsOn));
      setWorkingDays(stored.workingDays);
      setUsesPeriods(stored.usesAcademicPeriods);
      setOverlap(stored.allowOverlappingYears);
      setNaming(stored.yearNaming);
      setSaved(true);
    }
  }

  const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];

  return (
    <form onSubmit={save} className="flex flex-col gap-6" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      {saved && (
        <Alert tone="good">
          {settings.missing.length === 0 ? "Settings saved." : "Settings saved. Some details are still missing."}
        </Alert>
      )}
      {settings.missing.length > 0 && (
        <Alert tone="warn">
          <p className="font-medium">Needed before setup can be finished:</p>
          <ul className="list-disc pl-5">
            {settings.missing.map((m) => (
              <li key={m.field}>{m.label}</li>
            ))}
          </ul>
        </Alert>
      )}

      <Section title="Identity" description="The registered name and type are managed by the platform team and cannot be changed here.">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField id="registeredName" label="Registered name" value={settings.platform.registeredName} readOnly disabled />
          <TextField id="status" label="Status" value={settings.platform.status.replaceAll("_", " ").toLowerCase()} readOnly disabled />
          {text("shortName", "Name used day to day", { hint: "Shown in headers instead of the registered name." })}
          {text("motto", "Motto")}
        </div>
      </Section>

      <Section title="Contact and address">
        <div className="grid gap-4 sm:grid-cols-2">
          {text("officialEmail", "Official email", { type: "email", autoComplete: "off" })}
          {text("officialPhone", "Official phone")}
          {text("website", "Website", { placeholder: "https://" })}
          {text("countryCode", "Country code", { hint: "Two letters, like GH." })}
          {text("region", "Region")}
          {text("district", "District")}
          {text("town", "Town or city")}
          {text("digitalAddress", "Digital address")}
        </div>
        <div className="mt-4">{text("addressLine", "Address")}</div>
      </Section>

      <Section title="Regional settings" description="Used for dates, times and money across the school's records.">
        <div className="grid gap-4 sm:grid-cols-2">
          {text("timeZone", "Time zone", { list: "time-zones", hint: "For example Africa/Accra." })}
          <datalist id="time-zones">
            {zones.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
          {text("currencyCode", "Default currency", { hint: "Three-letter code, like GHS." })}
          {text("locale", "Language and region", { hint: "For example en-GH." })}
          <SelectField
            id="dateFormat"
            label="Date format"
            value={dateFormat}
            onChange={(e) => (setSaved(false), setDateFormat(e.target.value))}
            options={Object.fromEntries(settings.options.dateFormats.map((f) => [f, f]))}
            error={fields.dateFormat}
            disabled={disabled}
          />
        </div>
      </Section>

      <Section title="Calendar and operations">
        <div className="flex flex-col gap-4">
          <SelectField
            id="weekStartsOn"
            label="The week starts on"
            value={weekStartsOn}
            onChange={(e) => (setSaved(false), setWeekStartsOn(e.target.value))}
            options={Object.fromEntries(WEEKDAYS.map((d, i) => [String(i + 1), d]))}
            error={fields.weekStartsOn}
            disabled={disabled}
          />
          <fieldset className="flex flex-col gap-1.5" disabled={disabled}>
            <legend className="text-sm font-medium">School days</legend>
            <div className="flex flex-wrap gap-4">
              {WEEKDAYS.map((day, i) => (
                <label key={day} className="flex items-center gap-1.5 text-sm">
                  <input
                    type="checkbox"
                    checked={workingDays.includes(i + 1)}
                    onChange={(e) => {
                      setSaved(false);
                      setWorkingDays((d) => (e.target.checked ? [...d, i + 1].sort((a, b) => a - b) : d.filter((x) => x !== i + 1)));
                    }}
                  />
                  {day}
                </label>
              ))}
            </div>
            {fields.workingDays && <p className="text-sm text-destructive">{fields.workingDays}</p>}
          </fieldset>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={usesPeriods} disabled={disabled} onChange={(e) => (setSaved(false), setUsesPeriods(e.target.checked))} />
            <span>
              The academic year is divided into periods
              <span className="block text-muted-foreground">Terms, semesters, trimesters or similar. Turn off if this school does not use them.</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={overlap} disabled={disabled} onChange={(e) => (setSaved(false), setOverlap(e.target.checked))} />
            <span>
              Academic years may overlap
              <span className="block text-muted-foreground">Allows several active years at once, for schools running parallel calendars.</span>
            </span>
          </label>
          <SelectField
            id="yearNaming"
            label="Naming academic years"
            value={naming}
            onChange={(e) => (setSaved(false), setNaming(e.target.value))}
            options={YEAR_NAMING}
            placeholder="Choose…"
            disabled={disabled}
          />
        </div>
      </Section>

      <Section title="Branding">
        <div className="flex flex-wrap items-end gap-4">
          {text("primaryColor", "Accent colour", { placeholder: "#1a73e8", hint: "Six-digit hex, like #1a73e8." })}
          {/^#[0-9a-fA-F]{6}$/.test(values.primaryColor) && (
            <span aria-label="Colour preview" className="mb-1.5 h-8 w-8 rounded border border-input" style={{ backgroundColor: values.primaryColor }} />
          )}
        </div>
      </Section>

      {canManage ? (
        <div>
          <Button type="submit" disabled={busy !== null}>
            {busy ? "Saving…" : "Save settings"}
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">You can view these settings but not change them.</p>
      )}
    </form>
  );
}
