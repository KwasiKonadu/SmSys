"use client";

import { Plus } from "lucide-react";
import { useState } from "react";
import { useCsrfToken } from "@/components/csrf-context";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { PanelFooter, SidePanel } from "@/components/ui/side-panel";
import { TextField } from "@/components/ui/text-field";
import { api } from "@/lib/api-client";
import { dateOnly, RELATIONSHIP_TYPE, RESPONSIBILITIES } from "@/lib/labels";
import type { GuardianSearchResult, StudentGuardian } from "@/lib/types";

type Flags = Record<(typeof RESPONSIBILITIES)[number][0], boolean>;
const NO_FLAGS: Flags = { isPrimaryContact: false, isEmergencyContact: false, hasFinancialResponsibility: false, canCollectStudent: false, hasEducationalResponsibility: false };

/**
 * A student's guardians. Each is a person (stored once, so siblings share them)
 * with a relationship of its own: who is the primary contact, who pays, who may
 * collect the student. Ending a relationship keeps it on record.
 */
export function GuardiansPanel({ schoolId, studentId, guardians, ended, canManage }: { schoolId: string; studentId: string; guardians: StudentGuardian[]; ended: StudentGuardian[]; canManage: boolean }) {
  const { run, busy, error } = useMutation();
  const base = `/schools/${schoolId}/students/${studentId}/guardians`;

  return (
    <div className="flex flex-col gap-4">
      {error && <Alert tone="error">{error}</Alert>}
      <Section
        title="Guardians and contacts"
        description="People connected to this student."
        actions={
          canManage && (
            <SidePanel title="Add a guardian" description="One guardian can be linked to several students, such as siblings, without being entered twice." trigger={<><Plus aria-hidden className="h-4 w-4" />Add guardian</>}>
              {(close) => <GuardianForm schoolId={schoolId} base={base} onDone={close} />}
            </SidePanel>
          )
        }
      >
        <div className="flex flex-col gap-3">
          <div className="table-card">
            <table aria-label="Guardians" className="w-full text-left text-sm">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Relationship</th>
                  <th>Contact</th>
                  <th>Responsibilities</th>
                  {canManage && <th><span className="sr-only">Actions</span></th>}
                </tr>
              </thead>
              <tbody>
                {guardians.length === 0 && (
                  <tr>
                    <td colSpan={canManage ? 5 : 4} className="text-muted-foreground">No guardians recorded.</td>
                  </tr>
                )}
                {guardians.map((g) => (
                  <tr key={g.id}>
                    <td>
                      <span className="font-medium">{g.person.name}</span>
                      {g.person.occupation && <span className="block text-xs text-muted-foreground">{g.person.occupation}</span>}
                    </td>
                    <td>{g.relationshipLabel || RELATIONSHIP_TYPE[g.relationshipType]}</td>
                    <td>
                      {g.person.phone && <span className="block whitespace-nowrap">{g.person.phone}</span>}
                      {g.person.email && <span className="block text-muted-foreground">{g.person.email}</span>}
                      {!g.person.phone && !g.person.email && "—"}
                    </td>
                    <td>
                      {canManage ? (
                        <fieldset className="grid gap-x-4 gap-y-1 xl:grid-cols-2" aria-label={`Responsibilities of ${g.person.name}`}>
                          {RESPONSIBILITIES.map(([key, text]) => (
                            <label key={key} className="flex items-center gap-2 text-xs">
                              <input type="checkbox" checked={g[key]} disabled={busy !== null} onChange={(e) => run("update", `${base}/${g.id}`, { method: "PATCH", json: { [key]: e.target.checked, expectedUpdatedAt: g.updatedAt } })} />
                              {text}
                            </label>
                          ))}
                        </fieldset>
                      ) : (
                        <div className="flex flex-wrap gap-1">{RESPONSIBILITIES.filter(([key]) => g[key]).map(([key, text]) => <Badge key={key} tone="good">{text}</Badge>)}</div>
                      )}
                    </td>
                    {canManage && (
                      <td className="text-right">
                        <Button variant="secondary" disabled={busy !== null} aria-label={`End relationship with ${g.person.name}`} onClick={() => run("end", `${base}/${g.id}/end`, { json: {} })}>
                          End relationship
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {ended.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer">Earlier relationships ({ended.length})</summary>
              <ul aria-label="Earlier guardians" className="mt-2 divide-y divide-border">
                {ended.map((g) => (
                  <li key={g.id} className="py-1.5">
                    {g.person.name} · {g.relationshipLabel || RELATIONSHIP_TYPE[g.relationshipType]} · {dateOnly(g.startedOn)} to {g.endedOn ? dateOnly(g.endedOn) : ""}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </Section>
    </div>
  );
}

function GuardianForm({ schoolId, base, onDone }: { schoolId: string; base: string; onDone: () => void }) {
  const csrf = useCsrfToken();
  const { run, busy, error, fields, setError } = useMutation();
  const [person, setPerson] = useState({ firstName: "", lastName: "", phone: "", email: "", occupation: "" });
  const [type, setType] = useState("PARENT");
  const [label, setLabel] = useState("");
  const [flags, setFlags] = useState<Flags>(NO_FLAGS);
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<GuardianSearchResult[] | null>(null);
  const [existing, setExisting] = useState<GuardianSearchResult | null>(null);

  const field = (name: string) => fields[name] ?? fields[`person.${name}`];
  async function lookup() {
    setFound(null);
    if (search.trim().length < 2) return setError("Type at least two characters to search.");
    const result = await api<GuardianSearchResult[]>(`/schools/${schoolId}/guardians?search=${encodeURIComponent(search.trim())}`, { csrfToken: csrf });
    if (!result.ok) return setError(result.message);
    setError(null);
    setFound(result.data);
  }

  return (
    <form
      noValidate
      aria-label="Add a guardian"
      className="flex flex-1 flex-col gap-4"
      onSubmit={async (event) => {
        event.preventDefault();
        const json = {
          ...(existing ? { personId: existing.id } : { person: Object.fromEntries(Object.entries(person).filter(([k, v]) => v.trim() !== "" || k === "firstName" || k === "lastName").map(([k, v]) => [k, v.trim()])) }),
          relationshipType: type,
          relationshipLabel: label.trim() || undefined,
          ...flags,
        };
        const result = await run("add", base, { json });
        if (result.ok) onDone();
      }}
    >
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">Link someone already in the school</p>
        <div className="flex items-end gap-2">
          <TextField id="guardian-search" label="Search people" value={search} onChange={(e) => setSearch(e.target.value)} />
          <Button type="button" variant="secondary" onClick={lookup}>Search</Button>
        </div>
        {found && found.length === 0 && <p className="text-sm text-muted-foreground">Nobody found. Enter the details below instead.</p>}
        {found && found.length > 0 && (
          <ul aria-label="People found" className="flex flex-col gap-1 text-sm">
            {found.map((p) => (
              <li key={p.id}>
                <button type="button" className="link" onClick={() => (setExisting(p), setFound(null))}>
                  Choose {p.name}
                </button>
                <span className="text-muted-foreground"> · {p.phone ?? p.email ?? "no contact"} · {p.studentCount} student(s)</span>
              </li>
            ))}
          </ul>
        )}
        {existing && (
          <p className="text-sm">
            Linking <strong>{existing.name}</strong>.{" "}
            <button type="button" className="link" onClick={() => setExisting(null)}>Enter someone else instead</button>
          </p>
        )}
      </div>
      {!existing && (
        <>
          <TextField id="guardian-first" label="Guardian first name" value={person.firstName} onChange={(e) => setPerson({ ...person, firstName: e.target.value })} error={field("firstName")} />
          <TextField id="guardian-last" label="Guardian last name" value={person.lastName} onChange={(e) => setPerson({ ...person, lastName: e.target.value })} error={field("lastName")} />
          <TextField id="guardian-phone" label="Guardian phone" value={person.phone} onChange={(e) => setPerson({ ...person, phone: e.target.value })} error={field("phone")} />
          <TextField id="guardian-email" label="Guardian email" value={person.email} onChange={(e) => setPerson({ ...person, email: e.target.value })} error={field("email")} />
          <TextField id="guardian-occupation" label="Occupation" value={person.occupation} onChange={(e) => setPerson({ ...person, occupation: e.target.value })} error={field("occupation")} />
        </>
      )}
      <SelectField id="guardian-type" label="Relationship" value={type} onChange={(e) => setType(e.target.value)} options={RELATIONSHIP_TYPE} error={fields.relationshipType} />
      <TextField id="guardian-label" label="Relationship description" value={label} onChange={(e) => setLabel(e.target.value)} hint="For example Aunt or Foster carer." error={fields.relationshipLabel} />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Responsibilities</legend>
        {RESPONSIBILITIES.map(([key, text]) => (
          <label key={key} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={flags[key]} onChange={(e) => setFlags({ ...flags, [key]: e.target.checked })} />
            {text}
          </label>
        ))}
      </fieldset>
      {fields.personId && <p className="text-sm text-destructive">{fields.personId}</p>}
      <PanelFooter>
        {error && <div className="w-full"><Alert tone="error">{error}</Alert></div>}
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={busy !== null}>
          {busy === "add" ? "Saving…" : "Add guardian"}
        </Button>
      </PanelFooter>
    </form>
  );
}
