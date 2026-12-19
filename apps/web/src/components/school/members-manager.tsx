"use client";

import { useState } from "react";
import { Moment } from "@/components/moment";
import { useMutation } from "@/components/school/use-mutation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/fields";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";

export interface Member {
  id: string;
  status: "ACTIVE" | "SUSPENDED" | "ENDED";
  isPrimaryAdministrator: boolean;
  user: { id: string; fullName: string; email: string };
  roles: { key: string; name: string }[];
}
export interface AssignableRole {
  key: string;
  name: string;
  description: string;
}
export interface PendingInvitation {
  id: string;
  fullName: string;
  email: string;
  expiresAt: string;
  role: { key: string; name: string };
}

interface Props {
  schoolId: string;
  members: Member[];
  roles: AssignableRole[];
  pending: PendingInvitation[];
  myUserId: string;
  canManage: boolean;
}

export function MembersManager({ schoolId, members, roles, pending, myUserId, canManage }: Props) {
  return (
    <div className="flex flex-col gap-6">
      <Section title="Members">
        <ul className="divide-y divide-foreground/10 rounded-md border border-foreground/15" aria-label="Members">
          {members.map((m) => (
            <MemberRow
              key={`${m.id}-${m.status}-${m.roles.map((r) => r.key).join()}`}
              schoolId={schoolId}
              member={m}
              roles={roles}
              mine={m.user.id === myUserId}
              canManage={canManage}
            />
          ))}
        </ul>
      </Section>
      {canManage && <Invite schoolId={schoolId} roles={roles} pending={pending} />}
    </div>
  );
}

function MemberRow({ schoolId, member, roles, mine, canManage }: { schoolId: string; member: Member; roles: AssignableRole[]; mine: boolean; canManage: boolean }) {
  const { run, busy, error } = useMutation();
  const [editing, setEditing] = useState(false);
  const [chosen, setChosen] = useState(() => member.roles.map((r) => r.key));
  const path = `/schools/${schoolId}/members/${member.id}`;
  const locked = mine || member.isPrimaryAdministrator;
  const name = member.user.fullName;
  const setStatus = (status: Member["status"]) => run("status", `${path}/status`, { json: { status } });

  return (
    <li className="flex flex-col gap-3 px-3 py-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-medium">
            {name} {member.isPrimaryAdministrator && <Badge>Primary administrator</Badge>} {mine && <Badge>You</Badge>}{" "}
            {member.status === "SUSPENDED" && <Badge tone="warn">Suspended</Badge>}
            {member.status === "ENDED" && <Badge tone="bad">Access removed</Badge>}
          </p>
          <p className="text-foreground/70">
            {member.user.email} · {member.roles.map((r) => r.name).join(", ") || "No role"}
          </p>
        </div>
        {canManage && !locked && !editing && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setEditing(true)} aria-label={`Change roles of ${name}`}>
              Change roles
            </Button>
            {member.status === "ACTIVE" ? (
              <Button variant="secondary" disabled={busy !== null} onClick={() => setStatus("SUSPENDED")} aria-label={`Suspend ${name}`}>
                Suspend
              </Button>
            ) : (
              <Button variant="secondary" disabled={busy !== null} onClick={() => setStatus("ACTIVE")} aria-label={`Restore ${name}`}>
                Restore access
              </Button>
            )}
            {member.status !== "ENDED" && (
              <Button variant="secondary" disabled={busy !== null} onClick={() => setStatus("ENDED")} aria-label={`Remove ${name}`}>
                Remove
              </Button>
            )}
          </div>
        )}
      </div>
      {editing && (
        <form
          className="flex flex-col gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const result = await run("roles", `${path}/roles`, { method: "PUT", json: { roles: chosen } });
            if (result.ok) setEditing(false);
          }}
        >
          <fieldset className="flex flex-col gap-1">
            <legend className="font-medium">Roles of {name}</legend>
            {roles.map((r) => (
              <label key={r.key} className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={chosen.includes(r.key)}
                  onChange={(e) => setChosen(e.target.checked ? [...chosen, r.key] : chosen.filter((k) => k !== r.key))}
                />
                <span>
                  {r.name} <span className="text-foreground/60">· {r.description}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="flex gap-2">
            <Button type="submit" disabled={busy !== null || chosen.length === 0}>
              Save roles
            </Button>
            <Button type="button" variant="secondary" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {error && <Alert tone="error">{error}</Alert>}
    </li>
  );
}

function Invite({ schoolId, roles, pending }: { schoolId: string; roles: AssignableRole[]; pending: PendingInvitation[] }) {
  const { run, busy, error, fields } = useMutation();
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("");
  const [made, setMade] = useState<{ fullName: string; email: string; link: string } | null>(null);
  const path = `/schools/${schoolId}/member-invitations`;

  return (
    <Section title="Invite someone" description="They get a link to create an account, or to accept with the account they already have. Invitations are not emailed: pass the link on yourself.">
      <div className="flex flex-col gap-4">
        {made && (
          <Alert tone="warn">
            <p>
              <strong>
                Give this link to {made.fullName} ({made.email}) now.
              </strong>{" "}
              It is shown only once, and whoever holds it can take up the invitation.
            </p>
            <input readOnly value={made.link} aria-label="Invitation link" onFocus={(e) => e.currentTarget.select()} className="mt-2 w-full rounded-md border border-foreground/25 bg-background px-2 py-1.5 font-mono text-xs" />
            <Button variant="secondary" className="mt-2 h-8 px-3" onClick={() => setMade(null)}>
              I have passed it on
            </Button>
          </Alert>
        )}
        <form
          noValidate
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const result = await run<{ fullName: string; email: string; invitationToken: string }>("invite", path, { json: { fullName, email, role } });
            if (!result.ok) return;
            const { invitationToken, ...who } = result.data;
            setMade({ ...who, link: `${window.location.origin}/invitation?token=${invitationToken}` });
            setFullName("");
            setEmail("");
            setRole("");
          }}
        >
          <TextField id="invite-name" label="Full name" value={fullName} onChange={(e) => setFullName(e.target.value)} error={fields.fullName} />
          <TextField id="invite-email" label="Email address" type="email" value={email} onChange={(e) => setEmail(e.target.value)} error={fields.email} />
          <SelectField
            id="invite-role"
            label="Role"
            value={role}
            onChange={(e) => setRole(e.target.value)}
            options={Object.fromEntries(roles.map((r) => [r.key, r.name]))}
            hint={roles.find((r) => r.key === role)?.description}
            error={fields.role}
          />
          {error && <Alert tone="error">{error}</Alert>}
          <Button type="submit" disabled={busy !== null || !fullName || !email || !role}>
            Create invitation
          </Button>
        </form>
        {pending.length > 0 && (
          <ul className="divide-y divide-foreground/10 rounded-md border border-foreground/15" aria-label="Pending invitations">
            {pending.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span>
                  {i.fullName} ({i.email}) · {i.role.name} · until <Moment value={i.expiresAt} />
                </span>
                <Button variant="secondary" disabled={busy !== null} onClick={() => run("revoke", `${path}/${i.id}`, { method: "DELETE" })} aria-label={`Withdraw the invitation for ${i.fullName}`}>
                  Withdraw
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}
