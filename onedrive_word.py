"""Read-only Microsoft Graph adapter for a previously selected school Word file.

Does not store tokens, acquire consent, run on startup, or call the AI.
"""
from dataclasses import dataclass
import re
from urllib.parse import quote, urlsplit

import httpx

GRAPH = "https://graph.microsoft.com/v1.0"
MAX_DOCX_BYTES = 10 * 1024 * 1024
QUIET_SECONDS = 15 * 60


class WordReadError(RuntimeError):
    """A bounded failure category suitable for displaying without secrets."""


@dataclass(frozen=True)
class SelectedWord:
    drive_id: str
    item_id: str

    def __post_init__(self):
        for value in (self.drive_id, self.item_id):
            if not re.fullmatch(r"[A-Za-z0-9_!.-]{1,256}", value) or value in (".", ".."):
                raise ValueError("Invalid OneDrive file selection")

    @property
    def url(self):
        return f"{GRAPH}/drives/{quote(self.drive_id, safe='')}/items/{quote(self.item_id, safe='')}"


@dataclass(frozen=True)
class WordVersion:
    name: str
    etag: str
    size: int


def review_due(observed_revision, checked_revision, observed_at, now):
    return bool(observed_revision and observed_revision != checked_revision and now - observed_at >= QUIET_SECONDS)


def _verify_http(status):
    if status in (401, 403, 404):
        raise WordReadError("Unable to read this Word file")
    if status == 429:
        raise WordReadError("OneDrive asked us to retry later")
    if status != 200:
        raise WordReadError("OneDrive could not read this version")


async def probe(client, item, access_token):
    try:
        response = await client.get(item.url, params={"$select": "id,name,size,eTag,file"}, headers={"Authorization": f"Bearer {access_token}"}, follow_redirects=False, auth=None)
        _verify_http(response.status_code)
        data = response.json()
        name, etag, size = data.get("name"), data.get("eTag"), data.get("size")
        if data.get("id") != item.item_id or not isinstance(data.get("file"), dict) or not isinstance(name, str) or not name.lower().endswith(".docx"):
            raise WordReadError("Choose a Word .docx file")
        if type(size) is not int or not 0 < size <= MAX_DOCX_BYTES:
            raise WordReadError("Word file exceeds the size limit or is empty")
        if not isinstance(etag, str) or not etag.strip() or len(etag) > 512:
            raise WordReadError("Unable to identify the Word revision")
        return WordVersion(name, etag, size)
    except (httpx.HTTPError, ValueError, AttributeError) as exc:
        raise WordReadError("Unable to check OneDrive right now") from None


def _school_download_url(location):
    try:
        parts = urlsplit(location)
        host = parts.hostname or ""
        if parts.scheme != "https" or not host.endswith(".sharepoint.com") or parts.username is not None or parts.password is not None or parts.port not in (443, None) or parts.fragment:
            raise WordReadError("OneDrive returned an unsupported download address")
        return location
    except ValueError:
        raise WordReadError("OneDrive returned an unsupported download address") from None


async def _read_bytes(response):
    limit = response.headers.get("Content-Length")
    if limit and (not limit.isdigit() or int(limit) > MAX_DOCX_BYTES):
        raise WordReadError("Word file exceeds the size limit")
    content = bytearray()
    async for chunk in response.aiter_bytes(chunk_size=65536):
        content.extend(chunk)
        if len(content) > MAX_DOCX_BYTES:
            raise WordReadError("Word file exceeds the size limit")
    if not content.startswith(b"PK\x03\x04"):
        raise WordReadError("OneDrive did not return a Word document")
    return bytes(content)


async def read_version(client, item, access_token, expected_etag):
    before = await probe(client, item, access_token)
    if before.etag != expected_etag:
        raise WordReadError("The Word file changed before the check")
    try:
        location = None
        async with client.stream("GET", item.url + "/content", headers={"Authorization": f"Bearer {access_token}"}, follow_redirects=False, auth=None) as response:
            if response.status_code == 302:
                location = _school_download_url(response.headers.get("Location", ""))
            else:
                _verify_http(response.status_code)
                content = await _read_bytes(response)
        if location:
            # Build a plain request: never inherit the Graph token, cookies, or client headers.
            request = httpx.Request("GET", location)
            download = await client.send(request, stream=True, follow_redirects=False, auth=None)
            try:
                _verify_http(download.status_code)
                content = await _read_bytes(download)
            finally:
                await download.aclose()
    except httpx.HTTPError:
        raise WordReadError("Unable to download the Word version") from None
    after = await probe(client, item, access_token)
    if after.etag != before.etag:
        raise WordReadError("The Word file changed during the check")
    return content
