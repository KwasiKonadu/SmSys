# Accounts: recovery, verification, invitations and administrator transfer

## Password recovery

`/forgot-password` → `POST /auth/password/forgot`. The answer is the same for every address, and the lookup and
sending happen after it, so neither the body nor the timing says whether an account exists. The only other answer is
`emailDelivery: false`, given to everyone when no email provider is configured.

| Rule | Value |
| --- | --- |
| Link lifetime | 30 minutes, one use |
| Newer request | supersedes every earlier reset link |
| Per account | one email a minute to an address, five an hour (silent) |
| Per client address | 20 requests an hour (`ACCOUNT_REQUESTS_PER_HOUR`), 20 link attempts a minute (`ACCOUNT_TOKEN_ATTEMPTS_PER_MINUTE`), in each API process's memory |

Links are 256-bit random values; only their SHA-256 is stored. The secret is in the URL fragment, which browsers do
not send to servers, and the page removes it from the address bar. Completing a reset uses the normal password
policy and hashing, ends **every** session, clears sign-in lockouts, marks the address verified (the link proves
control of it) and emails the holder that the password changed. A deactivated or suspended account gets no link.

## Email verification

An account is verified when its holder, **signed in to it**, opens a link sent to its address and presses the
button. Requiring the sign-in stops someone who registered with another person's address from having that person
verify it for them; requiring the button stops mail scanners from spending the link. Links last 24 hours, are used
once, are superseded by newer ones and by an address change, and have the same per-account limits as reset links.

A link is sent when an account is created (sign-up or invitation) and on request from `/account`.

### What an unverified account may do

| Allowed | Refused |
| --- | --- |
| Sign in and out, `/account`, verify, reset the password | Any school route (`403 EMAIL_NOT_VERIFIED`) |
| Register a school and follow the registration | School notifications in the inbox, and receiving new ones |
| Accept an invitation (the membership is recorded) | Receiving an administrator transfer |

Verification grants nothing by itself. Accepting an invitation does **not** verify an address: invitation links are
handed over by a person, not emailed by the system.

### Existing accounts

The migration changes no account's verification state. Memberships that existed before it are exempt
(`school_memberships.requires_verified_email = false`), so nobody working was locked out; changing the address ends
the exemption. Primary administrators who joined by invitation before this change were marked verified on
activation, without proof of the address, and stay marked. To require proof from them, clear `email_verified_at`
and set `requires_verified_email` for their memberships after an email provider is working.

### Changing the address

`/account` asks for the current password. The new address is unverified, every membership then requires
verification, all sessions end, earlier links die and the old address is told. It is refused while email cannot be
delivered, because the account could not be verified again.

**Without an email provider, new members cannot reach any school.** Configure and test email before inviting people.

## Invitations

Single use, 14 days, bound to the invited address (another signed-in account sees the same answer as a bad token),
replaced by a newer invitation and revocable. The link is shown once to the person who creates it.

## Primary administrator transfer

The primary administrator (People & access) or a platform administrator with `platform.schools.manage` (the
school's platform page) offers the role to an active member with a verified address. The recipient accepts or
declines on `/account` within 72 hours; until then nothing changes. A school has one pending offer at most, and can
cancel it. Acceptance rechecks eligibility and moves the designation in one transaction. The new administrator gets
the administrator role; the previous one stays a member and keeps the role only if the offer said so. A suspended
school's transfer cannot be accepted. Every step is audited with both people.

### When the primary administrator is unavailable

1. Confirm, outside the system, who at the school is entitled to ask. The platform is trusted to do this; the
   software cannot.
2. If a suitable member exists, start the transfer from the platform page. They must still accept.
3. If none does, create a **recovery administrator invitation** there, hand the link to that person, have them
   verify their address, then transfer to them.

## A compromised account

1. Suspend it (the school: People & access → Suspend, for that school only) or, for every school, set the user's
   status to `SUSPENDED` (`UsersService.setStatus`; there is no screen for this yet), which ends all sessions.
2. Have the holder reset the password from a mailbox they control. If the mailbox is compromised, fix that first:
   whoever reads it can reset the password.
3. Review the account's audit events (`audit_events.user_id` and `actor_user_id`): sign-ins with their addresses,
   role changes, exports and document downloads.
4. If it was an administrator, check pending invitations and transfers, and remove anything they did not expect.
