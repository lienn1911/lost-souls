"""Offline tests for the school OneDrive pilot; credentials and file data are fake."""
import io
import unittest
from zipfile import ZipFile

import httpx

from onedrive_word import SelectedWord, WordReadError, probe, read_version, review_due

ITEM = SelectedWord("b!school-drive", "sample-item")
TOKEN = "test-token"


def docx_fixture():
    target = io.BytesIO()
    with ZipFile(target, "w") as doc:
        doc.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Synthetic methods section.</w:t></w:r></w:p></w:body></w:document>')
    return target.getvalue()


DOCX = docx_fixture()


class SchoolOneDriveTests(unittest.IsolatedAsyncioTestCase):
    def client(self, *, tags=("v1", "v1"), redirect="https://school.sharepoint.com/example", status=200, name="sample.docx"):
        revisions = iter(tags)
        self.requests = []

        def handle(request):
            self.requests.append(request)
            if request.url.host == "graph.microsoft.com":
                self.assertEqual(request.headers.get("authorization"), "Bearer " + TOKEN)
                if request.url.path.endswith("/content"):
                    return httpx.Response(302, headers={"Location": redirect})
                return httpx.Response(status, json={"id": ITEM.item_id, "name": name, "size":len(DOCX), "eTag":next(revisions), "file":{}})
            self.assertEqual(request.url.host, "school.sharepoint.com")
            self.assertNotIn("authorization", request.headers)
            self.assertNotIn("cookie", request.headers)
            return httpx.Response(200, content=DOCX)

        return httpx.AsyncClient(transport=httpx.MockTransport(handle), cookies={"fake_cookie":"fake"})

    async def test_reads_exact_revision_without_forwarding_credentials(self):
        async with self.client() as client:
            self.assertEqual(await read_version(client, ITEM, TOKEN, "v1"), DOCX)
        self.assertEqual(len(self.requests),4)

    async def test_document_change_after_download_is_not_accepted(self):
        async with self.client(tags=("v1","v2")) as client:
            with self.assertRaisesRegex(WordReadError,"changed during"):
                await read_version(client, ITEM, TOKEN, "v1")

    async def test_changed_before_download_skips_body(self):
        async with self.client(tags=("v2",)) as client:
            with self.assertRaisesRegex(WordReadError,"changed before"):
                await read_version(client, ITEM, TOKEN, "v1")
        self.assertEqual(len(self.requests),1)

    async def test_rejects_unexpected_provider_redirect(self):
        async with self.client(redirect="https://downloads.example.test/example") as client:
            with self.assertRaisesRegex(WordReadError,"unsupported download address"):
                await read_version(client, ITEM, TOKEN, "v1")
        self.assertEqual(len(self.requests),2)

    async def test_denied_file_and_non_word_file_are_not_read(self):
        async with self.client(status=403) as client:
            with self.assertRaisesRegex(WordReadError,"Unable to read"):
                await probe(client, ITEM, TOKEN)
        async with self.client(name="test.pdf") as client:
            with self.assertRaisesRegex(WordReadError,"Choose a Word"):
                await probe(client, ITEM, TOKEN)

    def test_waits_15_minutes_and_does_not_repeat_checked_version(self):
        self.assertFalse(review_due("v2","v1",1000,1899))
        self.assertTrue(review_due("v2","v1",1000,1900))
        self.assertFalse(review_due("v2","v2",1000,2500))

    def test_keeps_selection_as_item_ids_not_arbitrary_urls(self):
        with self.assertRaises(ValueError):
            SelectedWord("https://school.sharepoint.com", "sample-item")
