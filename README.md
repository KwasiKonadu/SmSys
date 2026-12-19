# School Management SaaS

A School Management SaaS application. The project is at its first stage: the
repository, both applications, development tooling and the database foundation
exist, and no business features have been implemented.

## Technology stack

| Area            | Technology                                  |
| --------------- | ------------------------------------------- |
| Frontend        | Next.js 16 (App Router), React 19, Tailwind CSS 4, TypeScript |
| Backend         | NestJS 12 (ESM), TypeScript                 |
| Database        | PostgreSQL 18, Prisma 7                      |
| Authentication  | Server-side sessions, Argon2id, Zod validation |
| Package manager | pnpm 12 (workspaces)                        |
| Testing         | Vitest and Supertest (API)                  |
| Linting         | ESLint (web), Oxlint (API)                  |

## Repository structure

```
apps/
  web/              Next.js frontend (src/app)
  api/              NestJS backend (src, test)
docs/
  specification/    What the product must do
  architecture/     How the system is designed
  development/      How to work on the codebase
infrastructure/     Deployment and environment definitions
```

## Prerequisites

- Git
- Node.js 24. The workspace needs 24.15.0 or later; if your installed version is
  older, pnpm downloads a suitable one for this repository only.
- pnpm 12.29.0, provided by Corepack: run `corepack enable` once.
- Docker with Compose, or a local PostgreSQL 18 server (see
  [database setup](docs/development/database.md)).

## Installation

```sh
pnpm install
```

For deployment, backup and known limitations see [operations](docs/development/operations.md).

Create the environment files, replace every `change-me` (the passwords
must match across them), then start the database and apply the migrations:

```sh
cp infrastructure/.env.example infrastructure/.env
cp apps/api/.env.example apps/api/.env
cp apps/api/.env.migrate.example apps/api/.env.migrate
cp apps/api/.env.test.example apps/api/.env.test
pnpm db:up              # PostgreSQL and local document storage
pnpm storage:create-bucket
pnpm db:deploy
```

Documents are kept in S3-compatible object storage, not in PostgreSQL; see
[document storage](docs/development/document-storage.md).

Create the first platform administrator (see
[authentication](docs/development/authentication.md)):

```sh
pnpm admin:bootstrap --email you@example.com --name "Your Name"
```

Copy `apps/web/.env.example` to `apps/web/.env.local`. If the web app does not
run on port 3000, set `WEB_ORIGIN` in `apps/api/.env` to its address.

## Development

```sh
pnpm dev        # frontend and backend together
pnpm dev:web    # frontend only, http://localhost:3000
pnpm dev:api    # backend only, http://localhost:4000
```

- Liveness: `GET /health` returns `{"status":"ok"}` while the process runs.
- Readiness: `GET /health/ready` returns 200 when the database answers, and 503
  otherwise.

If port 3000 is busy, Next.js picks another one and prints it. To choose a port,
run `PORT=3100 pnpm dev:web`. Set the API port with `PORT` in `apps/api/.env`.

## Build, lint and test

```sh
pnpm build      # build both applications
pnpm lint       # lint both applications
pnpm test          # API unit and end-to-end tests
pnpm test:db       # database integration tests (needs PostgreSQL and storage)
pnpm test:browser  # browser tests of the real applications (needs both, and Chromium)
```

The browser tests run on a throwaway database and bucket and clean up after
themselves; see [browser tests](docs/development/browser-tests.md).

To run the production builds:

```sh
pnpm --filter web start
pnpm --filter api start:prod
```
