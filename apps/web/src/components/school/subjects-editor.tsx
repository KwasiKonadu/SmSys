"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField, TextAreaField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import type { Structure, Subject, Subjects } from "@/lib/types";
import { useMutation } from "./use-mutation";

/** Subjects, the categories the school groups them in, and where each subject is taught. */
export function SubjectsEditor({ schoolId, data, structure, canManage }: { schoolId: string; data: Subjects; structure: Structure; canManage: boolean }) {
  return (
    <div className="flex flex-col gap-6">
      <Section title="Categories" description="Optional groupings the school chooses, such as Sciences or Languages.">
        <Categories schoolId={schoolId} categories={data.categories} canManage={canManage} />
      </Section>
      <Section title="Subjects">
        <div className="flex flex-col gap-4">
          {data.subjects.length === 0 ? (
            <p className="text-sm text-foreground/70">No subjects yet.</p>
          ) : (
            <ul className="divide-y divide-foreground/10 rounded-md border border-foreground/15" aria-label="Subjects">
              {data.subjects.map((subject) => (
                <SubjectRow key={`${subject.id}-${subject.updatedAt}`} schoolId={schoolId} subject={subject} data={data} structure={structure} canManage={canManage} />
              ))}
            </ul>
          )}
          {canManage && <SubjectForm schoolId={schoolId} categories={data.categories} />}
        </div>
      </Section>
    </div>
  );
}

function Categories({ schoolId, categories, canManage }: { schoolId: string; categories: Subjects["categories"]; canManage: boolean }) {
  const { run, busy, error, fields } = useMutation();
  const [name, setName] = useState("");
  return (
    <div className="flex flex-col gap-3">
      {error && <Alert tone="error">{error}</Alert>}
      {categories.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Categories">
          {categories.map((c) => (
            <li key={c.id} className="flex items-center gap-2 rounded-full border border-foreground/20 px-3 py-1 text-sm">
              {c.name} <span className="text-foreground/60">({c.subjectCount})</span>
              {canManage && c.subjectCount === 0 && (
                <button className="text-foreground/60 hover:text-foreground" aria-label={`Delete category ${c.name}`} onClick={() => run("delete", `/schools/${schoolId}/subject-categories/${c.id}`, { method: "DELETE" })}>
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <form
          noValidate
          aria-label="Add a category"
          className="flex items-end gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            const result = await run("add", `/schools/${schoolId}/subject-categories`, { json: { name: name.trim() } });
            if (result.ok) setName("");
          }}
        >
          <TextField id="category-name" label="New category" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
          <Button type="submit" disabled={busy !== null} className="mb-px">
            {busy ? "Adding…" : "Add category"}
          </Button>
        </form>
      )}
    </div>
  );
}

function SubjectForm({ schoolId, categories }: { schoolId: string; categories: Subjects["categories"] }) {
  const { run, busy, error, fields } = useMutation();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [description, setDescription] = useState("");

  return (
    <form
      noValidate
      aria-label="New subject"
      className="flex flex-col gap-3 rounded-md border border-foreground/15 p-4"
      onSubmit={async (event) => {
        event.preventDefault();
        const result = await run("add", `/schools/${schoolId}/subjects`, {
          json: { name: name.trim(), code: code.trim(), description: description.trim(), categoryId: categoryId || null },
        });
        if (result.ok) {
      setName("");
      setCode("");
      setCategoryId("");
      setDescription("");
    }
      }}
    >
      <h3 className="font-medium">Add a subject</h3>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField id="subject-name" label="Subject name" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
        <TextField id="subject-code" label="Code (optional)" value={code} onChange={(e) => setCode(e.target.value)} error={fields.code} />
        <SelectField id="subject-category" label="Category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} options={Object.fromEntries(categories.map((c) => [c.id, c.name]))} placeholder="None" error={fields.categoryId} />
      </div>
      <TextAreaField id="subject-description" label="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} error={fields.description} />
      <div>
        <Button type="submit" disabled={busy !== null}>
          {busy ? "Adding…" : "Add subject"}
        </Button>
      </div>
    </form>
  );
}

function SubjectRow({ schoolId, subject, data, structure, canManage }: { schoolId: string; subject: Subject; data: Subjects; structure: Structure; canManage: boolean }) {
  const { run, busy, error, fields, clear } = useMutation();
  const [panel, setPanel] = useState<null | "edit" | "places">(null);
  const [name, setName] = useState(subject.name);
  const [code, setCode] = useState(subject.code ?? "");
  const [categoryId, setCategoryId] = useState(subject.categoryId ?? "");
  const [description, setDescription] = useState(subject.description ?? "");
  const url = `/schools/${schoolId}/subjects/${subject.id}`;
  const category = data.categories.find((c) => c.id === subject.categoryId);

  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-medium">
            {subject.name}
            {subject.code && <span className="ml-2 text-sm font-normal text-foreground/70">{subject.code}</span>}
            {subject.status === "INACTIVE" && (
              <span className="ml-2">
                <Badge>Inactive</Badge>
              </span>
            )}
          </p>
          <p className="text-sm text-foreground/70">
            {category ? `${category.name} · ` : ""}
            {subject.offerings.length === 0 ? "Not offered anywhere yet" : `Offered in ${subject.offerings.length} place${subject.offerings.length === 1 ? "" : "s"}`}
          </p>
          {subject.description && <p className="mt-1 text-sm">{subject.description}</p>}
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => (clear(), setPanel(panel === "places" ? null : "places"))} aria-label={`Where ${subject.name} is taught`}>
              Where taught
            </Button>
            <Button variant="secondary" onClick={() => (clear(), setPanel(panel === "edit" ? null : "edit"))} aria-label={`Edit ${subject.name}`}>
              Edit
            </Button>
          </div>
        )}
      </div>
      {error && panel === null && <p className="mt-2 text-sm text-red-600">{error}</p>}

      {panel === "edit" && (
        <form
          noValidate
          className="mt-3 flex flex-col gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            const result = await run("save", url, {
              method: "PATCH",
              json: { name: name.trim(), code: code.trim(), description: description.trim(), categoryId: categoryId || null, expectedUpdatedAt: subject.updatedAt },
            });
            if (result.ok) setPanel(null);
          }}
        >
          {error && <Alert tone="error">{error}</Alert>}
          <div className="grid gap-4 sm:grid-cols-3">
            <TextField id={`sn-${subject.id}`} label="Subject name" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
            <TextField id={`sc-${subject.id}`} label="Code" value={code} onChange={(e) => setCode(e.target.value)} error={fields.code} />
            <SelectField id={`sk-${subject.id}`} label="Category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} options={Object.fromEntries(data.categories.map((c) => [c.id, c.name]))} placeholder="None" />
          </div>
          <TextAreaField id={`sd-${subject.id}`} label="Description" value={description} onChange={(e) => setDescription(e.target.value)} error={fields.description} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy !== null}>
              {busy === "save" ? "Saving…" : "Save subject"}
            </Button>
            <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => run("status", url, { method: "PATCH", json: { status: subject.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" } })}>
              {subject.status === "ACTIVE" ? "Make inactive" : "Make active"}
            </Button>
            <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => run("delete", url, { method: "DELETE" })}>
              Delete
            </Button>
            <Button type="button" variant="secondary" onClick={() => setPanel(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}

      {panel === "places" && <Places schoolId={schoolId} subject={subject} structure={structure} />}
    </li>
  );
}

/** Where a subject is taught: the offerings it has, and a way to add it to more units. */
function Places({ schoolId, subject, structure }: { schoolId: string; subject: Subject; structure: Structure }) {
  const { run, busy, error } = useMutation();
  const [chosen, setChosen] = useState<string[]>([]);
  const [requirement, setRequirement] = useState("COMPULSORY");
  const offered = new Set(subject.offerings.map((o) => o.unitId));
  const years = new Map(structure.years.map((y) => [y.id, y]));
  const candidates = structure.units.filter((u) => u.status === "ACTIVE" && !u.locked && !offered.has(u.id));
  const kinds = [...structure.kinds].sort((a, b) => a.rank - b.rank);

  return (
    <div className="mt-3 flex flex-col gap-4 rounded-md bg-foreground/5 p-4">
      {error && <Alert tone="error">{error}</Alert>}
      {subject.status === "INACTIVE" && <Alert tone="warn">This subject is inactive. Make it active before offering it somewhere new.</Alert>}
      <div>
        <h3 className="text-sm font-medium">Taught in</h3>
        {subject.offerings.length === 0 ? (
          <p className="text-sm text-foreground/70">Nowhere yet.</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-1" aria-label={`Where ${subject.name} is taught`}>
            {subject.offerings.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span>
                  {o.unitName} <span className="text-foreground/60">({o.kindName}{o.academicYear ? `, ${o.academicYear}` : ""})</span>
                </span>
                <Badge tone={o.requirement === "COMPULSORY" ? "info" : "neutral"}>{o.requirement === "COMPULSORY" ? "Compulsory" : "Elective"}</Badge>
                {!o.locked && (
                  <>
                    <button className="underline" disabled={busy !== null} onClick={() => run("toggle", `/schools/${schoolId}/subject-offerings/${o.id}`, { method: "PATCH", json: { requirement: o.requirement === "COMPULSORY" ? "ELECTIVE" : "COMPULSORY" } })}>
                      Make {o.requirement === "COMPULSORY" ? "elective" : "compulsory"}
                    </button>
                    <button className="underline" disabled={busy !== null} aria-label={`Stop teaching ${subject.name} in ${o.unitName}`} onClick={() => run("remove", `/schools/${schoolId}/subject-offerings/${o.id}`, { method: "DELETE" })}>
                      Remove
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {subject.status === "ACTIVE" && (
        <div className="flex flex-col gap-3">
          <h3 className="text-sm font-medium">Add to</h3>
          {candidates.length === 0 ? (
            <p className="text-sm text-foreground/70">
              {structure.units.length === 0 ? "Define the academic structure first." : "It is offered in every available place."}
            </p>
          ) : (
            <>
              {kinds.map((kind) => {
                const units = candidates.filter((u) => u.kindId === kind.id);
                if (units.length === 0) return null;
                return (
                  <fieldset key={kind.id} className="flex flex-col gap-1">
                    <legend className="text-sm text-foreground/70">{kind.pluralName}</legend>
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                      {units.map((u) => (
                        <label key={u.id} className="flex items-center gap-1.5 text-sm">
                          <input type="checkbox" checked={chosen.includes(u.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, u.id] : chosen.filter((id) => id !== u.id))} />
                          {u.name}
                          {u.academicYearId && <span className="text-foreground/60">({years.get(u.academicYearId)?.name})</span>}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                );
              })}
              <div className="flex flex-wrap items-end gap-3">
                <SelectField id={`req-${subject.id}`} label="As" value={requirement} onChange={(e) => setRequirement(e.target.value)} options={{ COMPULSORY: "Compulsory", ELECTIVE: "Elective" }} placeholder="Choose…" />
                <Button
                  disabled={busy !== null || chosen.length === 0}
                  onClick={async () => {
                    const result = await run("add", `/schools/${schoolId}/subjects/${subject.id}/offerings`, { json: { unitIds: chosen, requirement } });
                    if (result.ok) setChosen([]);
                  }}
                >
                  {busy === "add" ? "Adding…" : "Offer here"}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
