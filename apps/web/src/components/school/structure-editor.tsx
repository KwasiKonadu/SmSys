"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Popup } from "@/components/ui/popup";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { YEAR_STATUS } from "@/lib/labels";
import type { TeachingChoice } from "@/lib/teaching-for";
import type { Structure, StructureKind, StructureUnit } from "@/lib/types";
import { AddSeveral } from "./add-several";
import { useMutation } from "./use-mutation";

/**
 * The school's structure, in its own words: tiers (Stage, Grade, Class, Stream,
 * House...) and the units in them. Nothing is preset; a unit can sit under
 * several units of higher tiers, and tiers that repeat each year are filled in
 * for the year chosen here. Every form opens from a button, in a pop-up.
 */
export function StructureEditor({ schoolId, structure, teaching, canManage, defaultYearId }: { schoolId: string; structure: Structure; teaching: TeachingChoice | null; canManage: boolean; defaultYearId: string | null }) {
  const [yearId, setYearId] = useState(defaultYearId ?? structure.years[0]?.id ?? "");
  const year = structure.years.find((y) => y.id === yearId) ?? null;
  const kinds = [...structure.kinds].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  const shown = structure.units.filter((u) => u.academicYearId === null || u.academicYearId === yearId);
  // How many are in each tier: for one that repeats each year, in the year shown.
  const counts = new Map(kinds.map((k) => [k.id, shown.filter((u) => u.kindId === k.id).length]));

  return (
    <div className="flex flex-col gap-6">
      {structure.years.length > 0 && kinds.some((k) => k.yearScoped) && (
        <SelectField
          id="structure-year"
          label="Academic year shown"
          value={yearId}
          onChange={(e) => setYearId(e.target.value)}
          options={Object.fromEntries(structure.years.map((y) => [y.id, `${y.name} (${YEAR_STATUS[y.status]})`]))}
          placeholder="Choose a year…"
          hint="Tiers that repeat each year, such as classes, are shown for this year."
        />
      )}

      <Section
        title="Tiers"
        description="The levels of your school's structure, from the broadest to the narrowest. Name them as your school does."
        actions={
          canManage && (
            <Popup trigger="Add tier" title="Add a tier" description="For example Grade, Class or House.">
              {(close) => <KindForm schoolId={schoolId} onDone={close} />}
            </Popup>
          )
        }
      >
        <Kinds schoolId={schoolId} kinds={kinds} counts={counts} canManage={canManage} />
      </Section>

      {kinds.map((kind) => {
        const frozen = kind.yearScoped && (!year || year.status === "COMPLETED" || year.status === "ARCHIVED");
        return (
          <Section
            key={kind.id}
            title={kind.pluralName}
            description={kind.yearScoped ? `Set up for each academic year${year ? `: ${year.name}` : ""}.` : undefined}
            actions={
              canManage &&
              (frozen ? (
                <p className="max-w-xs text-xs text-muted-foreground">{year ? `${year.name} is ${year.status.toLowerCase()}, so nothing can be added.` : "Choose an academic year above to add these."}</p>
              ) : (
                <div className="flex gap-2">
                  <Popup variant="secondary" trigger="Add several" label={`Add several ${kind.pluralName.toLowerCase()}`} title={`Add several ${kind.pluralName.toLowerCase()}`} description="Numbered names made in one go, such as Grade 1 to Grade 6.">
                    {(close) => (
                      <AddSeveral
                        schoolId={schoolId}
                        kind={kind}
                        year={kind.yearScoped ? year : null}
                        existing={shown.filter((u) => u.kindId === kind.id).map((u) => u.name)}
                        onDone={close}
                      />
                    )}
                  </Popup>
                  <Popup trigger={`Add ${kind.name.toLowerCase()}`} title={`Add ${kind.name.toLowerCase()}`}>
                    {(close) => (
                      <UnitForm
                        schoolId={schoolId}
                        kind={kind}
                        yearId={kind.yearScoped ? (year?.id ?? null) : null}
                        teaching={teaching ? { ...teaching, yearId: year?.id ?? teaching.yearId } : null}
                        onDone={close}
                      />
                    )}
                  </Popup>
                </div>
              ))
            }
          >
            <Units schoolId={schoolId} kind={kind} units={shown} year={year} canManage={canManage} />
          </Section>
        );
      })}
    </div>
  );
}

const cell = "px-3 py-2";
const th = "px-3 py-2 font-medium";

function Kinds({ schoolId, kinds, counts, canManage }: { schoolId: string; kinds: StructureKind[]; counts: Map<string, number>; canManage: boolean }) {
  if (kinds.length === 0) return <p className="text-sm text-muted-foreground">No tiers yet. Add the first, for example &ldquo;Grade&rdquo; or &ldquo;Form&rdquo;.</p>;
  return (
    <div className="table-card">
      <table aria-label="Tiers" className="w-full text-left text-sm">
        <thead>
          <tr>
            <th className={th}>Tier</th>
            <th className={th}>Plural</th>
            <th className={th}>Classes</th>
            <th className={th}>Repeats each year</th>
            {canManage && <th className={`${th} text-right`}>Actions</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {kinds.map((kind) => (
            <KindRow key={kind.id} schoolId={schoolId} kind={kind} count={counts.get(kind.id) ?? 0} canManage={canManage} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function KindForm({ schoolId, kind, inUse, onDone }: { schoolId: string; kind?: StructureKind; /** it has units, so whether it repeats can no longer change */ inUse?: boolean; onDone: () => void }) {
  const { run, busy, error, fields } = useMutation();
  const [name, setName] = useState(kind?.name ?? "");
  const [plural, setPlural] = useState(kind?.pluralName ?? "");
  const [yearScoped, setYearScoped] = useState(kind?.yearScoped ?? true);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const result = kind
      ? await run("save", `/schools/${schoolId}/structure/kinds/${kind.id}`, { method: "PATCH", json: { name: name.trim(), pluralName: plural.trim(), ...(!inUse && { yearScoped }) } })
      : await run("add", `/schools/${schoolId}/structure/kinds`, { json: { name: name.trim(), ...(plural.trim() && { pluralName: plural.trim() }), yearScoped } });
    if (result.ok) onDone();
  }

  return (
    <form onSubmit={save} noValidate aria-label={kind ? `Edit tier ${kind.name}` : "New tier"} className="flex flex-col gap-3">
      {error && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-col gap-3">
        <TextField id={`kind-name-${kind?.id ?? "new"}`} label="Tier name" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} placeholder="Grade" />
        <TextField id={`kind-plural-${kind?.id ?? "new"}`} label="Plural" value={plural} onChange={(e) => setPlural(e.target.value)} error={fields.pluralName} placeholder="Grades" hint={kind ? undefined : "Leave blank to add an s."} />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={yearScoped} disabled={inUse} onChange={(e) => setYearScoped(e.target.checked)} />
        Repeat every year
      </label>
      <div className="flex justify-end gap-2">
        <Button type="submit" disabled={busy !== null}>
          {busy ? "Saving…" : "Save tier"}
        </Button>
      </div>
    </form>
  );
}

function KindRow({ schoolId, kind, count, canManage }: { schoolId: string; kind: StructureKind; count: number; canManage: boolean }) {
  const { run, busy, error } = useMutation();
  return (
    <tr>
      <td className={`${cell} font-medium`}>
        {kind.name}
        {error && <span className="block text-xs font-normal text-destructive">{error}</span>}
      </td>
      <td className={cell}>{kind.pluralName}</td>
      <td className={cell}>{count}</td>
      <td className={cell}>{kind.yearScoped ? "Yes" : "No"}</td>
      {canManage && (
        <td className={`${cell} text-right`}>
          <div className="flex justify-end gap-2">
            <Popup variant="secondary" small trigger="Edit" label={`Edit tier ${kind.name}`} title={`Edit tier ${kind.name}`}>
              {(close) => <KindForm schoolId={schoolId} kind={kind} inUse={count > 0} onDone={close} />}
            </Popup>
            <Button variant="secondary" className="h-8 px-3" disabled={busy !== null} onClick={() => run("delete", `/schools/${schoolId}/structure/kinds/${kind.id}`, { method: "DELETE" })} aria-label={`Delete tier ${kind.name}`}>
              Delete
            </Button>
          </div>
        </td>
      )}
    </tr>
  );
}

function Units({
  schoolId,
  kind,
  units,
  year,
  canManage,
}: {
  schoolId: string;
  kind: StructureKind;
  units: StructureUnit[];
  year: { id: string; name: string; status: string } | null;
  canManage: boolean;
}) {
  const mine = units.filter((u) => u.kindId === kind.id && (!kind.yearScoped || u.academicYearId === year?.id));

  if (mine.length === 0) return <p className="text-sm text-muted-foreground">None yet.</p>;
  return (
    <div className="table-card">
      <table aria-label={kind.pluralName} className="w-full text-left text-sm">
        <thead>
          <tr>
            <th className={th}>{kind.name}</th>
            <th className={th}>Subjects</th>
            {canManage && <th className={`${th} text-right`}>Actions</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {mine.map((unit) => (
            <UnitRow
              key={unit.id}
              schoolId={schoolId}
              unit={unit}
              kind={kind}
              canManage={canManage && !unit.locked}
              showActions={canManage}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Adds a unit of a tier, or changes one. */
function UnitForm({
  schoolId,
  kind,
  unit,
  yearId,
  teaching,
  onDone,
}: {
  schoolId: string;
  kind: StructureKind;
  unit?: StructureUnit;
  yearId?: string | null;
  teaching?: TeachingChoice | null;
  onDone: () => void;
}) {
  const [teacher, setTeacher] = useState("");
  const { run, busy, error, fields } = useMutation();
  const [name, setName] = useState(unit?.name ?? "");
  const disabled = !unit && kind.yearScoped && !yearId;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const result = unit
      ? await run<unknown>("save", `/schools/${schoolId}/structure/units/${unit.id}`, { method: "PATCH", json: { name: name.trim(), expectedUpdatedAt: unit.updatedAt } })
      : await run<{ id: string }>("add", `/schools/${schoolId}/structure/units`, { json: { kindId: kind.id, name: name.trim(), ...(yearId && { academicYearId: yearId }) } });
    if (!result.ok) return;
    // The class teacher, if one was chosen, is assigned for the year in use as the class is made.
    if (!unit && teacher && teaching) {
      const made = result.data as { id: string };
      await run("teach", `/schools/${schoolId}/teaching-assignments`, { json: { staffId: teacher, academicYearId: yearId ?? teaching.yearId, unitIds: [made.id] } });
    }
    onDone();
  }

  return (
    <form onSubmit={save} noValidate aria-label={unit ? `Edit ${unit.name}` : `New ${kind.name}`} className="flex flex-col gap-3">
      {error && <Alert tone="error">{error}</Alert>}
      <TextField id={`un-${unit?.id ?? kind.id}`} label={`${kind.name} name`} value={name} onChange={(e) => setName(e.target.value)} error={fields.name} disabled={disabled} />
      {!unit && teaching && (
        <SelectField id={`un-teacher-${kind.id}`} label="Class teacher (optional)" value={teacher} onChange={(e) => setTeacher(e.target.value)} options={Object.fromEntries(teaching.teachers.map((t) => [t.id, t.name]))} placeholder="No teacher yet" />
      )}
      <div className="flex justify-end gap-2">
        <Button type="submit" disabled={busy !== null || disabled}>
          {busy ? "Saving…" : `Save ${kind.name.toLowerCase()}`}
        </Button>
      </div>
    </form>
  );
}

function UnitRow({
  schoolId,
  unit,
  kind,
  canManage,
  showActions,
}: {
  schoolId: string;
  unit: StructureUnit;
  kind: StructureKind;
  canManage: boolean;
  showActions: boolean;
}) {
  const { run, busy, error } = useMutation();
  const url = `/schools/${schoolId}/structure/units/${unit.id}`;

  return (
    <tr>
      <td className={`${cell} font-medium`}>
        {unit.name}
        {unit.status === "ARCHIVED" && (
          <span className="ml-2">
            <Badge>Archived</Badge>
          </span>
        )}
        {unit.locked && <span className="block text-xs font-normal text-muted-foreground">Kept as history</span>}
        {error && <span className="block text-xs font-normal text-destructive">{error}</span>}
      </td>
      <td className={cell}>{unit.offeringCount}</td>
      {showActions && (
        <td className={`${cell} text-right`}>
          {canManage && (
            <div className="flex justify-end gap-2">
              <Popup variant="secondary" small trigger="Edit" label={`Edit ${unit.name}`} title={`Edit ${unit.name}`}>
                {(close) => <UnitForm schoolId={schoolId} kind={kind} unit={unit} onDone={close} />}
              </Popup>
              <Button
                variant="secondary"
                className="h-8 px-3"
                disabled={busy !== null}
                onClick={() => run("status", url, { method: "PATCH", json: { status: unit.status === "ACTIVE" ? "ARCHIVED" : "ACTIVE" } })}
                aria-label={`${unit.status === "ACTIVE" ? "Archive" : "Restore"} ${unit.name}`}
              >
                {unit.status === "ACTIVE" ? "Archive" : "Restore"}
              </Button>
              <Button variant="secondary" className="h-8 px-3" disabled={busy !== null} onClick={() => run("delete", url, { method: "DELETE" })} aria-label={`Delete ${unit.name}`}>
                Delete
              </Button>
            </div>
          )}
        </td>
      )}
    </tr>
  );
}
