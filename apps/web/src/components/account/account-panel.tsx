"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Moment } from "@/components/moment";
import { SchoolUrl } from "@/components/platform/school-url";
import { useMutation } from "@/components/school/use-mutation";
import { Button } from "@/components/ui/button";
import { Alert, Section } from "@/components/ui/section";
import { TextField } from "@/components/ui/text-field";

export interface Transfer {
  id: string;
  schoolName: string;
  expiresAt: string;
}

export function AccountPanel({ email, verified, transfers, school }: { email: string; verified: boolean; transfers: Transfer[]; school?: { name: string; slug: string } }) {
  return (
    <div className="flex flex-col gap-6">
      {transfers.length > 0 && (
        <Section title="Administration offered to you">
          <ul className="flex flex-col gap-3" aria-label="Administrator transfers">
            {transfers.map((t) => (
              <Offer key={t.id} transfer={t} />
            ))}
          </ul>
        </Section>
      )}
      <Verification email={email} verified={verified} />
      {school && (
        <Section title="Your sign-in page" description={`This account belongs to ${school.name}. Sign in at this address.`}>
          <SchoolUrl slug={school.slug} />
        </Section>
      )}
      <ChangeEmail />
      <Section title="Password" description="A link to choose a new one is sent to your email address.">
        {/* A full page load: a client-side move keeps this form in the page, with the same field IDs. */}
        <a href={school ? `/forgot-password?school=${school.slug}` : "/forgot-password"} className="text-sm link">
          Change my password
        </a>
      </Section>
    </div>
  );
}

function Offer({ transfer }: { transfer: Transfer }) {
  const { run, busy, error } = useMutation();
  return (
    <li className="flex flex-col gap-2 text-sm">
      <p>
        Become the primary administrator of <strong>{transfer.schoolName}</strong>. Offered until <Moment value={transfer.expiresAt} />.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy !== null} onClick={() => run("accept", `/admin-transfers/${transfer.id}/accept`)}>
          Accept
        </Button>
        <Button variant="secondary" disabled={busy !== null} onClick={() => run("decline", `/admin-transfers/${transfer.id}/decline`)}>
          Decline
        </Button>
      </div>
      {error && <Alert tone="error">{error}</Alert>}
    </li>
  );
}

function Verification({ email, verified }: { email: string; verified: boolean }) {
  const { run, busy, error } = useMutation();
  const [sent, setSent] = useState(false);
  return (
    <Section title="Email address" description={email}>
      {verified ? (
        <Alert tone="good">Verified.</Alert>
      ) : (
        <div className="flex flex-col items-start gap-3 text-sm">
          <Alert tone="warn">
            Not verified yet. Schools you have been invited to open once you verify. Follow the link we email you.
          </Alert>
          <Button
            disabled={busy !== null}
            onClick={async () => {
              const result = await run("send", "/account/verification");
              setSent(result.ok);
            }}
          >
            Send verification email
          </Button>
          {sent && <Alert tone="good">Sent. The link works once, for 24 hours.</Alert>}
          {error && <Alert tone="error">{error}</Alert>}
        </div>
      )}
    </Section>
  );
}

function ChangeEmail() {
  const router = useRouter();
  const { run, busy, error, fields } = useMutation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    const result = await run("email", "/account/email", { json: { email, password } });
    // The change ends every session, including this one.
    if (result.ok) router.replace("/login?reason=email");
  }

  return (
    <Section title="Change email address" description="You will be signed out, and school access waits until the new address is verified.">
      <form onSubmit={submit} noValidate className="flex max-w-sm flex-col gap-3">
        <TextField id="new-email" label="New email address" type="email" value={email} onChange={(e) => setEmail(e.target.value)} error={fields.email} />
        <TextField id="current-password" label="Your password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <Alert tone="error">{error}</Alert>}
        <Button type="submit" variant="secondary" disabled={busy !== null || !email || !password}>
          Change email address
        </Button>
      </form>
    </Section>
  );
}
