# @platform/db

PostgreSQL schema, row-level security, migrations and database tests for the platform.

- **Design and security model:** [`docs/architecture/DATABASE.md`](../../docs/architecture/DATABASE.md)
- **Stack decisions:** [`docs/architecture/STACK_EVALUATION.md`](../../docs/architecture/STACK_EVALUATION.md)

```
migrations/   0001…0008 plain SQL, applied in order, checksum-locked once applied
scripts/      migrate.mjs — runner (advisory lock, one transaction per file)
tests/        Vitest suites; each test runs in a rolled-back transaction
```

## Commands
```bash
pnpm install
DATABASE_URL=postgres://... pnpm migrate          # apply pending migrations
DATABASE_URL=postgres://... pnpm migrate:status   # list applied/pending/modified
pnpm test                                         # needs a local PostgreSQL 15+
```
- The tests connect to `TEST_ADMIN_DATABASE_URL` (default `postgres://postgres:postgres@localhost:5432/postgres`). For each run they create a throwaway database, apply the migrations, then drop it. Set `KEEP_TEST_DB=1` to keep the database for inspection.
- **Rules:** never edit an applied migration; add a new one. Every new table must enable RLS and have explicit grants. The schema tests enforce both.
