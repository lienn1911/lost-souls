# Threadline implementation and acceptance

## Scope
Keep the current HTML, JavaScript, FastAPI, deployment configuration and data. Use the approved SDLC plan, not a second app. Light remains the default; the appearance toggle persists on this device. Dark uses #0F0F0F, #282828 and #E1FD09.

## Work through to hand-in
1. Baseline: identify the working tree and preserve existing edits. Use a separate SQLite workspace and record which tests ran.
2. Design: keep the landing identity. In the workspace make dates, sources and the next action the priority. Verify 320 / 390 / 768 / 1440 px, keyboard, focus, contrast, truncation and reduced motion.
3. Build: project and timezone → source versions → approved requirements → tasks, owners and evidence → review → locked package, hand-in, sharing, archive. Preserve legacy records and identifiers; expand data rather than re-import it.
4. Validate: synthetic backend and browser fixtures first. Verify extraction failure, attachment changes, stale report, teacher data isolation, revoke, archive and frozen bytes. Have requirements, browser/UI and permissions reviewers assess the actual build independently; fix failures and rerun each affected review.
5. Release: allowlisted test data only. Pin the code revision, record storage/schema changes, back up and practice restore in a separate environment; independently verify the selected PostgreSQL and ILMU configurations. Do not push, deploy, or submit based only on synthetic QA.
6. Monitor after release: upload and model error rate, check duration, and changes to roles/sharing; do not log report text or private links. Record follow-up issues in the next test cycle.

## Safe first test
From the Threadline folder in PowerShell:

```powershell
.\scripts\start-local-qa.ps1
```

Open http://127.0.0.1:8030 and use synthetic accounts and the sample testing kit. This uses its own database under the ignored data directory. Real ILMUcode is off by default. To test it with approved synthetic documents and an existing server-side key, launch the same script with `-UseConfiguredIlmu`. Never paste a key into the app or check it into Git.

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
node --check app.js
git diff --check
```

## Release gates
- A test marked skipped has not passed. A model stub is not proof of real ILMUcode or OCR behavior.
- Verify a dedicated PostgreSQL test schema with `THREADLINE_TEST_DATABASE_URL`, never an ordinary team database. Verify migration and restore on a separate copy before any production change.
- Test the actual private sharing policy with authorized users before real documents are loaded. External links remain references, not imports. Do not assume a URL grants AI permissions.
- Verify final hosting, signed-out sign-in flow, synthetic hand-in and teacher revocation on the exact release revision. Hand-in records do not submit anything to the school.
- Report revision, evidence and independent verdicts. If a mandatory gate is blocked, keep the version a local release candidate; do not call it submitted or production-ready.

## Local acceptance record: 2 December 2026 UTC
- Baseline before our changes: 16 passed, one dedicated PostgreSQL integration test skipped.
- Final checkout: 23 passed, one dedicated PostgreSQL integration test skipped; JavaScript parses and the Git diff has no whitespace errors.
- Independent reviews passed for synthetic local scope: product and material/version correctness; rendered browser workflow and responsive UI; teacher/member permissions, revocation and archives.
- Browser widths 320 / 390 / 768 / 1440 px in both appearances. Final citation rendering used a mocked check response; backend criterion tests used a local model stub. No production database, external model or real student record was used.
- QA preview verified on 127.0.0.1:8030 with SQLite. If it stops, start it again with the script above.
- Not published or submitted. Real ILMUcode extraction/OCR and dedicated PostgreSQL staging are still release gates. No live cloud document retrieval; saving a private Word/Docs link does not let the app read it.
