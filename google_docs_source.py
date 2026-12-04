"""Read one explicitly selected Google Docs snapshot; never list Drive or write to Docs."""
from dataclasses import dataclass
import json
import re

import httpx
from fastapi import HTTPException

MAX_JSON = 8 * 1024 * 1024
MAX_TEXT = 150000
GOOGLE_DOC = "application/vnd.google-apps.document"


@dataclass(frozen=True)
class GoogleDocSnapshot:
    text: str
    status: str
    title: str


async def _get_json(client, url, **params):
    async with client.stream("GET", url, params=params) as res:
        if res.status_code in {401, 403, 404}:
            raise HTTPException(422, "Google did not grant read access to that document. Reconnect or choose another file.")
        if res.status_code != 200:
            raise HTTPException(502, "Google Docs could not be read right now")
        body = bytearray()
        async for chunk in res.aiter_bytes():
            if len(body) + len(chunk) > MAX_JSON:
                raise HTTPException(413, "Google Doc is too large to import")
            body.extend(chunk)
    data = json.loads(body)
    if not isinstance(data, dict):
        raise ValueError("Invalid provider response")
    return data


def _text_snapshot(document):
    pieces = []
    partial = False

    def visit(value, depth=0):
        nonlocal partial
        if depth > 70:
            raise ValueError("Document is too deeply nested")
        if isinstance(value, list):
            for item in value:
                visit(item, depth + 1)
        elif isinstance(value, dict):
            run = value.get("textRun")
            if isinstance(run, dict) and isinstance(run.get("content"), str):
                pieces.append(run["content"])
                return
            for key in ("tabs", "documentTab", "childTabs", "body", "content", "paragraph", "elements",
                        "table", "tableRows", "tableCells", "tableOfContents"):
                if key in value:
                    visit(value[key], depth + 1)
            if any(value.get(k) for k in ("inlineObjectElement", "positionedObjectIds", "equation",
                                        "footnoteReference", "person", "richLink", "headers", "footers", "footnotes",
                                        "autoText", "dateElement")):
                partial = True

    visit(document)
    text = "".join(pieces).strip()
    if not text or len(text) > MAX_TEXT or "\x00" in text:
        raise HTTPException(422, "No readable report text, or report is too large")
    return text, "partial" if partial else "ready"


async def fetch_selected_google_doc(doc_id, token, *, transport=None):
    if not re.fullmatch(r"[A-Za-z0-9_-]{15,160}", doc_id):
        raise HTTPException(400, "Invalid document ID")
    drive = f"https://www.googleapis.com/drive/v3/files/{doc_id}"
    docs = f"https://docs.googleapis.com/v1/documents/{doc_id}"
    try:
        async with httpx.AsyncClient(timeout=12, follow_redirects=False, transport=transport,
                                     headers={"Authorization": "Bearer " + token}) as client:
            args = {"fields": "id,name,version,mimeType,trashed", "supportsAllDrives": "true"}
            before = await _get_json(client, drive, **args)
            if before.get("id") != doc_id or before.get("mimeType") != GOOGLE_DOC or before.get("trashed"):
                raise HTTPException(422, "Choose an active Google Docs document")
            revision = before.get("version")
            if not isinstance(revision, (str, int)) or not str(revision).isdigit():
                raise HTTPException(502, "Google did not provide a stable version")
            report = await _get_json(client, docs, includeTabsContent="true", suggestionsViewMode="PREVIEW_WITHOUT_SUGGESTIONS")
            after = await _get_json(client, drive, **args)
            if report.get("documentId") != doc_id or after.get("id") != doc_id or after.get("trashed") or after.get("version") != revision:
                raise HTTPException(409, "The Google Doc changed during import. Wait for edits to finish and try again.")
            content, status = _text_snapshot(report)
            title = " ".join(str(after.get("name") or "Google Docs report").split())[:180]
            return GoogleDocSnapshot(content, status, title)
    except (ValueError, RecursionError, httpx.HTTPError):
        raise HTTPException(502, "Google Docs could not be read right now") from None
