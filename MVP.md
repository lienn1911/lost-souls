# Group Project Workspace — Product Plan

## 1. Summary

**Team:** The Lost Souls

**Competition:** ILMUcode: Jom Bina

**Platform:** One responsive web app for phones and computers
**Users:** University students working on a group project; an invited teacher is optional

**Pitch:** Keep the assignment brief, team progress, working files, and final report check in one shared workspace.

Students should be able to use the product from the day they receive an assignment until submission. The app does not replace Word or Google Docs as a report editor. It connects the original requirements to the work being done and checks whether the final version covers them.

## 2. Problem

Group work is scattered across chat, documents, and individual notes. Members may not know which original requirements remain, who is working on them, where the latest work is, or whether the final report covers them. The team lead often has to ask for updates and inspect every part.

The app should let any member answer three questions without asking in chat: **What remains? Where is the current work? What should we check before submission?**

## 3. Four-stage user flow

### Stage 1 — Start and understand the project

1. Create a project with a title, course, and submission deadline. The home page lists multiple projects.
2. Add the original assignment brief or rubric by pasting text or uploading PDF, image, or DOCX. Images and scanned PDFs need OCR or a vision-capable model.
3. ILMUcode proposes requirement statements. Each one points to an original page, section, or excerpt where possible. Members correct and confirm the list before using it.
4. Invite team members. A teacher may be invited to view one specific group; there is no teacher dashboard across groups.

The original brief, AI-extracted requirements, work tasks, and final deliverables are separate records. AI suggestions never overwrite the original brief.

### Stage 2 — Collaborate and track progress

1. Create tasks linked to confirmed requirements. Each task has a title, one owner if assigned, optional participants, a due date, and a status: **Not started, In progress, Blocked, or Submitted**. Unowned work remains visible.
2. Add an update, evidence text, an uploaded file, or a link to an existing Word, OneDrive, Google Docs, or Drive document. A shared resource area makes current links easy to find.
3. Members can comment and raise a specific issue on submitted work. The owner can respond or update the evidence. "Submitted" means work was provided; it does not mean the final report is ready.
4. A timeline records meaningful updates. The dashboard highlights unowned, blocked, overdue, and soon-due work. Members can search within a project.
5. A calendar shows deadlines and can export `.ics`. In-app reminders are planned; browser or email notifications follow only if the core flow is stable.

**Team progress layout:** Show a week of real due dates, with an owner and status per task. The project progress number is submitted contributions divided by total tasks, not submission readiness. Recent project activity remains separate from private conversations. Tasks without a due date still appear under All tasks. No start dates or effort estimates are inferred.

**Team details:** Members can review their teammates and start a project-scoped, one-to-one conversation. Only the two active team members can read it, not teachers or other teammates. Private messages are not part of task discussions, project exports, or AI input.

Pasting a private document link stores the link for people who already have access. It does not give our app permission to read that document. AI checks require content a member uploads, pastes, or explicitly authorizes the app to access.

**Planned automatic Word review (approved 4 Dec 2026):** A member opts in per selected OneDrive Word document and links it to a task or the main report. Connect OneDrive separately from Threadline sign-in. After a document changes, wait 15 minutes from its most recent observed revision before inspecting it. At 8 p.m. in the project time zone, catch up on missed eligible revisions; do not bypass the quiet period or rerun unchanged revisions. Record the exact checked revision and time, show source passages and possible gaps, and never mark a task submitted or automatically approve a report. Keep a clear 'Unable to read' state if permission fails. See [OneDrive integration and acceptance checklist](docs/WORD-AUTO-REVIEW.md).


### Stage 3 — Find gaps while work is in progress

ILMUcode compares a confirmed requirement with evidence it can actually read. It reports **Evidence found**, **Possible gap**, or **Unable to determine**, with a source pointer and a short reason. It may ask a concrete question for the task owner. Any member can discuss the question; no team lead approval is required for every task.

The app does not claim to verify an unopened private link, a person's effort, source correctness, or a future grade.

### Stage 4 — Check the final submission

1. Upload the current report as DOCX or PDF, or paste its text. The team can continue editing the live report in Word or Google Docs; the uploaded version is the one being checked.
2. ILMUcode checks each confirmed requirement against that version and shows a report location when evidence is found, a possible omission, or uncertainty. Members can inspect the original requirement and cited report content.
3. After editing, upload a newer report version and rerun the check. Display the version and check time so an old result is not mistaken for a check of the latest draft.
4. The group decides when to submit. The app does not predict marks or submit work to the university.

## 4. Roles and access

| Role | First-release access |
| --- | --- |
| Member | View the group's project, requirements, tasks, resources, comments, and checks; update work and raise issues. |
| Project creator | Manage project details, membership, and invitations; also acts as a member. Not a mandatory approver. |
| Invited teacher | View only a team-approved progress summary and shared deliverable links for one group. Internal discussion and AI questions are private by default. |

Backend or database rules must enforce access. The student flow works without a teacher account.

## 5. Input and AI rules

| Input | Behavior |
| --- | --- |
| Pasted text | Parse as a brief, evidence, or report. |
| Text-based PDF | Extract text and page references where possible. |
| Scanned PDF or image | Use OCR or a vision-capable model; allow correction of recognition errors. |
| DOCX | Extract report text and headings for checking. |
| Word/OneDrive or Google Docs/Drive link | Save and open the link; no automatic reading or synchronization without authorized integration. |

ILMUcode must power a real, visible feature: requirement extraction and evidence-based questions or checks. For each check, show the **source requirement**, **content considered**, and **AI conclusion**. Unreadable or missing input produces **Unable to determine**, never **Complete**. The team confirms both the requirements and the final interpretation.

## 6. Scope and build order

**Core working flow:** create a project; invite members; import text/PDF/image/DOCX instructions; confirm source-linked requirements; create tasks and track status; attach evidence and comments; raise AI questions during work; upload or paste the final report; run a requirement-by-requirement final check; deploy a responsive app.

**Add after the core flow works:** multiple-project dashboard, activity timeline, calendar and `.ics` export, in-app due-date reminders, project search, and manual backup/export. These are planned features, but should not delay an end-to-end real-user test.

**Build status (2 Dec 2026):** The app supports accounts, team invitations, brief/report uploads, confirmed requirements, tasks, comments, issues, evidence uploads, shared links, activity, due-date alerts, `.ics` export, and AI check calls. The team ran 12 tests against Supabase PostgreSQL, including the full project flow; all passed. AI responses in those tests were simulated. The project creator can edit details, remove members, and rotate invitations in the app; members can reassign task owners. The current local work adds project folders, an all-project deadline view, a month calendar, and a fixed Ask Threadline panel scoped to the selected project; these changes still need deployment and a real ILMU response test. The deployed app is at https://threadline-re40.onrender.com/; its earlier health check confirmed PostgreSQL storage and an ILMU API key. Image OCR and use with real teammates still need end-to-end validation. Project search and backup import remain pending.

**Outside the first release:** editing Word or Google Docs inside the app; automatic cloud-file sync; both Google and Microsoft OAuth integrations; teacher administration across groups; a free-rider ranking; automatic grading; university submission; external chat integration; deleted-item recovery.

## 7. Minimum data model

- **Users and memberships:** user, project, role, invitation state.
- **Projects:** title, course, deadline, creator, sharing settings.
- **Sources:** original file or text, type, upload time, extracted text, page or section references.
- **Requirements:** editable statement, original source reference, confirmation state.
- **Tasks:** linked requirements, owner, participants, due date, status, blocker note.
- **Evidence and resources:** linked task/project, file/link/text, author, version, time, visibility.
- **Comments and issues:** task, author, content, resolution state, timestamps.
- **AI checks:** input versions, requirement, evidence pointer, result category, explanation, check time.
- **Activity:** meaningful changes for the shared timeline.

Only project members should access their project's files and work. Teacher access is limited to material the group chooses to share.

## 8. Real-user validation

Use one actual student project, preferably the team's ILMUcode entry, and invite teammates through the live link. Record whether the group:

1. Imports a real brief and corrects extraction mistakes.
2. Links actual work to requirements over more than one session.
3. Notices an unowned, blocked, or missing item without relying on chat.
4. Gets at least one useful AI question and fixes the issue or marks the suggestion mistaken.
5. Checks a real final-report version and understands which requirements have evidence, may be missing, or cannot be determined.

**Success criterion:** Members can find a requirement's current owner, evidence, and open issue without asking the lead. An invited teacher can be a second tester, but is not necessary for the student flow. A signup or sample demo alone does not count as real use.

## 9. Risks and responses

| Risk | Response |
| --- | --- |
| Updating another app feels like extra work. | Keep updates short: status, existing link, optional note. Observe whether teammates return voluntarily. |
| AI misreads the brief. | Retain the original and source references; require member confirmation. |
| AI cannot read a link or scanned page. | Show exactly what was read, support upload/OCR, and use an explicit unknown state. |
| A task says done but the work is unusable. | Distinguish submitted work from final readiness; let any member raise a specific issue. |
| Teacher visibility discourages honest updates. | Make it optional and limited to a team-approved summary. |
| The build grows beyond one week. | Finish and test the four-stage flow before convenience features. |

## 10. Open-source references

These are research references. Check the license before copying code.

| Project | Relevant features | Lesson |
| --- | --- | --- |
| [RubricTrail](https://github.com/Sion612/rubrictrail) | Source-linked requirements, plan, evidence, checks; local-first with no real-time team collaboration. | Keep derived requirements traceable to the brief. |
| [Switchback](https://github.com/Avenues-Robotics/switchback) | Student team tasks, timeline, comments, roles, coach views. | Keep group permissions and progress views simple. |
| [UniTask](https://github.com/ahmad-maqsood/unitask) | Shared student tasks, attachments, reminders, search, backup in an Android app. | Make everyday updates and retrieval fast. |
| [RubriCheck](https://github.com/keunyop/rubricheck) | PDF/DOCX/text/image intake and rubric-based draft feedback. | Structure multi-format intake and criterion-level feedback. |

**Differentiator to validate:** A shared group project that connects the original brief to continuing work and the final report. Individual features already exist elsewhere; real sustained use and a complete flow are what the team must demonstrate.

## 11. Competition delivery

The submitted product needs a live usable link. Demonstrate a real user's path from brief intake to team updates and a final check, including a concrete AI question or omission the group acted on. ILMUcode use should be visible in the running product. Keep evidence of user feedback and distinguish tested behavior from planned features.
