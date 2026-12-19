"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import { YEAR_STATUS } from "@/lib/labels";
import type { Structure, StructureKind, StructureUnit } from "@/lib/types";
import { useMutation } from "./use-mutation";

/**
 * The school's structure, in its own words: tiers (Stage, Grade, Class, Stream,
 * House...) and the units in them. Nothing is preset; a unit can sit under
 * several units of higher tiers, and tiers that repeat each year are filled in
 * for the year chosen here.
 */
export function StructureEditor({ schoolId, structure, canManage, defaultYearId }: { schoolId: string; structure: Structure; canManage: boolean; defaultYearId: string | null }) {
  const [yearId, setYearId] = useState(defaultYearId ?? structure.years[0]?.id ?? "");
  const year = structure.years.find((y) => y.id === yearId) ?? null;
  const kinds = [...structure.kinds].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  const shown = structure.units.filter((u) => u.academicYearId === null || u.academicYearId === yearId);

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

      <Section title="Tiers" description="The levels of your school's structure, from the broadest to the narrowest. Name them as your school does.">
        <Kinds schoolId={schoolId} kinds={kinds} canManage={canManage} />
      </Section>

      {kinds.map((kind) => (
        <Section key={kind.id} title={kind.pluralName} description={kind.yearScoped ? `Set up for each academic year${year ? `: ${year.name}` : ""}.` : undefined}>
          <Units schoolId={schoolId} kind={kind} kinds={kinds} units={shown} year={year} canManage={canManage} />
        </Section>
      ))}
    </div>
  );
}

function Kinds({ schoolId, kinds, canManage }: { schoolId: string; kinds: StructureKind[]; canManage: boolean }) {
  const add = useMutation();
  const [name, setName] = useState("");
  const [plural, setPlural] = useState("");
  const [yearScoped, setYearScoped] = useState(false);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    const result = await add.run("add", `/schools/${schoolId}/structure/kinds`, {
      json: { name: name.trim(), ...(plural.trim() && { pluralName: plural.trim() }), yearScoped },
    });
    if (result.ok) {
      setName("");
      setPlural("");
      setYearScoped(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {kinds.length === 0 ? (
        <p className="text-sm text-foreground/70">No tiers yet. Add the first, for example &ldquo;Grade&rdquo; or &ldquo;Form&rdquo;.</p>
      ) : (
        <ol className="divide-y divide-foreground/10 rounded-md border border-foreground/15" aria-label="Tiers">
          {kinds.map((kind) => (
            <KindRow key={`${kind.id}-${kind.name}-${kind.rank}`} schoolId={schoolId} kind={kind} canManage={canManage} />
          ))}
        </ol>
      )}
      {canManage && (
        <form onSubmit={create} noValidate aria-label="New tier" className="flex flex-col gap-3 rounded-md border border-foreground/15 p-4">
          <h3 className="font-medium">Add a tier</h3>
          {add.error && <Alert tone="error">{add.error}</Alert>}
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField id="kind-name" label="Tier name" value={name} onChange={(e) => setName(e.target.value)} error={add.fields.name} placeholder="Grade" />
            <TextField id="kind-plural" label="Plural" value={plural} onChange={(e) => setPlural(e.target.value)} error={add.fields.pluralName} placeholder="Grades" hint="Leave blank to add an s." />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={yearScoped} onChange={(e) => setYearScoped(e.target.checked)} />
            Set up afresh for each academic year (usual for classes)
          </label>
          <div>
            <Button type="submit" disabled={add.busy !== null}>
              {add.busy ? "Adding…" : "Add tier"}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function KindRow({ schoolId, kind, canManage }: { schoolId: string; kind: StructureKind; canManage: boolean }) {
  const { run, busy, error, fields, clear } = useMutation();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(kind.name);
  const [plural, setPlural] = useState(kind.pluralName);
  const [rank, setRank] = useState(String(kind.rank));
  const url = `/schools/${schoolId}/structure/kinds/${kind.id}`;

  if (!editing) {
    return (
      <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div>
          <p className="font-medium">
            {kind.name} <span className="text-sm font-normal text-foreground/70">(order {kind.rank})</span>
          </p>
          {kind.yearScoped && <p className="text-sm text-foreground/70">Set up for each academic year</p>}
          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>
        {canManage && (
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setEditing(true)} aria-label={`Edit tier ${kind.name}`}>
              Edit
            </Button>
            <Button variant="secondary" disabled={busy !== null} onClick={() => run("delete", url, { method: "DELETE" })} aria-label={`Delete tier ${kind.name}`}>
              Delete
            </Button>
          </div>
        )}
      </li>
    );
  }
  return (
    <li className="px-4 py-3">
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={async (event) => {
          event.preventDefault();
          const result = await run("save", url, { method: "PATCH", json: { name: name.trim(), pluralName: plural.trim(), rank: Number(rank) } });
          if (result.ok) setEditing(false);
        }}
      >
        {error && <Alert tone="error">{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-3">
          <TextField id={`kn-${kind.id}`} label="Tier name" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
          <TextField id={`kp-${kind.id}`} label="Plural" value={plural} onChange={(e) => setPlural(e.target.value)} error={fields.pluralName} />
          <TextField id={`kr-${kind.id}`} label="Order" type="number" min={0} value={rank} onChange={(e) => setRank(e.target.value)} error={fields.rank} hint="Lower numbers are broader tiers." />
        </div>
        <div className="flex gap-2">
          <Button type="submit" disabled={busy !== null}>
            {busy ? "Saving…" : "Save tier"}
          </Button>
          <Button type="button" variant="secondary" onClick={() => (clear(), setEditing(false))}>
            Cancel
          </Button>
        </div>
      </form>
    </li>
  );
}

function Units({
  schoolId,
  kind,
  kinds,
  units,
  year,
  canManage,
}: {
  schoolId: string;
  kind: StructureKind;
  kinds: StructureKind[];
  units: StructureUnit[];
  year: { id: string; name: string; status: string } | null;
  canManage: boolean;
}) {
  const mine = units.filter((u) => u.kindId === kind.id && (!kind.yearScoped || u.academicYearId === year?.id));
  const ofKind = (id: string) => kinds.find((k) => k.id === id);
  const parentsAvailable = units.filter((u) => u.status === "ACTIVE" && (ofKind(u.kindId)?.rank ?? 0) < kind.rank);
  const names = new Map(units.map((u) => [u.id, u.name]));
  const frozen = kind.yearScoped && (!year || year.status === "COMPLETED" || year.status === "ARCHIVED");

  return (
    <div className="flex flex-col gap-4">
      {mine.length === 0 ? (
        <p className="text-sm text-foreground/70">None yet.</p>
      ) : (
        <ul className="divide-y divide-foreground/10 rounded-md border border-foreground/15" aria-label={kind.pluralName}>
          {mine.map((unit) => (
            <UnitRow
              key={`${unit.id}-${unit.updatedAt}`}
              schoolId={schoolId}
              unit={unit}
              parentNames={unit.parentIds.map((id) => names.get(id) ?? "—")}
              parentsAvailable={parentsAvailable.filter((p) => p.academicYearId === null || p.academicYearId === unit.academicYearId)}
              kinds={kinds}
              canManage={canManage && !unit.locked}
            />
          ))}
        </ul>
      )}
      {canManage &&
        (frozen ? (
          <p className="text-sm text-foreground/70">{year ? `${year.name} is ${year.status.toLowerCase()}, so nothing can be added.` : "Choose an academic year above to add these."}</p>
        ) : (
          <UnitForm schoolId={schoolId} kind={kind} yearId={kind.yearScoped ? (year?.id ?? null) : null} parentsAvailable={parentsAvailable.filter((p) => p.academicYearId === null || p.academicYearId === year?.id)} kinds={kinds} />
        ))}
    </div>
  );
}

function ParentPicker({ available, kinds, chosen, onChange }: { available: StructureUnit[]; kinds: StructureKind[]; chosen: string[]; onChange: (ids: string[]) => void }) {
  if (available.length === 0) return null;
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="text-sm font-medium">Sits under</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {available.map((p) => (
          <label key={p.id} className="flex items-center gap-1.5 text-sm">
            <input type="checkbox" checked={chosen.includes(p.id)} onChange={(e) => onChange(e.target.checked ? [...chosen, p.id] : chosen.filter((id) => id !== p.id))} />
            {p.name} <span className="text-foreground/60">({kinds.find((k) => k.id === p.kindId)?.name})</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function UnitForm({ schoolId, kind, yearId, parentsAvailable, kinds }: { schoolId: string; kind: StructureKind; yearId: string | null; parentsAvailable: StructureUnit[]; kinds: StructureKind[] }) {
  const { run, busy, error, fields } = useMutation();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [parents, setParents] = useState<string[]>([]);
  const disabled = kind.yearScoped && !yearId;

  async function create(event: React.FormEvent) {
    event.preventDefault();
    const result = await run("add", `/schools/${schoolId}/structure/units`, {
      json: { kindId: kind.id, name: name.trim(), code: code.trim(), parentIds: parents, ...(yearId && { academicYearId: yearId }) },
    });
    if (result.ok) {
      setName("");
      setCode("");
      setParents([]);
    }
  }

  return (
    <form onSubmit={create} noValidate aria-label={`New ${kind.name}`} className="flex flex-col gap-3 rounded-md border border-foreground/15 p-4">
      <h3 className="font-medium">Add {kind.name.toLowerCase()}</h3>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField id={`un-${kind.id}`} label={`${kind.name} name`} value={name} onChange={(e) => setName(e.target.value)} error={fields.name} disabled={disabled} />
        <TextField id={`uc-${kind.id}`} label="Code (optional)" value={code} onChange={(e) => setCode(e.target.value)} error={fields.code} disabled={disabled} />
      </div>
      <ParentPicker available={parentsAvailable} kinds={kinds} chosen={parents} onChange={setParents} />
      {fields.parentIds && <p className="text-sm text-red-600">{fields.parentIds}</p>}
      <div>
        <Button type="submit" disabled={busy !== null || disabled}>
          {busy ? "Adding…" : `Add ${kind.name.toLowerCase()}`}
        </Button>
      </div>
    </form>
  );
}

function UnitRow({ schoolId, unit, parentNames, parentsAvailable, kinds, canManage }: { schoolId: string; unit: StructureUnit; parentNames: string[]; parentsAvailable: StructureUnit[]; kinds: StructureKind[]; canManage: boolean }) {
  const { run, busy, error, fields, clear } = useMutation();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(unit.name);
  const [code, setCode] = useState(unit.code ?? "");
  const [parents, setParents] = useState(unit.parentIds);
  const url = `/schools/${schoolId}/structure/units/${unit.id}`;

  if (!editing) {
    return (
      <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div>
          <p className="font-medium">
            {unit.name}
            {unit.code && <span className="ml-2 text-sm font-normal text-foreground/70">{unit.code}</span>}
            {unit.status === "ARCHIVED" && (
              <span className="ml-2">
                <Badge>Archived</Badge>
              </span>
            )}
          </p>
          <p className="text-sm text-foreground/70">
            {parentNames.length > 0 ? `Under ${parentNames.join(" and ")}` : "Top level"}
            {unit.childCount > 0 && ` · ${unit.childCount} below`}
            {unit.offeringCount > 0 && ` · ${unit.offeringCount} subject${unit.offeringCount === 1 ? "" : "s"}`}
            {unit.locked && " · kept as history"}
          </p>
          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setEditing(true)} aria-label={`Edit ${unit.name}`}>
              Edit
            </Button>
            <Button
              variant="secondary"
              disabled={busy !== null}
              onClick={() => run("status", url, { method: "PATCH", json: { status: unit.status === "ACTIVE" ? "ARCHIVED" : "ACTIVE" } })}
              aria-label={`${unit.status === "ACTIVE" ? "Archive" : "Restore"} ${unit.name}`}
            >
              {unit.status === "ACTIVE" ? "Archive" : "Restore"}
            </Button>
            <Button variant="secondary" disabled={busy !== null} onClick={() => run("delete", url, { method: "DELETE" })} aria-label={`Delete ${unit.name}`}>
              Delete
            </Button>
          </div>
        )}
      </li>
    );
  }
  return (
    <li className="px-4 py-3">
      <form
        noValidate
        aria-label={`Edit ${unit.name}`}
        className="flex flex-col gap-3"
        onSubmit={async (event) => {
          event.preventDefault();
          const result = await run("save", url, { method: "PATCH", json: { name: name.trim(), code: code.trim(), parentIds: parents, expectedUpdatedAt: unit.updatedAt } });
          if (result.ok) setEditing(false);
        }}
      >
        {error && <Alert tone="error">{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField id={`en-${unit.id}`} label="Name" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
          <TextField id={`ec-${unit.id}`} label="Code" value={code} onChange={(e) => setCode(e.target.value)} error={fields.code} />
        </div>
        <ParentPicker available={parentsAvailable} kinds={kinds} chosen={parents} onChange={setParents} />
        {fields.parentIds && <p className="text-sm text-red-600">{fields.parentIds}</p>}
        <div className="flex gap-2">
          <Button type="submit" disabled={busy !== null}>
            {busy ? "Saving…" : "Save"}
          </Button>
          <Button type="button" variant="secondary" onClick={() => (clear(), setEditing(false))}>
            Cancel
          </Button>
        </div>
      </form>
    </li>
  );
}
