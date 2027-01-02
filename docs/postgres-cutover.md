# Moving the live site from SQLite to PostgreSQL

This is the one-time switch of the live Railway site from the SQLite file on the volume to the
Postgres service. Nothing in the SQLite file is changed or deleted at any point.

## How it works

On the first start with an empty Postgres database and `SQLITE_IMPORT_PATH` set, the server:

1. applies the Prisma migrations (`npm start` runs `prisma migrate deploy` first),
2. copies the SQLite file (and its `-wal` / `-shm` files) to a temporary folder and reads only that copy,
3. copies every row into Postgres in one transaction, keeping every id,
4. compares every table row by row and column by column (times, numbers, text, password hashes, images),
5. starts only if everything is identical. Otherwise it logs what differs and refuses to start, and Postgres
   is left as it was (empty if the copy itself failed).

On every later start Postgres already has data, so the import is skipped.

Railway stops the old deployment before the new one starts (a volume can only be mounted once), so no
sign-ups or results can be written to SQLite after the copy is taken. Expect 1 to 2 minutes of downtime.

## Before cutover day

- Rehearse on a copy: download a copy of the SQLite file (or use a recent one) and run
  `SQLITE_PATH=copy.db DATABASE_URL=<scratch postgres> node scripts/migrate-sqlite-to-postgres.js`.
  It prints a report per table and ends with `OK: every table matches exactly.`
- Pick a quiet time (late evening India time).

## Cutover

1. On the **CertBench** service in Railway, add two variables:
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`
   - `SQLITE_IMPORT_PATH` = `${{DB_PATH}}` (the SQLite file the live site uses today, on the volume)

   The current code ignores both, so the redeploy this triggers changes nothing yet.
2. Merge the Postgres pull request into `develop`. Railway deploys it.
3. Watch the deploy logs for:
   - `[IMPORT] Copying ... into Postgres...`
   - `[IMPORT] {"ok":true, ...}` with the row count of every table
   - `[IMPORT] Done: every table matches the SQLite file exactly.`
   - `CertBench server listening on port ...`
4. Smoke test on the live site:
   - sign in with an existing account (old password), open **My results** and one past result
   - take a short practice set and submit it
   - open `/admin`: the Overview counts match the `summary` in the import log
   - the About Us photos and VITEEE question images show
   - one test purchase if any certificate is paid (currently all are free)
5. Leave `SQLITE_IMPORT_PATH` in place or remove it: once Postgres has data it does nothing.

## If something goes wrong

- **Import refused (deploy fails):** the log line `SQLite import failed: ...` says which table differs.
  Nothing was served from Postgres. In Railway → Deployments, redeploy the previous deployment: the site is
  back on SQLite, exactly as before. Then fix the cause, empty the Postgres database, and try again.
- **A problem after the switch:** redeploying the previous deployment puts the site back on SQLite, but
  sign-ups and results made since the switch exist only in Postgres. Note the switch time; those rows can
  be copied back if needed.

## After the switch

- Keep the volume and the SQLite file for at least 30 days. Remove them only after the site has run cleanly
  on Postgres, and after downloading a final copy of the file.
- `DB_PATH` is no longer used by the app and can be removed at the same time.
