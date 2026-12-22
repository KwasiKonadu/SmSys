"use client";

import { X } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField, TextAreaField } from "@/components/ui/fields";
import { Popup } from "@/components/ui/popup";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import type { TeachingChoice } from "@/lib/teaching-for";
import type { Structure, Subject, Subjects } from "@/lib/types";
import { useMutation } from "./use-mutation";

const cell = "px-3 py-2";
const th = "px-3 py-2 font-medium";

/** Subjects, the categories the school groups them in, and where each subject is taught. Every form opens in a pop-up. */
export function SubjectsEditor({ schoolId, data, structure, teaching, canManage }: { schoolId: string; data: Subjects; structure: Structure; teaching: TeachingChoice | null; canManage: boolean }) {
  return (
    <div className="flex flex-col gap-6">
      <Section
        title="Categories"
        description="Optional groupings the school chooses, such as Sciences or Languages."
        actions={
          canManage && (
            <Popup trigger="Add category" title="Add a category">
              {(close) => <CategoryForm schoolId={schoolId} onDone={close} />}
            </Popup>
          )
        }
      >
        <Categories schoolId={schoolId} categories={data.categories} canManage={canManage} />
      </Section>

      <Section
        title="Subjects"
        actions={
          canManage && (
            <Popup trigger="Add subject" title="Add a subject">
              {(close) => <SubjectForm schoolId={schoolId} categories={data.categories} onDone={close} />}
            </Popup>
          )
        }
      >
        {data.subjects.length === 0 ? (
          <p className="text-sm text-muted-foreground">No subjects yet.</p>
        ) : (
          <div className="table-card">
            <table aria-label="Subjects" className="w-full text-left text-sm">
              <thead>
                <tr>
                  <th className={th}>Subject</th>
                  <th className={th}>Code</th>
                  <th className={th}>Category</th>
                  <th className={th}>Taught in</th>
                  {canManage && <th className={`${th} text-right`}>Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.subjects.map((subject) => (
                  <SubjectRow key={subject.id} schoolId={schoolId} subject={subject} data={data} structure={structure} teaching={teaching} canManage={canManage} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}

function Categories({ schoolId, categories, canManage }: { schoolId: string; categories: Subjects["categories"]; canManage: boolean }) {
  const { run, busy, error } = useMutation();
  if (categories.length === 0) return <p className="text-sm text-muted-foreground">No categories yet.</p>;
  return (
    <div className="flex flex-col gap-3">
      {error && <Alert tone="error">{error}</Alert>}
      <div className="table-card">
        <table aria-label="Categories" className="w-full text-left text-sm">
          <thead>
            <tr>
              <th className={th}>Category</th>
              <th className={th}>Subjects</th>
              {canManage && <th className={`${th} text-right`}>Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {categories.map((c) => (
              <tr key={c.id}>
                <td className={`${cell} font-medium`}>{c.name}</td>
                <td className={cell}>{c.subjectCount}</td>
                {canManage && (
                  <td className={`${cell} text-right`}>
                    {c.subjectCount === 0 && (
                      <Button variant="secondary" className="h-8 px-3" disabled={busy !== null} aria-label={`Delete category ${c.name}`} onClick={() => run("delete", `/schools/${schoolId}/subject-categories/${c.id}`, { method: "DELETE" })}>
                        Delete
                      </Button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CategoryForm({ schoolId, onDone }: { schoolId: string; onDone: () => void }) {
  const { run, busy, error, fields } = useMutation();
  const [name, setName] = useState("");
  return (
    <form
      noValidate
      aria-label="Add a category"
      className="flex flex-col gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        const result = await run("add", `/schools/${schoolId}/subject-categories`, { json: { name: name.trim() } });
        if (result.ok) onDone();
      }}
    >
      {error && <Alert tone="error">{error}</Alert>}
      <TextField id="category-name" label="New category" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
      <div className="flex justify-end">
        <Button type="submit" disabled={busy !== null}>
          {busy ? "Saving…" : "Save category"}
        </Button>
      </div>
    </form>
  );
}

/** Adds a subject, or changes one; a changed subject can also be made inactive or deleted from here. */
function SubjectForm({ schoolId, categories, subject, onDone }: { schoolId: string; categories: Subjects["categories"]; subject?: Subject; onDone: () => void }) {
  const { run, busy, error, fields } = useMutation();
  const [name, setName] = useState(subject?.name ?? "");
  const [code, setCode] = useState(subject?.code ?? "");
  const [categoryId, setCategoryId] = useState(subject?.categoryId ?? "");
  const [description, setDescription] = useState(subject?.description ?? "");
  const url = subject ? `/schools/${schoolId}/subjects/${subject.id}` : "";
  const key = subject?.id ?? "new";

  return (
    <form
      noValidate
      aria-label={subject ? `Edit ${subject.name}` : "New subject"}
      className="flex flex-col gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        const body = { name: name.trim(), code: code.trim(), description: description.trim(), categoryId: categoryId || null };
        const result = subject
          ? await run("save", url, { method: "PATCH", json: { ...body, expectedUpdatedAt: subject.updatedAt } })
          : await run("add", `/schools/${schoolId}/subjects`, { json: body });
        if (result.ok) onDone();
      }}
    >
      {error && <Alert tone="error">{error}</Alert>}
      <TextField id={`subject-name-${key}`} label="Subject name" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
      <TextField id={`subject-code-${key}`} label="Code (optional)" value={code} onChange={(e) => setCode(e.target.value)} error={fields.code} />
      <SelectField id={`subject-category-${key}`} label="Category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} options={Object.fromEntries(categories.map((c) => [c.id, c.name]))} placeholder="None" error={fields.categoryId} />
      <TextAreaField id={`subject-description-${key}`} label="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} error={fields.description} />
      <div className="flex flex-wrap justify-end gap-2">
        {subject && (
          <>
            <Button
              type="button"
              variant="secondary"
              disabled={busy !== null}
              onClick={async () => {
                const result = await run("delete", url, { method: "DELETE" });
                if (result.ok) onDone();
              }}
            >
              Delete
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={busy !== null}
              onClick={async () => {
                const result = await run("status", url, { method: "PATCH", json: { status: subject.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" } });
                if (result.ok) onDone();
              }}
            >
              {subject.status === "ACTIVE" ? "Make inactive" : "Make active"}
            </Button>
          </>
        )}
        <Button type="submit" disabled={busy !== null}>
          {busy === "save" || busy === "add" ? "Saving…" : "Save subject"}
        </Button>
      </div>
    </form>
  );
}

function SubjectRow({ schoolId, subject, data, structure, teaching, canManage }: { schoolId: string; subject: Subject; data: Subjects; structure: Structure; teaching: TeachingChoice | null; canManage: boolean }) {
  const category = data.categories.find((c) => c.id === subject.categoryId);
  const compulsory = subject.offerings.filter((o) => o.requirement === "COMPULSORY").length;
  const elective = subject.offerings.length - compulsory;
  return (
    <tr>
      <td className={`${cell} font-medium`}>
        {subject.name}
        {subject.status === "INACTIVE" && (
          <span className="ml-2">
            <Badge>Inactive</Badge>
          </span>
        )}
        {subject.description && <span className="block text-xs font-normal text-muted-foreground">{subject.description}</span>}
      </td>
      <td className={cell}>{subject.code ?? "—"}</td>
      <td className={cell}>{category?.name ?? "—"}</td>
      <td className={cell}>
        {subject.offerings.length === 0 ? (
          "Not offered anywhere yet"
        ) : (
          <>
            {subject.offerings.length} place{subject.offerings.length === 1 ? "" : "s"}
            <span className="block text-xs text-muted-foreground">
              {[compulsory > 0 && `${compulsory} compulsory`, elective > 0 && `${elective} elective`].filter(Boolean).join(" · ")}
            </span>
          </>
        )}
      </td>
      {canManage && (
        <td className={`${cell} text-right`}>
          <div className="flex justify-end gap-2">
            <Popup variant="secondary" small trigger="Where taught" label={`Where ${subject.name} is taught`} title={`Where ${subject.name} is taught`}>
              {() => <Places schoolId={schoolId} subject={subject} structure={structure} teaching={teaching} />}
            </Popup>
            <Popup variant="secondary" small trigger="Edit" label={`Edit ${subject.name}`} title={`Edit ${subject.name}`}>
              {(close) => <SubjectForm schoolId={schoolId} categories={data.categories} subject={subject} onDone={close} />}
            </Popup>
          </div>
        </td>
      )}
    </tr>
  );
}

const pill = "flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors has-[:checked]:border-primary has-[:checked]:bg-navy-50 has-[:checked]:text-navy-800 border-navy-200 hover:border-navy-300";

/** Where a subject is taught: the offerings it has, and a way to add it to more units. */
function Places({ schoolId, subject, structure, teaching }: { schoolId: string; subject: Subject; structure: Structure; teaching: TeachingChoice | null }) {
  const { run, busy, error } = useMutation();
  const [teacher, setTeacher] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [requirement, setRequirement] = useState("COMPULSORY");
  const offered = new Set(subject.offerings.map((o) => o.unitId));
  const years = new Map(structure.years.map((y) => [y.id, y]));
  const candidates = structure.units.filter((u) => u.status === "ACTIVE" && !u.locked && !offered.has(u.id));
  const kinds = [...structure.kinds].sort((a, b) => a.rank - b.rank);
  const toggle = (ids: string[], on: boolean) => setChosen((now) => (on ? [...new Set([...now, ...ids])] : now.filter((id) => !ids.includes(id))));

  return (
    <div className="flex flex-col gap-6">
      {error && <Alert tone="error">{error}</Alert>}
      {subject.status === "INACTIVE" && <Alert tone="warn">This subject is inactive. Make it active before offering it somewhere new.</Alert>}

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">Taught in {subject.offerings.length > 0 && <span className="font-normal text-muted-foreground">({subject.offerings.length})</span>}</h3>
        {subject.offerings.length === 0 ? (
          <p className="rounded-lg border border-dashed border-navy-200 px-3 py-4 text-center text-sm text-muted-foreground">Nowhere yet.</p>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-navy-200" aria-label={`Where ${subject.name} is taught`}>
            {subject.offerings.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">{o.unitName}</p>
                  <p className="text-xs text-muted-foreground">
                    {o.kindName}
                    {o.academicYear ? ` · ${o.academicYear}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={o.requirement === "COMPULSORY" ? "info" : "neutral"}>{o.requirement === "COMPULSORY" ? "Compulsory" : "Elective"}</Badge>
                  {!o.locked && (
                    <>
                      <Button
                        variant="secondary"
                        className="h-7 px-2.5 text-xs"
                        disabled={busy !== null}
                        onClick={() => run("toggle", `/schools/${schoolId}/subject-offerings/${o.id}`, { method: "PATCH", json: { requirement: o.requirement === "COMPULSORY" ? "ELECTIVE" : "COMPULSORY" } })}
                      >
                        Make {o.requirement === "COMPULSORY" ? "elective" : "compulsory"}
                      </Button>
                      <button
                        type="button"
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                        disabled={busy !== null}
                        aria-label={`Stop teaching ${subject.name} in ${o.unitName}`}
                        title="Stop teaching here"
                        onClick={() => run("remove", `/schools/${schoolId}/subject-offerings/${o.id}`, { method: "DELETE" })}
                      >
                        <X aria-hidden className="h-4 w-4" />
                      </button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {subject.status === "ACTIVE" && (
        <section className="flex flex-col gap-4 border-t border-navy-200 pt-4">
          <h3 className="text-sm font-semibold">Add to</h3>
          {candidates.length === 0 ? (
            <p className="text-sm text-muted-foreground">{structure.units.length === 0 ? "Define the academic structure first." : "It is offered in every available place."}</p>
          ) : (
            <>
              {kinds.map((kind) => {
                const units = candidates.filter((u) => u.kindId === kind.id);
                if (units.length === 0) return null;
                const all = units.every((u) => chosen.includes(u.id));
                return (
                  <fieldset key={kind.id} className="flex flex-col gap-2">
                    <legend className="mb-1 flex w-full items-center justify-between text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      {kind.pluralName}
                      <button type="button" className="link text-xs font-medium normal-case tracking-normal" onClick={() => toggle(units.map((u) => u.id), !all)}>
                        {all ? "Clear" : "Select all"}
                      </button>
                    </legend>
                    <div className="flex flex-wrap gap-2">
                      {units.map((u) => (
                        <label key={u.id} className={pill}>
                          <input type="checkbox" checked={chosen.includes(u.id)} onChange={(e) => toggle([u.id], e.target.checked)} />
                          {u.name}
                          {u.academicYearId && <span className="text-xs text-muted-foreground">{years.get(u.academicYearId)?.name}</span>}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                );
              })}

              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">As</legend>
                <div className="flex gap-2">
                  {[
                    ["COMPULSORY", "Compulsory"],
                    ["ELECTIVE", "Elective"],
                  ].map(([value, label]) => (
                    <label key={value} className={pill}>
                      <input type="radio" name={`req-${subject.id}`} checked={requirement === value} onChange={() => setRequirement(value)} />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>

              {teaching && (
                <SelectField
                  id={`teacher-${subject.id}`}
                  label="Teacher (optional)"
                  value={teacher}
                  onChange={(e) => setTeacher(e.target.value)}
                  options={Object.fromEntries(teaching.teachers.map((t) => [t.id, t.name]))}
                  placeholder="No teacher yet"
                  hint="Teaches this subject in every class chosen above. Different teachers can be set later under Teaching."
                />
              )}
              <Button
                disabled={busy !== null || chosen.length === 0}
                onClick={async () => {
                  const result = await run<{ offerings: { id: string; unitId: string }[] }>("add", `/schools/${schoolId}/subjects/${subject.id}/offerings`, { json: { unitIds: chosen, requirement } });
                  if (!result.ok) return;
                  if (teacher && teaching) {
                    // A class that belongs to one year is taught in that year; the others in the year in use.
                    const byYear = new Map<string, string[]>();
                    for (const o of result.data.offerings.filter((x) => chosen.includes(x.unitId))) {
                      const year = structure.units.find((u) => u.id === o.unitId)?.academicYearId ?? teaching.yearId;
                      byYear.set(year, [...(byYear.get(year) ?? []), o.id]);
                    }
                    for (const [academicYearId, offeringIds] of byYear) await run("teach", `/schools/${schoolId}/teaching-assignments`, { json: { staffId: teacher, academicYearId, offeringIds } });
                  }
                  setChosen([]);
                  setTeacher("");
                }}
              >
                {busy === "add" ? "Adding…" : chosen.length > 0 ? `Offer here (${chosen.length})` : "Offer here"}
              </Button>
            </>
          )}
        </section>
      )}
    </div>
  );
}
