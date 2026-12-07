# The Lost Souls — Threadline

A light or dark web app for university group projects, from assignment brief to final report check. Visitors first see a public introduction page, then choose to create an account or sign in. The workspace works on phone and desktop browsers. Team members share projects, tasks, evidence, comments, and document links; ILMUcode extracts requirements and reviews readable work against them.

The full product plan is in [MVP.md](MVP.md). For the isolated test startup, independent review loop, and release gates, see [implementation and acceptance](docs/IMPLEMENTATION-AND-QA.md).

## Run locally

Python 3.12 or newer is recommended.

```powershell
python -m pip install -r requirements.txt
python server.py
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000). **Start with the Python server; opening `index.html` directly will not connect to the shared database.**

For AI features, set `ILMU_API_KEY` as an environment variable on the server before starting it. The key never belongs in browser code or Git. The default API endpoint is `https://api.ilmu.ai/v1`; text and vision model IDs can be changed with `ILMU_TEXT_MODEL` and `ILMU_VISION_MODEL`. The [ILMU API documentation](https://docs.ilmu.ai/docs/models/capabilities) describes the chat-completions format. The configured vision-model ID comes from the competition materials and should be checked against the models available to your account.

Without a key, the project, task, and document workflows still work. AI buttons return a clear setup error instead of a fake result.

## Google sign-in

Create a Google Cloud OAuth client of type **Web application**. Configure its consent screen and request only `openid`, `email`, and `profile`. Add the exact authorized redirect URI for each environment:

- Local: `http://localhost:8000/api/auth/google/callback` (use `http://127.0.0.1:8000/api/auth/google/callback` instead if that is the address you open).
- Render: `https://threadline-re40.onrender.com/api/auth/google/callback`.

Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI` in the server environment. The redirect URI must exactly match one of the client’s authorized redirect URIs. Keep the secret out of Git and browser code. In Google’s testing mode, add each tester as a test user. Restart the server after setting variables; `/api/health` should return `google_login_configured: true`.

New users can create a Threadline account with Google. Existing email/password users must sign in once and choose **Connect Google** in the sidebar before using it to sign in. Matching email addresses alone do not automatically merge accounts, because Threadline's older password sign-up did not verify email ownership. Google identities are matched by Google’s stable `sub` ID. Team projects and memberships remain on the same Threadline account after linking. The app requests no Google Drive or Microsoft document access.

## Microsoft sign-in

Register a Web app in Microsoft Entra for organizational and personal accounts. Add the exact redirect URL: locally `http://localhost:8000/api/auth/microsoft/callback`, on Render `https://threadline-re40.onrender.com/api/auth/microsoft/callback`. Set `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` (the secret value, not its ID), and `MICROSOFT_REDIRECT_URI` in the server environment. The sign-in button is hidden until configured. School tenants may require administrator approval.

Sign in through your existing Threadline method, open **My profile**, then choose **Connect Microsoft**. Afterwards you can sign in with that Microsoft account. New users first create a Threadline account; Microsoft does not create one automatically or merge accounts based on email. This setup only requests sign-in identity, not access to Outlook or OneDrive files.

## What works in this build

Team progress now places confirmed assignment requirements beside a section planner. ILMUcode can suggest one owner and task per uncovered requirement; a team member edits and confirms the plan before tasks are created. When THREADLINE_DAILY_PROGRESS_ENABLED=1 is set, after 20:00 in the project's time zone the running server attempts an AI review of saved task updates and readable uploaded evidence, once per local day. The review records section stages and an estimated percentage per owner (0/35/70/100 for no update/working/evidence shared/submitted). It never changes task status or submits work. A private link without readable content does not count as evidence. This in-process scheduler requires an awake server; Render's sleeping free service cannot guarantee an 8 p.m. run, so a continuously running worker or external scheduled trigger is required before promising daily delivery.

- Register, sign in with email/password or Google, create multiple projects, and invite teammates through a project link. Google sign-in requires the server credentials above.
- Add a teacher to a single project. Preview and publish a read-only snapshot; changes only reach the teacher after a new publication. Revoke access from Teacher sharing.
- Paste a brief or upload TXT, DOCX, PDF, PNG, JPG, or WEBP. Text PDFs and DOCX are parsed on the server; scanned pages and images use the configured ILMU vision model.
- Ask ILMUcode to propose source-linked requirements, then confirm, edit, or add requirements manually.
- Create tasks with an owner, optional participants, due date, blocker note, and status. Add evidence as text, a link, or an uploaded TXT/DOCX/PDF/image; discuss work in comments and resolve specific issues.
- Save Word/OneDrive and Google Docs/Drive links in the project. Private links are **not** automatically read by AI.
- Search the project, see activity and upcoming work, export task dates as `.ics`, and download a team backup or a separate published teacher snapshot. There is no import/restore UI yet.
- Save report versions as text or uploaded files, then ask ILMUcode for criterion-by-criterion checks with evidence, gaps, and uncertainty. Checks are marked stale when their requirement or source content changes.
- Use the fixed Ask Threadline button from any signed-in screen to ask about the selected project's progress, blockers, or submission gaps. Answers use current project records and link back to tasks, issues, requirements, or the final check. Switching projects resets the conversation. Teachers only send explicitly shared task data to ILMUcode.

The project creator can edit project details, remove members, and reset the invite code from Manage project. Members can reassign task owners from each task card. The dashboard has project folders, all assignment deadlines, a month calendar, and upcoming task reminders; `.ics` export can add task dates to an external calendar.

Local data is stored under the ignored `data` directory. Supported report and evidence uploads preserve the original file. A frozen ZIP captures the exact report and uploaded auxiliary files; external links are references rather than verified file copies. A recorded hand-in is not a university upload. AI output needs human review and is not a grade.

For deployment, set `DATABASE_URL` to the Supabase PostgreSQL **Session pooler** URI (port 5432) in your host's secret environment settings. The server creates its own tables on first startup. Leave `DATABASE_URL` unset for local SQLite development. Keep the database password and the full URI out of Git and chat. Existing local SQLite data is not moved automatically into Supabase.

## Tests

```powershell
python -m unittest discover -s tests -v
node --check app.js
```

On 2 Dec 2026, the team ran the full suite against its Supabase Session pooler: 12 tests passed, including `test_full_project_flow_on_postgres` (122.498 seconds total). The integration test creates and removes a uniquely named schema; it never creates or drops a database. It runs only when `THREADLINE_TEST_DATABASE_URL` is set privately. An ordinary `DATABASE_URL` does not activate the test. AI responses in tests are simulated. A real ILMU call, image OCR, and use by actual teammates still need validation.

## Deployment notes

The `render.yaml` Blueprint creates one free Docker web service. In Render, choose **New → Blueprint**, connect this GitHub repository, and select the `main` branch. Render will prompt privately for `DATABASE_URL` (Supabase Session pooler URI, port 5432), `ILMU_API_KEY`, and the three Google variables above; the Blueprint sets `THREADLINE_SECURE_COOKIE=1` and checks `/api/health`. Never put secret values into `render.yaml`, code, chat, or Git. The `Dockerfile` packages the app; no local Docker installation is needed because Render builds it remotely. Render's free filesystem is ephemeral, so `DATABASE_URL` must be present for persistent project data. A host with a persistent writable directory can instead keep SQLite by setting `THREADLINE_DATA_DIR` to that directory.

The app is live at https://threadline-re40.onrender.com/. On 2 Dec 2026, `/api/health` returned `ok: true`, `ilmu_configured: true`, and `database_backend: postgresql`. This confirms the deployed service is configured for PostgreSQL; it does not prove a real AI request or a complete user flow has succeeded online. Test those flows with actual teammates before competition submission.

## Team

The Lost Souls

## Previous concept

The earlier lunch plan is preserved in [BLIND_BOX_LUNCH_ARCHIVE.md](BLIND_BOX_LUNCH_ARCHIVE.md). Its research remains in [RESTAURANT_RESEARCH.md](RESTAURANT_RESEARCH.md).
