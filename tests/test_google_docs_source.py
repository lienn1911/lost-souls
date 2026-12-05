import unittest

import httpx
from fastapi import HTTPException

from google_docs_source import fetch_selected_google_doc, fetch_shared_google_doc, parse_google_docs_share_link, GOOGLE_DOC


DOC = "synthetic-doc-id-12345"
META = {"id": DOC, "name": "Campus report", "version": "42", "mimeType": GOOGLE_DOC, "trashed": False}

def tab(text, children=None, visual=False):
    elements = [{"textRun": {"content": text}}]
    if visual:
        elements.append({"inlineObjectElement": {"inlineObjectId": "chart"}})
    return {"documentTab": {"body": {"content": [{"paragraph": {"elements": elements}}]}},
            "childTabs": children or []}


class SelectedGoogleDoc(unittest.IsolatedAsyncioTestCase):
    async def test_visual_picker_exports_only_selected_file(self):
        paths = []
        def handle(request):
            paths.append(request.url.path)
            self.assertEqual(request.headers["Authorization"], "Bearer fake-test-credential")
            if request.url.path.endswith("/export"):
                self.assertEqual(request.url.params["mimeType"], "application/pdf")
                return httpx.Response(200, content=b"%PDF-1.7 synthetic", headers={"content-type": "application/pdf"})
            return httpx.Response(200, json=META)
        snapshot = await fetch_selected_google_doc(DOC, "fake-test-credential", transport=httpx.MockTransport(handle), include_visuals=True)
        self.assertEqual(paths, [f"/drive/v3/files/{DOC}", f"/drive/v3/files/{DOC}/export", f"/drive/v3/files/{DOC}"])
        self.assertEqual(snapshot.pdf, b"%PDF-1.7 synthetic")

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


class SharedGoogleDoc(unittest.IsolatedAsyncioTestCase):
    async def test_visual_link_uses_anonymous_pdf_export(self):
        def handle(request):
            self.assertNotIn("Authorization", request.headers)
            self.assertEqual(request.url.params["format"], "pdf")
            return httpx.Response(200, content=b"%PDF-1.7 synthetic", headers={"content-type": "application/pdf"})
        snapshot = await fetch_shared_google_doc(DOC, transport=httpx.MockTransport(handle), include_visuals=True)
        self.assertEqual(snapshot.pdf, b"%PDF-1.7 synthetic")

    def test_only_accepts_canonical_docs_links(self):
        root = "https://docs.google.com/document/d/" + DOC
        self.assertEqual(parse_google_docs_share_link(root + "/edit?usp=sharing&resourcekey=0-key"), (DOC, "0-key"))
        for bad in (root.replace("docs.google.com", "example.com"),
                    root.replace("docs.google.com", "docs.google.com@127.0.0.1"),
                    root.replace("docs.google.com", "docs.google.com:443"),
                    root + "/export?format=txt", root + "/edit?resourcekey=a&resourcekey=b"):
            with self.subTest(bad=bad), self.assertRaises(HTTPException):
                parse_google_docs_share_link(bad)

    async def test_anonymous_export_and_redirect(self):
        calls = []
        def route(request):
            calls.append(request)
            self.assertNotIn("authorization", request.headers)
            self.assertNotIn("cookie", request.headers)
            if len(calls) == 1:
                self.assertEqual(request.url.host, "docs.google.com")
                self.assertEqual(request.url.path, f"/document/d/{DOC}/export")
                self.assertEqual(dict(request.url.params), {"format":"txt", "resourcekey":"0-key"})
                return httpx.Response(302, headers={"location":"https://doc-42-aa-docstext.googleusercontent.com/path?proof=signed"})
            self.assertEqual(dict(request.url.params), {"proof":"signed"})
            return httpx.Response(200, headers={"content-type":"text/plain; charset=utf-8"}, content=b"Sample report")
        report = await fetch_shared_google_doc(DOC, "0-key", transport=httpx.MockTransport(route))
        self.assertEqual((report.text, report.status, len(calls)), ("Sample report", "partial", 2))

    async def test_private_redirect_html_and_large_exports_fail_closed(self):
        for response, status in [
            (httpx.Response(302, headers={"location":"https://accounts.google.com/login"}), 422),
            (httpx.Response(302, headers={"location":"https://127.0.0.1/"}), 422),
            (httpx.Response(200, headers={"content-type":"text/html"}, content=b"Sign in"), 422),
            (httpx.Response(200, headers={"content-type":"text/plain"}, content=b"x"*160000), 413),
        ]:
            calls = []
            def route(request):
                calls.append(request)
                return response
            with self.assertRaises(HTTPException) as err:
                await fetch_shared_google_doc(DOC, transport=httpx.MockTransport(route))
            self.assertEqual(err.exception.status_code, status)
            self.assertEqual(len(calls), 1)
