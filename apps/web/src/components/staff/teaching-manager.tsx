"use client";

import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Popup } from "@/components/ui/popup";
import { SidePanel } from "@/components/ui/side-panel";
import { Alert } from "@/components/ui/section";
import type { Teacher, TeachingView } from "@/lib/types";

export type Teachers = { id: string; name: string }[];
interface Common { schoolId: string; view: TeachingView; teachers: Teachers; canManage: boolean }

const frozen = (view: TeachingView) => view.year.status === "COMPLETED" || view.year.status === "ARCHIVED";
const names = (list: Teacher[]) => list.filter((t) => t.open).map((t) => t.name);
const covered = (list: { teachers: Teacher[] }[]) => list.filter((p) => p.teachers.some((t) => t.open)).length;
const Coverage = ({ done, of }: { done: number; of: number }) => (of === 0 ? <span className="text-muted-foreground">—</span> : done === of ? <Badge tone="good">All {of}</Badge> : <Badge tone="warn">{done} of {of}</Badge>);

/** The classes of the year and their class teachers. A class teacher is added from the row, and ended there. */
export function ClassesTable({ schoolId, view, teachers, canManage }: Common) {
  const edit = canManage && !frozen(view);
  return (
    <div className="flex flex-col gap-3">
      {frozen(view) && <Alert tone="info">{view.year.name} is {view.year.status.toLowerCase()}. Its teaching is history and can be reviewed but not changed.</Alert>}
      {view.units.length === 0 ? <p className="text-sm text-muted-foreground">Nothing to show for this year.</p> : (
        <div className="table-card">
          <table aria-label="Classes" className="w-full text-left text-sm">
            <thead><tr><th>Class</th><th>Class teacher</th><th>Courses with a teacher</th>{edit && <th><span className="sr-only">Actions</span></th>}</tr></thead>
            <tbody>
              {view.units.map((u) => (
                <tr key={u.unitId}>
                  <td className="font-medium">{u.name}</td>
                  <td><TeacherNames schoolId={schoolId} teachers={u.classTeachers} what={`class teacher of ${u.name}`} edit={edit} empty="None yet" /></td>
                  <td><Coverage done={covered(u.offerings)} of={u.offerings.length} /></td>
                  {edit && (
                    <td className="text-right">
                      <Popup small variant="secondary" trigger="Add class teacher" label={`Add a class teacher: ${u.name}`} title="Add a class teacher" description={u.name}>
                        {(close) => <AddTeacher schoolId={schoolId} yearId={view.year.id} teachers={teachers} add={{ unitIds: [u.unitId] }} done={close} />}
                      </Popup>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * The courses of the year. A row opens a panel with every class that has the course and the teachers of each,
 * where they are added and ended.
 */
export function CoursesTable({ schoolId, view, teachers, canManage }: Common) {
  const edit = canManage && !frozen(view);
  const open = (e: React.MouseEvent<HTMLTableRowElement>) => {
    if ((e.target as Element).closest("a, button, input, select, dialog") || window.getSelection()?.toString()) return;
    e.currentTarget.querySelector<HTMLButtonElement>("[data-panel-trigger]")?.click();
  };
  return (
    <div className="flex flex-col gap-3">
      {frozen(view) && <Alert tone="info">{view.year.name} is {view.year.status.toLowerCase()}. Its teaching is history and can be reviewed but not changed.</Alert>}
      {view.subjects.length === 0 ? <p className="text-sm text-muted-foreground">No courses are offered in this year.</p> : (
        <div className="table-card">
          <table aria-label="Courses" className="w-full text-left text-sm">
            <thead><tr><th>Course</th><th>Classes</th><th>Teachers</th><th>Classes with a teacher</th><th><span className="sr-only">Open</span></th></tr></thead>
            <tbody>
              {view.subjects.map((s) => {
                const who = [...new Set(s.offerings.flatMap((o) => names(o.teachers)))];
                return (
                  <tr key={s.subjectId} className="cursor-pointer" onClick={open}>
                    <td className="font-medium">{s.name}{s.code && <span className="font-normal text-muted-foreground"> ({s.code})</span>}</td>
                    <td>{s.offerings.length}</td>
                    <td>{who.length ? who.join(", ") : <span className="text-muted-foreground">None yet</span>}</td>
                    <td><Coverage done={covered(s.offerings)} of={s.offerings.length} /></td>
                    <td className="text-right">
                      <SidePanel trigger="Teachers" title={s.name} description={`Where it is taught in ${view.year.name}, and by whom.`}>
                        {() => (
                          <div className="flex flex-col gap-3 pb-6">
                            {s.offerings.length === 0 && <p className="text-sm text-muted-foreground">Not taught in any class this year.</p>}
                            {s.offerings.map((o) => (
                              <div key={o.offeringId} className="panel flex flex-col gap-2 p-3 text-sm">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-medium">{o.unitName}</span>
                                  {edit && (
                                    <Popup small variant="secondary" trigger="Add teacher" label={`Add a teacher: ${s.name} in ${o.unitName}`} title="Add a teacher" description={`${s.name} in ${o.unitName}`}>
                                      {(close) => <AddTeacher schoolId={schoolId} yearId={view.year.id} teachers={teachers} add={{ offeringIds: [o.offeringId] }} done={close} />}
                                    </Popup>
                                  )}
                                </div>
                                <TeacherNames schoolId={schoolId} teachers={o.teachers} what={`${s.name} in ${o.unitName}`} edit={edit} empty="No teacher yet" />
                              </div>
                            ))}
                          </div>
                        )}
                      </SidePanel>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function TeacherNames({ schoolId, teachers, what, edit, empty }: { schoolId: string; teachers: Teacher[]; what: string; edit: boolean; empty: string }) {
  const { run, busy, error } = useMutation();
  if (teachers.length === 0) return <span className="text-muted-foreground">{empty}</span>;
  return (
    <span className="flex flex-col gap-1">
      {error && <span className="text-destructive">{error}</span>}
      {teachers.map((t) => (
        <span key={t.assignmentId} className="flex flex-wrap items-center gap-2">
          {t.name}
          {!t.open && <Badge>Ended</Badge>}
          {t.open && edit && (
            <button className="link text-xs disabled:opacity-50" disabled={busy !== null} aria-label={`End ${t.name} ${what}`} onClick={() => run("end", `/schools/${schoolId}/teaching-assignments/${t.assignmentId}/end`, { json: {} })}>End</button>
          )}
        </span>
      ))}
    </span>
  );
}

/** Choose a teacher for a class or a course in a class; made afresh each time the pop-up opens. */
export function AddTeacher({ schoolId, yearId, teachers, add, done }: { schoolId: string; yearId: string; teachers: Teachers; add: { unitIds?: string[]; offeringIds?: string[] }; done: () => void }) {
  const { run, busy, error, fields } = useMutation();
  const [staffId, setStaffId] = useState("");
  return (
    <form noValidate aria-label="Add a teacher" className="flex flex-col gap-3" onSubmit={async (e) => {
      e.preventDefault();
      const r = await run("add", `/schools/${schoolId}/teaching-assignments`, { json: { staffId, academicYearId: yearId, unitIds: [], offeringIds: [], ...add } });
      if (r.ok) done();
    }}>
      {error && <Alert tone="error">{error}</Alert>}
      <SelectField id="add-teacher" label="Teacher" value={staffId} onChange={(e) => setStaffId(e.target.value)} options={Object.fromEntries(teachers.map((t) => [t.id, t.name]))} placeholder={teachers.length ? "Choose a teacher…" : "No teaching staff yet"} error={fields.staffId} />
      <div><Button type="submit" disabled={busy !== null || !staffId}>{busy === "add" ? "Adding…" : "Add"}</Button></div>
    </form>
  );
}

/** Every teacher with what they teach this year. A row opens a panel with their classes and courses, to add to and end. */
export function TeachersTable({ schoolId, view, teachers, canManage }: Common) {
  const edit = canManage && !frozen(view);
  const open = (e: React.MouseEvent<HTMLTableRowElement>) => {
    if ((e.target as Element).closest("a, button, input, select, dialog") || window.getSelection()?.toString()) return;
    e.currentTarget.querySelector<HTMLButtonElement>("[data-panel-trigger]")?.click();
  };
  const people = teachers.map((t) => {
    const classes = view.units.flatMap((u) => u.classTeachers.filter((c) => c.staffId === t.id).map((c) => ({ ...c, unitId: u.unitId, unitName: u.name })));
    const courses = view.units.flatMap((u) => u.offerings.flatMap((o) => o.teachers.filter((c) => c.staffId === t.id).map((c) => ({ ...c, offeringId: o.offeringId, label: `${o.subject.name} in ${u.name}`, subject: o.subject.name }))));
    return { ...t, classes, courses };
  });
  const everyCourse = view.units.flatMap((u) => u.offerings.map((o) => ({ id: o.offeringId, label: `${o.subject.name} in ${u.name}` })));
  return (
    <div className="flex flex-col gap-3">
      {frozen(view) && <Alert tone="info">{view.year.name} is {view.year.status.toLowerCase()}. Its teaching is history and can be reviewed but not changed.</Alert>}
      {people.length === 0 ? <p className="text-sm text-muted-foreground">No teaching staff yet. Add them under Staff.</p> : (
        <div className="table-card">
          <table aria-label="Teachers" className="w-full text-left text-sm">
            <thead><tr><th>Teacher</th><th>Class teacher of</th><th>Courses</th><th><span className="sr-only">Open</span></th></tr></thead>
            <tbody>
              {people.map((t) => {
                const mine = (list: { open: boolean }[]) => list.filter((x) => x.open);
                const classes = mine(t.classes) as typeof t.classes;
                const courses = mine(t.courses) as typeof t.courses;
                const subjects = [...new Set(courses.map((c) => c.subject))];
                return (
                  <tr key={t.id} className="cursor-pointer" onClick={open}>
                    <td className="font-medium">{t.name}</td>
                    <td>{classes.length ? classes.map((c) => c.unitName).join(", ") : <span className="text-muted-foreground">—</span>}</td>
                    <td>{courses.length ? `${subjects.join(", ")} · ${courses.length} ${courses.length === 1 ? "class" : "classes"}` : <span className="text-muted-foreground">None yet</span>}</td>
                    <td className="text-right">
                      <SidePanel trigger="Teaching" title={t.name} description={`What they teach in ${view.year.name}.`}>
                        {() => (
                          <div className="flex flex-col gap-4 pb-6 text-sm">
                            <div className="panel flex flex-col gap-2 p-3">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-medium">Class teacher of</span>
                                {edit && (
                                  <Popup small variant="secondary" trigger="Add class" label={`Add a class: ${t.name}`} title="Add a class" description={t.name}>
                                    {(close) => <AddFor schoolId={schoolId} yearId={view.year.id} staffId={t.id} label="Class" options={view.units.map((u) => ({ id: u.unitId, label: u.name }))} kind="unitIds" done={close} />}
                                  </Popup>
                                )}
                              </div>
                              <Assigned schoolId={schoolId} list={t.classes.map((c) => ({ ...c, label: c.unitName }))} edit={edit} empty="No class yet" who={t.name} />
                            </div>
                            <div className="panel flex flex-col gap-2 p-3">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-medium">Courses</span>
                                {edit && (
                                  <Popup small variant="secondary" trigger="Add course" label={`Add a course: ${t.name}`} title="Add a course" description={t.name}>
                                    {(close) => <AddFor schoolId={schoolId} yearId={view.year.id} staffId={t.id} label="Course" options={everyCourse} kind="offeringIds" done={close} />}
                                  </Popup>
                                )}
                              </div>
                              <Assigned schoolId={schoolId} list={t.courses} edit={edit} empty="No course yet" who={t.name} />
                            </div>
                          </div>
                        )}
                      </SidePanel>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Assigned({ schoolId, list, edit, empty, who }: { schoolId: string; list: (Teacher & { label: string })[]; edit: boolean; empty: string; who: string }) {
  const { run, busy, error } = useMutation();
  if (list.length === 0) return <span className="text-muted-foreground">{empty}</span>;
  return (
    <ul className="flex flex-col gap-1">
      {error && <li className="text-destructive">{error}</li>}
      {list.map((c) => (
        <li key={c.assignmentId} className="flex flex-wrap items-center gap-2">
          {c.label}
          {!c.open && <Badge>Ended</Badge>}
          {c.open && edit && (
            <button className="link text-xs disabled:opacity-50" disabled={busy !== null} aria-label={`End ${who} ${c.label}`} onClick={() => run("end", `/schools/${schoolId}/teaching-assignments/${c.assignmentId}/end`, { json: {} })}>End</button>
          )}
        </li>
      ))}
    </ul>
  );
}

function AddFor({ schoolId, yearId, staffId, label, options, kind, done }: { schoolId: string; yearId: string; staffId: string; label: string; options: { id: string; label: string }[]; kind: "unitIds" | "offeringIds"; done: () => void }) {
  const { run, busy, error, fields } = useMutation();
  const [choice, setChoice] = useState("");
  return (
    <form noValidate aria-label={`Add a ${label.toLowerCase()}`} className="flex flex-col gap-3" onSubmit={async (e) => {
      e.preventDefault();
      const r = await run("add", `/schools/${schoolId}/teaching-assignments`, { json: { staffId, academicYearId: yearId, unitIds: [], offeringIds: [], [kind]: [choice] } });
      if (r.ok) done();
    }}>
      {error && <Alert tone="error">{error}</Alert>}
      <SelectField id={`add-${kind}`} label={label} value={choice} onChange={(e) => setChoice(e.target.value)} options={Object.fromEntries(options.map((o) => [o.id, o.label]))} placeholder={`Choose a ${label.toLowerCase()}…`} error={fields[kind]} />
      <div><Button type="submit" disabled={busy !== null || !choice}>{busy === "add" ? "Adding…" : "Add"}</Button></div>
    </form>
  );
}
