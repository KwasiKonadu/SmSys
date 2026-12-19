"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField, TextAreaField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";
import type { StaffDepartment, StaffDepartments, StaffDesignation } from "@/lib/types";

type Person = { id: string; name: string };

/** The school's own departments and designations. Nothing is built in and there is no hierarchy. */
export function DepartmentsManager({ schoolId, data, people, canManage }: { schoolId: string; data: StaffDepartments; people: Person[]; canManage: boolean }) {
  return (
    <div className="flex flex-col gap-6">
      <Section title="Departments" description="Groupings of staff the school chooses, such as Science, Administration or Sports. A person may belong to several.">
        <div className="flex flex-col gap-4">
          {data.departments.length === 0 ? (
            <p className="text-sm text-foreground/70">No departments yet.</p>
          ) : (
            <ul className="divide-y divide-foreground/10 rounded-md border border-foreground/15" aria-label="Departments">
              {data.departments.map((d) => (
                <DepartmentRow key={`${d.id}-${d.updatedAt}`} schoolId={schoolId} department={d} people={people} canManage={canManage} />
              ))}
            </ul>
          )}
          {canManage && <DepartmentForm schoolId={schoolId} people={people} />}
        </div>
      </Section>
      <Section title="Designations" description="Job titles the school uses, such as Head of Science or Bursar. A designation is not a permission and does not give anyone access.">
        <div className="flex flex-col gap-4">
          {data.designations.length === 0 ? (
            <p className="text-sm text-foreground/70">No designations yet.</p>
          ) : (
            <ul className="divide-y divide-foreground/10 rounded-md border border-foreground/15" aria-label="Designations">
              {data.designations.map((d) => (
                <DesignationRow key={`${d.id}-${d.updatedAt}`} schoolId={schoolId} designation={d} canManage={canManage} />
              ))}
            </ul>
          )}
          {canManage && <DesignationForm schoolId={schoolId} />}
        </div>
      </Section>
    </div>
  );
}

function DepartmentRow({ schoolId, department, people, canManage }: { schoolId: string; department: StaffDepartment; people: Person[]; canManage: boolean }) {
  const { run, busy, error, fields } = useMutation();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(department.name);
  const [description, setDescription] = useState(department.description ?? "");
  const [headId, setHeadId] = useState(department.head?.id ?? "");
  const [status, setStatus] = useState<string>(department.status);
  const path = `/schools/${schoolId}/staff-departments/${department.id}`;

  return (
    <li className="flex flex-col gap-3 px-3 py-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-medium">
            <Link className="underline" href={`/${schoolId}/departments/${department.id}`}>
              {department.name}
            </Link>{" "}
            {department.status === "INACTIVE" && <Badge tone="warn">Inactive</Badge>}
          </p>
          <p className="text-foreground/70">
            {department.memberCount} member(s){department.head ? ` · Head: ${department.head.name}` : ""}
            {department.description ? ` · ${department.description}` : ""}
          </p>
        </div>
        {canManage && !editing && (
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setEditing(true)} aria-label={`Edit ${department.name}`}>
              Edit
            </Button>
            <Button variant="secondary" disabled={busy !== null} aria-label={`Delete ${department.name}`} onClick={() => run("delete", path, { method: "DELETE" })}>
              Delete
            </Button>
          </div>
        )}
      </div>
      {error && !editing && <Alert tone="error">{error}</Alert>}
      {editing && (
        <form
          noValidate
          aria-label={`Edit ${department.name}`}
          className="flex flex-col gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            const result = await run("save", path, { method: "PATCH", json: { name: name.trim(), description: description.trim() || null, headStaffId: headId || null, status, expectedUpdatedAt: department.updatedAt } });
            if (result.ok) setEditing(false);
          }}
        >
          {error && <Alert tone="error">{error}</Alert>}
          <TextField id={`dept-name-${department.id}`} label="Name" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
          <TextAreaField id={`dept-desc-${department.id}`} label="Description" value={description} onChange={(e) => setDescription(e.target.value)} error={fields.description} />
          <SelectField id={`dept-head-${department.id}`} label="Head" value={headId} onChange={(e) => setHeadId(e.target.value)} options={Object.fromEntries(people.map((p) => [p.id, p.name]))} placeholder="No head" error={fields.headStaffId} />
          <SelectField id={`dept-status-${department.id}`} label="Status" value={status} onChange={(e) => setStatus(e.target.value)} options={{ ACTIVE: "Active", INACTIVE: "Inactive" }} />
          <div className="flex gap-2">
            <Button type="submit" disabled={busy !== null}>
              Save
            </Button>
            <Button type="button" variant="secondary" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </li>
  );
}

function DepartmentForm({ schoolId, people }: { schoolId: string; people: Person[] }) {
  const { run, busy, error, fields } = useMutation();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [headId, setHeadId] = useState("");
  return (
    <form
      noValidate
      aria-label="Add a department"
      className="flex flex-col gap-3 rounded-md border border-foreground/15 p-4"
      onSubmit={async (event) => {
        event.preventDefault();
        const result = await run("add", `/schools/${schoolId}/staff-departments`, { json: { name: name.trim(), description: description.trim() || undefined, headStaffId: headId || undefined } });
        if (result.ok) {
          setName("");
          setDescription("");
          setHeadId("");
        }
      }}
    >
      <h3 className="font-medium">Add a department</h3>
      {error && <Alert tone="error">{error}</Alert>}
      <TextField id="department-name" label="Department name" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
      <TextAreaField id="department-description" label="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} error={fields.description} />
      <SelectField id="department-head" label="Head (optional)" value={headId} onChange={(e) => setHeadId(e.target.value)} options={Object.fromEntries(people.map((p) => [p.id, p.name]))} placeholder="No head" error={fields.headStaffId} />
      <div>
        <Button type="submit" disabled={busy !== null}>
          {busy ? "Adding…" : "Add department"}
        </Button>
      </div>
    </form>
  );
}

function DesignationRow({ schoolId, designation, canManage }: { schoolId: string; designation: StaffDesignation; canManage: boolean }) {
  const { run, busy, error } = useMutation();
  const path = `/schools/${schoolId}/staff-designations/${designation.id}`;
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
      <div>
        <p className="font-medium">
          {designation.name} {designation.status === "INACTIVE" && <Badge tone="warn">Inactive</Badge>}
        </p>
        <p className="text-foreground/70">{designation.staffCount} staff</p>
        {error && <p className="text-red-600">{error}</p>}
      </div>
      {canManage && (
        <div className="flex gap-2">
          <Button variant="secondary" disabled={busy !== null} onClick={() => run("toggle", path, { method: "PATCH", json: { status: designation.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" } })}>
            {designation.status === "ACTIVE" ? "Make inactive" : "Make active"}
          </Button>
          <Button variant="secondary" disabled={busy !== null} aria-label={`Delete designation ${designation.name}`} onClick={() => run("delete", path, { method: "DELETE" })}>
            Delete
          </Button>
        </div>
      )}
    </li>
  );
}

function DesignationForm({ schoolId }: { schoolId: string }) {
  const { run, busy, error, fields } = useMutation();
  const [name, setName] = useState("");
  return (
    <form
      noValidate
      aria-label="Add a designation"
      className="flex items-end gap-2"
      onSubmit={async (event) => {
        event.preventDefault();
        const result = await run("add", `/schools/${schoolId}/staff-designations`, { json: { name: name.trim() } });
        if (result.ok) setName("");
      }}
    >
      <div className="flex flex-col gap-2">
        {error && <Alert tone="error">{error}</Alert>}
        <TextField id="designation-name" label="New designation" value={name} onChange={(e) => setName(e.target.value)} error={fields.name} />
      </div>
      <Button type="submit" disabled={busy !== null} className="mb-px">
        Add designation
      </Button>
    </form>
  );
}

/** Members of one department, with adding and removing. */
export function DepartmentMembers({ schoolId, department, members, candidates, canManage }: { schoolId: string; department: { id: string; name: string; status: string; head: Person | null }; members: (Person & { staffType: string; staffNumber: string | null })[]; candidates: Person[]; canManage: boolean }) {
  const { run, busy, error } = useMutation();
  const [staffId, setStaffId] = useState("");
  const base = `/schools/${schoolId}/staff-departments/${department.id}/members`;
  const available = candidates.filter((c) => !members.some((m) => m.id === c.id));
  return (
    <Section title="Members">
      <div className="flex flex-col gap-4">
        {error && <Alert tone="error">{error}</Alert>}
        {members.length === 0 ? (
          <p className="text-sm text-foreground/70">No members yet.</p>
        ) : (
          <ul aria-label="Members" className="divide-y divide-foreground/10 rounded-md border border-foreground/15">
            {members.map((m) => (
              <li key={m.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                <span>
                  <Link className="underline" href={`/${schoolId}/staff/${m.id}`}>
                    {m.name}
                  </Link>
                  {department.head?.id === m.id && <span className="text-foreground/70"> · Head</span>}
                </span>
                {canManage && (
                  <Button variant="secondary" disabled={busy !== null} aria-label={`Remove ${m.name}`} onClick={() => run("remove", `${base}/${m.id}`, { method: "DELETE" })}>
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {canManage && department.status === "ACTIVE" && (
          <form
            noValidate
            aria-label="Add a member"
            className="flex flex-wrap items-end gap-3"
            onSubmit={async (event) => {
              event.preventDefault();
              const result = await run("add", base, { json: { staffId } });
              if (result.ok) setStaffId("");
            }}
          >
            <SelectField id="member-staff" label="Add a member of staff" value={staffId} onChange={(e) => setStaffId(e.target.value)} options={Object.fromEntries(available.map((p) => [p.id, p.name]))} placeholder="Choose…" />
            <Button type="submit" disabled={!staffId || busy !== null} className="mb-px">
              Add member
            </Button>
          </form>
        )}
      </div>
    </Section>
  );
}
