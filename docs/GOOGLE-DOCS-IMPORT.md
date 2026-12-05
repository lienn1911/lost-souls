# Google Docs in Report draft

The local product can import a version through Google Picker. This is separate from the Apps Script proof and from Google sign-in. It is disabled unless all four settings are configured.

- In a dedicated staging Google Cloud project, enable Google Drive API, Google Docs API and Google Picker API. Create a Web client for this feature with authorized JavaScript origins set to the exact staging origin (plus the developer’s localhost origin when needed), and a browser API key restricted to the same origins and Google Picker API.
- Configure `GOOGLE_DOCS_ENABLED=1`, `GOOGLE_DOCS_BROWSER_CLIENT_ID`, `GOOGLE_DOCS_BROWSER_API_KEY`, and `GOOGLE_DOCS_CLOUD_PROJECT_NUMBER`. The browser key, client ID and project number identify the frontend; never expose any OAuth client secret. Pilot/staging test accounts belong in the consent screen's test audience.
- In **Report draft → Import from Google Docs**, the project owner selects a Google Doc and saves a PDF snapshot into the project. The team can see the saved report, including its figures and layout. No Drive listing by Threadline, no changes to the original, no Google token stored. Google describes `drive.file` as per-file access, which can technically allow edits; Threadline requests only GET operations. Format, image and layout claims need human verification.
- Before release, verify real consent + Picker using private synthetic docs, owner/member/teacher boundaries, identical import, edited document, rejected consent, mid-import edits, and final check results with the real model. Manual file upload still works.
- Automatic refresh is not part of this snapshot import. Add a separate offline-code grant and encrypted refresh credentials for a single selected document per project; provide a clear Disconnect, store exact last observed and checked versions, prevent duplicate concurrent reviews, and require confirmation before a service reads real team documents or sends their text to the model. Verify that scheduling works even when nobody has Threadline open. Track 15 minutes of observed stability, and consider a project-time-zone evening catch-up only if the doc changed.

[Google Picker setup](https://developers.google.com/workspace/drive/picker/guides/web-picker) · [Docs read endpoint](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/get)

## Import a shared link without Google sign-in

In **Report draft → Import from Google Docs → Import a Google Docs link**, the project owner can import a Google Docs link that is already accessible anonymously and permits PDF export. The owner must confirm sharing the saved report with the project team. Threadline does not change the source file's permissions or send content to ILMUcode until a person runs Final check. Use Picker or upload for private reports. A shared link can be forwarded beyond the team.

The current UI requests a PDF snapshot (up to 10 MB and 15 pages), not a text-only import. Final check includes separate page-by-page visual observations using the configured vision model and marks pages it could not inspect. Visual findings still need human review. A newer team draft blocks a stale import. Reimport the link after editing the original. Automated refresh remains separate and disabled on production.
