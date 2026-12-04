import unittest

import httpx
from fastapi import HTTPException

from google_docs_source import fetch_selected_google_doc, GOOGLE_DOC


DOC = "synthetic-doc-id-12345"
META = {"id": DOC, "name": "Campus report", "version": "42", "mimeType": GOOGLE_DOC, "trashed": False}

def tab(text, children=None, visual=False):
    elements = [{"textRun": {"content": text}}]
    if visual:
        elements.append({"inlineObjectElement": {"inlineObjectId": "chart"}})
    return {"documentTab": {"body": {"content": [{"paragraph": {"elements": elements}}]}},
            "childTabs": children or []}


class SelectedGoogleDoc(unittest.IsolatedAsyncioTestCase):
    async def test_reads_only_selected_doc_with_nested_tabs(self):
        calls = []
        def handle(request):
            calls.append((request.method, request.url.host, request.url.path))
            self.assertEqual(request.headers["Authorization"], "Bearer fake-test-credential")
            if request.url.host == "docs.googleapis.com":
                self.assertEqual(request.url.params["includeTabsContent"], "true")
                return httpx.Response(200, json={"documentId":DOC, "tabs":[tab("Introduction.\n", [tab("Appendix text.\n", visual=True)])]})
            return httpx.Response(200, json=META)
        snapshot = await fetch_selected_google_doc(DOC, "fake-test-credential", transport=httpx.MockTransport(handle))
        self.assertEqual(snapshot.text, "Introduction.\nAppendix text.")
        self.assertEqual(snapshot.status, "partial")
        self.assertEqual(calls, [("GET", "www.googleapis.com", f"/drive/v3/files/{DOC}"),
                                 ("GET", "docs.googleapis.com", f"/v1/documents/{DOC}"),
                                 ("GET", "www.googleapis.com", f"/drive/v3/files/{DOC}")])

    async def test_rejects_a_revision_change_during_read(self):
        responses = iter([META, {"documentId":DOC, "tabs":[tab("Contents")]}, {**META, "version":"43"}])
        with self.assertRaises(HTTPException) as e:
            await fetch_selected_google_doc(DOC, "fake-test-credential", transport=httpx.MockTransport(
                lambda request: httpx.Response(200, json=next(responses))))
        self.assertEqual(e.exception.status_code, 409)

    async def test_refuses_redirect_without_forwarding_token(self):
        seen = []
        def handle(request):
            seen.append(request.url.host)
            return httpx.Response(302, headers={"location": "https://example.com/"})
        with self.assertRaises(HTTPException) as e:
            await fetch_selected_google_doc(DOC, "fake-test-credential", transport=httpx.MockTransport(handle))
        self.assertEqual(e.exception.status_code, 502)
        self.assertEqual(seen, ["www.googleapis.com"])

    async def test_rejects_inaccessible_or_wrong_file_before_reading(self):
        for response in [httpx.Response(403), httpx.Response(200, json={**META, "mimeType":"application/pdf"})]:
            calls = []
            def handle(request):
                calls.append(request)
                return response
            with self.assertRaises(HTTPException) as e:
                await fetch_selected_google_doc(DOC, "fake-test-credential", transport=httpx.MockTransport(handle))
            self.assertEqual(e.exception.status_code, 422)
            self.assertEqual(len(calls), 1)
