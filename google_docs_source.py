"""Read one explicitly selected Google Docs snapshot; never list Drive or write to Docs."""
import asyncio
from dataclasses import dataclass
from urllib.parse import parse_qs, urlsplit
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
    pdf: bytes = b""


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


async def fetch_selected_google_doc(doc_id, token, *, transport=None, include_visuals=False):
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
            if include_visuals:
                async with client.stream("GET", drive + "/export", params={"mimeType": "application/pdf"}) as response:
                    pdf = await read_google_pdf(response)
                report = None
            else:
                report = await _get_json(client, docs, includeTabsContent="true", suggestionsViewMode="PREVIEW_WITHOUT_SUGGESTIONS")
            after = await _get_json(client, drive, **args)
            if (report is not None and report.get("documentId") != doc_id) or after.get("id") != doc_id or after.get("trashed") or after.get("version") != revision:
                raise HTTPException(409, "The Google Doc changed during import. Wait for edits to finish and try again.")
            title = " ".join(str(after.get("name") or "Google Docs report").split())[:175]
            if include_visuals:
                return GoogleDocSnapshot("", "partial", title + ".pdf", pdf)
            content, status = _text_snapshot(report)
            return GoogleDocSnapshot(content, status, title)
    except (ValueError, RecursionError, httpx.HTTPError):
        raise HTTPException(502, "Google Docs could not be read right now") from None

def parse_google_docs_share_link(url):
    """Return only the Google document ID and optional resource key, never a target URL."""
    if any(ord(c) < 33 or ord(c) == 127 for c in url):
        raise HTTPException(422, "Paste a valid Google Docs sharing link")
    try:
        parsed = urlsplit(url)
        doc = re.fullmatch(r"/document/(?:u/[0-9]+/)?d/([A-Za-z0-9_-]{15,160})(?:/(?:edit|view|preview))?/?", parsed.path)
        values = parse_qs(parsed.query, keep_blank_values=True, max_num_fields=20)
        keys = values.get("resourcekey", [])
    except ValueError:
        doc, keys, parsed = None, [], None
    if not doc or parsed.scheme != "https" or parsed.netloc != "docs.google.com":
        raise HTTPException(422, "Paste a Google Docs link such as https://docs.google.com/document/d/…/edit")
    if len(keys) > 1 or (keys and not re.fullmatch(r"[A-Za-z0-9_-]{1,160}", keys[0])):
        raise HTTPException(422, "The Google Docs sharing link is not valid")
    return doc[1], keys[0] if keys else ""


async def read_google_pdf(response):
    if response.status_code in {401, 403, 404}:
        raise HTTPException(422, "Cannot read this Google Doc. Check access and download permissions, or upload a PDF.")
    if response.status_code == 429 or response.status_code >= 500:
        raise HTTPException(502, "Google Docs could not be read right now. Try again later.")
    mime = response.headers.get("content-type", "").split(";")[0].strip().lower()
    if response.status_code != 200 or mime != "application/pdf":
        raise HTTPException(422, "Google did not provide a readable PDF. Check document access or upload a PDF.")
    raw = bytearray()
    async for chunk in response.aiter_bytes():
        if len(raw) + len(chunk) > 10 * 1024 * 1024:
            raise HTTPException(413, "Google Doc exceeds the 10 MB PDF limit")
        raw.extend(chunk)
    if not raw.startswith(b"%PDF-"):
        raise HTTPException(422, "Google did not provide a valid PDF")
    return bytes(raw)


async def fetch_shared_google_doc(doc_id, resource_key="", *, transport=None, include_visuals=False):
    """Anonymous, bounded plain-text export; never sends Google or Threadline credentials."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{15,160}", doc_id):
        raise HTTPException(422, "Invalid Google Docs document ID")
    params = {"format": "pdf" if include_visuals else "txt"}
    if resource_key:
        params["resourcekey"] = resource_key
    url = f"https://docs.google.com/document/d/{doc_id}/export"
    try:
        async with asyncio.timeout(15), httpx.AsyncClient(
            timeout=8, follow_redirects=False, transport=transport, trust_env=False
        ) as client:
            for hop in range(2):
                async with client.stream("GET", url, params=params, headers={"Accept": "application/pdf" if include_visuals else "text/plain"}) as response:
                    if response.status_code in {301, 302, 303, 307, 308}:
                        target = urlsplit(response.headers.get("location", ""))
                        if hop or target.scheme != "https" or not re.fullmatch(
                            (r"doc-[a-z0-9-]+-(?:docs|docspdf|docstext)\.googleusercontent\.com" if include_visuals else r"doc-[a-z0-9-]+-docstext\.googleusercontent\.com"), target.netloc
                        ):
                            break
                        url, params = target.geturl(), None
                        continue
                    if include_visuals:
                        pdf = await read_google_pdf(response)
                        return GoogleDocSnapshot("", "partial", "Google Docs shared report.pdf", pdf)
                    if response.status_code == 429 or response.status_code >= 500:
                        raise HTTPException(502, "Google Docs could not be read right now. Try again later.")
                    if response.status_code != 200 or response.headers.get("content-type","").split(";")[0].strip().lower() != "text/plain":
                        break
                    raw = bytearray()
                    async for chunk in response.aiter_bytes():
                        if len(raw) + len(chunk) > MAX_TEXT * 4 + 3:
                            raise HTTPException(413, "Google Doc is too large to import")
                        raw.extend(chunk)
                    content = raw.decode("utf-8-sig").strip()
                    if not content or "\x00" in content:
                        raise HTTPException(422, "This Google Doc has no readable text")
                    if len(content) > MAX_TEXT:
                        raise HTTPException(413, "Google Doc is too large to import")
                    return GoogleDocSnapshot(content, "partial", "Google Docs shared report")
    except (ValueError, TimeoutError, httpx.HTTPError):
        raise HTTPException(502, "Google Docs could not be read right now. Try again later.") from None
    raise HTTPException(422, "Cannot read this Google Doc. Allow Anyone with the link and downloads, or upload the report instead.")
