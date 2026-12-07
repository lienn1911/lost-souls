# Automatic review of OneDrive Word documents

**Status:** approved product behaviour; not yet connected or running against real OneDrive files. The existing Microsoft sign-in code is not a Word reader and must not silently request document access.

## In the project
1. A member connects OneDrive in a separate authorization flow and selects a .docx file to review. Display exactly which file and project will be used, who in the project can see the extracted findings, and that content is sent to the AI service for checking. Never ask a team to make their document public. Allow pause and disconnect.
2. Use a stable drive and item ID. A plain sharing URL remains an ordinary link until authorized. Target delegated read-only access for direct items with Files.Read, and restrict the app to selected items; do not call the link-resolution endpoint with Files.ReadWrite just to accept any pasted link. Do not imply Files.Read itself is per-file consent.
3. The job does not require a browser open. Probe the item using its version tag. Wait 15 minutes from the last observed version change. Run an evening catch-up at 20:00 in the project time zone (Asia/Kuala_Lumpur if unspecified). If an update is still settling, leave it pending. Deduplicate by connection, drive/item, document revision, brief revision and review kind. Keep durable job state so a sleeping or restarting worker can resume without repeated reviews.
4. Reuse the existing DOCX parser and evidence review, pinned to the exact document and requirement versions. Only show evidence found, possible gap or unable to determine. A withdrawn or unreadable document shows its actual status; retain previous findings only as explicitly stale. Do not change task status or submit work.

## Acceptance before offering it to all groups
- Confirm the test tenant/account type and register a dedicated document authorization callback. Use synthetic .docx content. A school tenant may require its own admin consent.
- Verify a selected document can be read after the browser closes, editing it triggers exactly one review of the stable revision, unchanged content is not rerun, and missing daytime work is caught up at 20:00.
- Verify revocation, removed members, teacher access, read failures, retry/backoff and duplicate-job protection. Never pass arbitrary link URLs to the backend or leak authentication tokens to the browser, logs or AI. Keep grant tokens encrypted server-side; never add real tokens to the repository.
- Validate that quoted passages match the saved version, results become stale after a new revision, and task submission remains a human action.

Microsoft references: [Read a drive item and compare its version](https://learn.microsoft.com/en-us/graph/api/driveitem-get?view=graph-rest-1.0), [download a drive item](https://learn.microsoft.com/en-us/graph/api/driveitem-get-content?view=graph-rest-1.0), [permissions for resolving a sharing URL](https://learn.microsoft.com/en-us/graph/api/shares-get?view=graph-rest-1.0).

## Taylor's Microsoft 365 pilot
- Use a school test account and a synthetic Word document. User-consent and app-registration availability must be established in the tenant; do not infer them from the email domain.
- Use periodic metadata probes of the selected item with delegated Files.Read for the pilot. OneDrive for Business drive change-notification subscriptions require Files.Read.All; do not request that broader permission for this pilot. See [Microsoft's subscription permission table](https://learn.microsoft.com/en-us/graph/api/subscription-post-subscriptions).
- A local read-only adapter is available for the test path; app registration, user consent, persistent scheduling and live file acceptance are separate gates. Signing into Microsoft is not the same as granting file access.
