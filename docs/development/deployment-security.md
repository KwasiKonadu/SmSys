# Deployment security: proxies, networks and client addresses

The API decides who a client is (for rate limits, lockouts and the audit log)
from the connection, and from `X-Forwarded-For` only when the connection comes
from a server you listed in `TRUST_PROXY`. That is only safe if the network
guarantees the rules below. A setting cannot enforce them for you.

## What the code does

- `HOST` (default `127.0.0.1`): the interface the API listens on. The default
  is unreachable from other machines.
- `TRUST_PROXY` (default empty): addresses or CIDR ranges, for example
  `10.0.1.5` or `10.0.1.0/24,fd00:1::/64`. Empty means forwarded headers are
  ignored. A number, `true` or a hostname is a startup error.
- When the peer is in the list, the client address is the right-most
  `X-Forwarded-For` entry that is *not* in the list. Entries to its left are
  ignored, so a client cannot choose its address by prepending values.
- `X-Real-IP` and the `Forwarded` header are never read.
- IPv6 clients are tracked by their /64, IPv4-mapped addresses as IPv4.
- The web app's `/api/*` forwarding (Next.js) passes the client's own
  `X-Forwarded-For` through unchanged and adds none of its own (measured with
  Next.js 16.5). Next.js is therefore *not* a hop that vouches for the client
  address; the ingress in front of it is.
- `next dev` and `next start` listen on `127.0.0.1` by default
  (`WEB_HOST` overrides).

## Topology and required network rules

```
Browser  →  Ingress (TLS, load balancer / reverse proxy)  →  Next.js  →  API  →  PostgreSQL
```

1. **Ingress behavior.** The ingress must set the forwarded chain from the real
   TCP peer: either *overwrite* `X-Forwarded-For` with the peer's address, or
   *append* the peer's address to whatever arrived (the API reads the right-most
   entry). It must not pass a client's header through unchanged and must not
   add `X-Real-IP`/`Forwarded` expecting the API to read them. Examples: nginx
   `proxy_set_header X-Forwarded-For $remote_addr;`; AWS ALB appends by
   default; Cloudflare/other CDNs in front of the ingress need their ranges
   trusted at the ingress, not at the API.
2. **Internet → Next.js.** Only the ingress may open connections to Next.js.
   Enforce it with the network (private subnet, security group, firewall,
   Kubernetes NetworkPolicy) and bind Next.js to the private interface
   (`WEB_HOST`). If Next.js is reachable directly, anyone can bypass the
   ingress and send any `X-Forwarded-For`; that value reaches the API unchanged.
3. **Next.js → API.** Only the Next.js servers may open connections to the API.
   Set `HOST` to a private address (or `0.0.0.0` only inside such a network)
   and restrict ingress traffic to the Next.js addresses. If the API is
   reachable by anyone else, and that peer is in `TRUST_PROXY`, they can forge
   the address.
4. **`TRUST_PROXY` lists the Next.js server addresses, and nothing else.** Next.js
   is the API's direct peer and passes the ingress's chain through, so list its
   address (or its subnet, if that subnet holds only your Next.js servers).
   Do not list the ingress (it is not the API's peer), `0.0.0.0/0`, or a subnet
   shared with other workloads. Counting hops is not enough: no hop count makes
   a header trustworthy, only who is allowed to connect does.
5. **Database.** Only the API and migration jobs may connect to PostgreSQL, using
   their own roles (see [database setup](database.md)).
6. **Upload size.** The ingress must accept the largest import file (5 MiB by default). nginx accepts only
   1 MB unless told otherwise (`client_max_body_size 6m;`). See
   [upload limits](data-import-export.md#upload-limits).
7. **Public endpoints.** `/api/unsubscribe/*` and `/api/webhooks/sms` need no sign-in. The API limits them per
   client address (`PUBLIC_REQUESTS_PER_MINUTE`, default 120; for the webhook only wrong secrets count), in each
   process's memory. Put a limit at the ingress too, which also covers request floods before they reach Node.
   nginx, for example:
   `limit_req_zone $binary_remote_addr zone=public:10m rate=2r/s;` then, in a `location ~ ^/api/(unsubscribe|webhooks)/`
   block, `limit_req zone=public burst=20 nodelay; limit_req_status 429;` and `client_max_body_size 16k;`.
   Mail providers send one-click unsubscribes from shared addresses, so do not set this very low.
8. **Cookies.** `COOKIE_SECURE=true` (the default with `NODE_ENV=production`),
   and `WEB_ORIGIN` equal to the public HTTPS origin.

If any of 2, 3 or 4 cannot be guaranteed, leave `TRUST_PROXY` empty. The cost is
that all users share one per-address bucket (30 failures per minute); the
account rules (per account and address, per account) still work, but see all
clients as the Next.js server's address. That is safe but coarse. A wrong
non-empty value is worse than empty.

## Local development

No settings are needed. The API listens on `127.0.0.1:4000`, Next.js on
`127.0.0.1:3000`, nobody is trusted. To try a proxy locally, run the verification
below against a local setup with `TRUST_PROXY=127.0.0.1` and a reverse proxy that
sets `X-Forwarded-For`.

## Deployment verification

Run from a machine outside the trusted path (not the ingress, Next.js or API
hosts), because "direct access" only means something from where an attacker
stands:

```sh
pnpm verify:deployment \
  --ingress https://school.example.com \
  --web http://next.internal:3000 \
  --api http://api.internal:4000
```

(`--origin` defaults to the ingress origin and must be in `WEB_ORIGIN`;
`--limit` is `LOGIN_FAILURES_PER_MINUTE`; `--login-path` defaults to
`/api/auth/login`.) It checks:

| Check | Passes when |
| --- | --- |
| Forged address through ingress → Next.js → API | 35 failed sign-ins, each with a different forged `X-Forwarded-For`, `X-Real-IP` and `Forwarded`, are limited (`429`) as one client. If they are never limited, forged headers choose the rate-limit identity. |
| Direct access to the API | `--api` does not answer from this machine. |
| Direct access to Next.js | `--web` does not answer from this machine. |

| HTTPS | `--ingress` is HTTPS (skipped for a loopback address). |
| Security headers | The sign-in page sends `nosniff`, frame protection and, over HTTPS, `Strict-Transport-Security`. |
| Anonymous access | `/api/auth/me` answers 401. |
| Cross-origin requests | A sign-in from another origin is refused with 403. |
| Readiness | `/api/health/ready` answers 200 and reports only up or down. |
| Document storage | With `--storage <bucket URL>`, an anonymous request is refused. |

It exits non-zero on any failure. It adds failed sign-ins for a non-existent
account and uses this machine's failure allowance for a minute.

Then confirm the audit log, as the migrator (forged values use `198.51.100.0/24`):

```sql
SELECT count(*) FROM audit_events
WHERE metadata->>'ip' LIKE '198.51.100.%' AND occurred_at > now() - interval '1 hour';
-- must be 0; also check that metadata->>'ip' of recent LOGIN_FAILED rows is this machine's public address
```

Repeat after any change to the ingress, the network rules, the Next.js version
(it must still add no hop) or `TRUST_PROXY`.

## Scaling to several API instances

The per-account rules are in PostgreSQL and exact. The per-address failure
counter is in each process's memory, so the effective limit grows with the
number of instances. When you run more than one: keep it as is if the
approximate limit is acceptable, or store the counter in PostgreSQL like the
account rules (table of `address, occurred_at` with an index on both, counted
and pruned in the same style as `login_failures`, which `AuthMaintenance`
already cleans). Introduce Redis only if measured database load requires it.
