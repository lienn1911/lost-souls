"""End-to-end API checks with a fake ILMU response; no network or secret needed."""
import os
import json
import asyncio
import io
import secrets
import zipfile
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit, urlunsplit

os.environ["THREADLINE_DATA_DIR"] = tempfile.mkdtemp(prefix="threadline-test-")

from fastapi.testclient import TestClient
import server


async def fake_ilmu(messages, model=server.TEXT_MODEL, json_mode=True):
    prompt = messages[0]["content"]
    if "Extract explicit requirements" in prompt:
        return {"requirements": [{"text": "Include a clear research question.", "source_quote": "Include a clear research question."}]}
    requirement_id = json.loads(messages[1]["content"])["requirements"][0]["id"]
    return {"items": [{"requirement_id": requirement_id, "status": "evidence_found", "evidence_quote": "research question", "reason": "The draft names it.", "question": "Is it sufficiently clear?"}]}


class ApiFlow(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(server.app)
        self.member = TestClient(server.app)
        self.other = TestClient(server.app)
        suffix = str(server.now()) + str(id(self))
        self.client.post("/api/auth/register", json={"name": "Aisha", "email": f"a{suffix}@example.com", "password": "long-password-1"}).raise_for_status()
        self.member.post("/api/auth/register", json={"name": "Daniel", "email": f"d{suffix}@example.com", "password": "long-password-2"}).raise_for_status()
        self.other.post("/api/auth/register", json={"name": "Outsider", "email": f"o{suffix}@example.com", "password": "long-password-3"}).raise_for_status()

    def test_shared_project_permissions_and_ai_checks(self):
        project_id = self.client.post("/api/projects", json={"name": "Research report", "course": "SOC 2104", "deadline": "2026-12-08"}).json()["id"]
        self.assertEqual(self.other.get(f"/api/projects/{project_id}").status_code, 403)
        p = self.client.get(f"/api/projects/{project_id}").json()
        joined = self.member.post(f"/api/join/{p['invite_code']}")
        self.assertEqual(joined.status_code, 200)
        source = self.client.post(f"/api/projects/{project_id}/sources", data={"kind": "brief", "text": "Include a clear research question."})
        self.assertEqual(source.status_code, 200)
        self.assertEqual(self.other.post(f"/api/projects/{project_id}/sources", data={"kind": "brief", "text": "No"}).status_code, 403)
        with patch.object(server, "ilmu", fake_ilmu):
            proposed = self.client.post(f"/api/projects/{project_id}/requirements/suggest")
            self.assertEqual(proposed.json()["added"], 1)
            requirement_id = self.client.get(f"/api/projects/{project_id}").json()["requirements"][0]["id"]
            member_id = self.member.get("/api/auth/me").json()["id"]
            self.member.patch(f"/api/projects/{project_id}/requirements/{requirement_id}", json={"text": "Include a clear research question.", "confirmed": True}).raise_for_status()
            task = self.client.post(f"/api/projects/{project_id}/tasks", json={"title": "Draft introduction", "owner_id": member_id, "participant_ids": [member_id], "requirement_id": requirement_id, "due": "2026-12-04"})
            self.assertEqual(task.status_code, 200)
            task_id = task.json()["id"]
            self.member.patch(f"/api/projects/{project_id}/tasks/{task_id}", json={"status": "Submitted", "evidence": "Our research question is clear."}).raise_for_status()
            self.client.post(f"/api/projects/{project_id}/tasks/{task_id}/comments", json={"content": "Please add the reason it matters."}).raise_for_status()
            issue_id = self.member.post(f"/api/projects/{project_id}/tasks/{task_id}/issues", json={"content": "The method needs a citation."}).json()["id"]
            self.client.patch(f"/api/projects/{project_id}/issues/{issue_id}", json={"resolved": True}).raise_for_status()
            self.client.post(f"/api/projects/{project_id}/sources", data={"kind": "report", "text": "The research question is clear."}).raise_for_status()
            check = self.member.post(f"/api/projects/{project_id}/checks", data={"kind": "final"})
            self.assertEqual(check.status_code, 200)
            self.assertEqual(check.json()["items"][0]["status"], "evidence_found")
        shared = self.member.get(f"/api/projects/{project_id}").json()
        self.assertEqual(shared["tasks"][0]["status"], "Submitted")
        self.assertEqual(len(shared["comments"]), 1)
        self.assertEqual(len(shared["checks"]), 1)
        self.assertEqual(shared["tasks"][0]["participants"][0]["id"], member_id)
        self.assertEqual(shared["issues"][0]["resolved"], 1)
        self.assertIn("check_run", [entry["action"] for entry in shared["activity"]])

    def test_teacher_cannot_read_drafts_or_edit(self):
        teacher = TestClient(server.app)
        teacher.post("/api/auth/register", json={"name": "Teacher", "email": "teacher@example.com", "password": "long-password-4"}).raise_for_status()
        project_id = self.client.post("/api/projects", json={"name": "Group work"}).json()["id"]
        self.client.post(f"/api/projects/{project_id}/sources", data={"kind": "brief", "text": "Private assignment draft"}).raise_for_status()
        self.client.post(f"/api/projects/{project_id}/teacher-invite", json={"email": "teacher@example.com"}).raise_for_status()
        view = teacher.get(f"/api/projects/{project_id}").json()
        self.assertEqual(view["sources"], [])
        self.assertEqual(view["requirements"], [])
        self.assertEqual(teacher.post(f"/api/projects/{project_id}/tasks", json={"title": "Cannot edit"}).status_code, 403)

    def test_document_extraction(self):
        docx = io.BytesIO()
        with zipfile.ZipFile(docx, "w") as archive:
            archive.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Research question</w:t></w:r></w:p></w:body></w:document>')
        self.assertIn("Research question", asyncio.run(server.extract_file("report.docx", docx.getvalue())))
        pdf = server.fitz.open()
        page = pdf.new_page()
        page.insert_text((72, 72), "Methodology and evidence are explained in this report.")
        self.assertIn("Methodology", asyncio.run(server.extract_file("report.pdf", pdf.tobytes())))

    def test_teacher_only_sees_explicitly_shared_progress_and_links(self):
        teacher = TestClient(server.app)
        teacher.post("/api/auth/register", json={"name": "Teacher", "email": f"teacher-{server.now()}-{id(self)}@example.com", "password": "long-password-4"}).raise_for_status()
        project_id = self.client.post("/api/projects", json={"name": "Group work"}).json()["id"]
        hidden = self.client.post(f"/api/projects/{project_id}/tasks", json={"title": "Private draft"}).json()["id"]
        shared = self.client.post(f"/api/projects/{project_id}/tasks", json={"title": "Shared milestone", "teacher_visible": True}).json()["id"]
        self.client.post(f"/api/projects/{project_id}/resources", json={"name": "Internal notes", "url": "https://example.com/private"}).raise_for_status()
        self.client.post(f"/api/projects/{project_id}/resources", json={"name": "Shared report", "url": "https://example.com/report", "teacher_visible": True}).raise_for_status()
        email = teacher.get("/api/auth/me").json()["email"]
        self.client.post(f"/api/projects/{project_id}/teacher-invite", json={"email": email}).raise_for_status()
        view = teacher.get(f"/api/projects/{project_id}").json()
        self.assertEqual([t["title"] for t in view["tasks"]], ["Shared milestone"])
        self.assertEqual([r["name"] for r in view["resources"]], ["Shared report"])
        self.assertEqual(view["sources"], [])
        self.assertEqual(view["requirements"], [])
        self.assertEqual(teacher.patch(f"/api/projects/{project_id}/tasks/{shared}", json={"status": "Submitted"}).status_code, 403)
        self.client.patch(f"/api/projects/{project_id}/tasks/{hidden}", json={"teacher_visible": True}).raise_for_status()
        self.assertEqual(len(teacher.get(f"/api/projects/{project_id}").json()["tasks"]), 2)

    def test_evidence_upload_and_stale_checks(self):
        project_id = self.client.post("/api/projects", json={"name": "Report project"}).json()["id"]
        requirement_id = self.client.post(f"/api/projects/{project_id}/requirements", json={"text": "Explain the method", "confirmed": True}).json()["id"]
        task_id = self.client.post(f"/api/projects/{project_id}/tasks", json={"title": "Write method", "requirement_id": requirement_id}).json()["id"]
        upload = self.client.post(f"/api/projects/{project_id}/tasks/{task_id}/evidence-file", files={"file": ("notes.txt", b"The research question explains the method.", "text/plain")})
        self.assertEqual(upload.status_code, 200)
        self.assertIn("notes.txt", self.client.get(f"/api/projects/{project_id}").json()["tasks"][0]["evidence"])
        with patch.object(server, "ilmu", fake_ilmu):
            self.client.post(f"/api/projects/{project_id}/checks", data={"kind": "task", "task_id": task_id}).raise_for_status()
            self.client.post(f"/api/projects/{project_id}/sources", data={"kind": "report", "text": "The research question explains the method."}).raise_for_status()
            self.client.post(f"/api/projects/{project_id}/checks", data={"kind": "final"}).raise_for_status()
        before = self.client.get(f"/api/projects/{project_id}").json()
        self.assertTrue(all(not check["stale"] for check in before["checks"]))
        self.client.patch(f"/api/projects/{project_id}/requirements/{requirement_id}", json={"text": "Explain the method and limitations", "confirmed": True}).raise_for_status()
        after_requirement_edit = self.client.get(f"/api/projects/{project_id}").json()
        self.assertTrue(all(check["stale"] for check in after_requirement_edit["checks"]))
        self.client.patch(f"/api/projects/{project_id}/tasks/{task_id}", json={"evidence": "A revised method."}).raise_for_status()
        self.client.post(f"/api/projects/{project_id}/sources", data={"kind": "report", "text": "A revised method."}).raise_for_status()
        after = self.client.get(f"/api/projects/{project_id}").json()
        self.assertTrue(all(check["stale"] for check in after["checks"]))

    def test_validation_and_owner_clear(self):
        self.assertEqual(self.client.post("/api/projects", json={"name": "  "}).status_code, 400)
        self.assertEqual(self.client.post("/api/projects", json={"name": "Valid", "deadline": "not-a-date"}).status_code, 400)
        project_id = self.client.post("/api/projects", json={"name": "Valid"}).json()["id"]
        self.assertEqual(self.client.post(f"/api/projects/{project_id}/requirements", json={"text": "   "}).status_code, 400)
        self.assertEqual(self.client.post(f"/api/projects/{project_id}/tasks", json={"title": "  "}).status_code, 400)
        outsider_id = self.other.get("/api/auth/me").json()["id"]
        self.assertEqual(self.client.post(f"/api/projects/{project_id}/tasks", json={"title": "Wrong participant", "participant_ids": [outsider_id]}).status_code, 400)
        member_id = self.client.get("/api/auth/me").json()["id"]
        task_id = self.client.post(f"/api/projects/{project_id}/tasks", json={"title": "Assigned", "owner_id": member_id}).json()["id"]
        self.client.patch(f"/api/projects/{project_id}/tasks/{task_id}", json={"owner_id": None}).raise_for_status()
        self.assertIsNone(self.client.get(f"/api/projects/{project_id}").json()["tasks"][0]["owner_id"])

    def test_ai_malformed_output_and_unconfirmed_requirement(self):
        project_id = self.client.post("/api/projects", json={"name": "AI validation"}).json()["id"]
        self.client.post(f"/api/projects/{project_id}/sources", data={"kind": "brief", "text": "Include a clear research question."}).raise_for_status()
        with patch.object(server, "ilmu", return_value=[]):
            self.assertEqual(self.client.post(f"/api/projects/{project_id}/requirements/suggest").status_code, 502)
        with patch.object(server, "ilmu", fake_ilmu):
            self.assertEqual(self.client.post(f"/api/projects/{project_id}/requirements/suggest").json()["added"], 1)
            self.assertEqual(self.client.post(f"/api/projects/{project_id}/requirements/suggest").json()["added"], 0)
        requirement_id = self.client.get(f"/api/projects/{project_id}").json()["requirements"][0]["id"]
        self.assertEqual(self.client.post(f"/api/projects/{project_id}/tasks", json={"title": "Cannot link yet", "requirement_id": requirement_id}).status_code, 400)
        task_id = self.client.post(f"/api/projects/{project_id}/tasks", json={"title": "Independent work", "evidence": "Research question"}).json()["id"]
        with patch.object(server, "ilmu", return_value=[]):
            self.assertEqual(self.client.post(f"/api/projects/{project_id}/checks", data={"kind": "task", "task_id": task_id}).status_code, 400)
        self.client.patch(f"/api/projects/{project_id}/requirements/{requirement_id}", json={"text": "Include a clear research question.", "confirmed": True}).raise_for_status()
        with patch.object(server, "ilmu", return_value=[]):
            self.assertEqual(self.client.post(f"/api/projects/{project_id}/checks", data={"kind": "task", "task_id": task_id}).status_code, 502)

    def test_logout_invalidates_session(self):
        email = self.client.get("/api/auth/me").json()["email"]
        self.client.post("/api/auth/logout").raise_for_status()
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)
        self.assertEqual(self.client.post("/api/auth/login", json={"email": email, "password": "wrong"}).status_code, 401)
        self.client.post("/api/auth/login", json={"email": email, "password": "long-password-1"}).raise_for_status()
        self.assertEqual(self.client.get("/api/auth/me").status_code, 200)

    def test_postgres_sql_adapter(self):
        class Cursor:
            rowcount = 1
            def fetchone(self):
                return {"id": 42}
        class Connection:
            def __init__(self):
                self.calls = []
            def execute(self, sql, params=()):
                self.calls.append((sql, params))
                return Cursor()
        connection = Connection()
        db = server.PostgresConnection(connection)
        inserted = db.execute("INSERT INTO tasks(title) VALUES(?)", ("Draft",))
        self.assertEqual(inserted.lastrowid, 42)
        self.assertEqual(connection.calls[-1], ("INSERT INTO tasks(title) VALUES(%s) RETURNING id", ("Draft",)))
        db.execute("INSERT OR IGNORE INTO members VALUES(?,?,?)", (1, 2, "member"))
        self.assertEqual(connection.calls[-1][0], "INSERT INTO members VALUES(%s,%s,%s) ON CONFLICT DO NOTHING")
        db.executescript("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT);")
        self.assertIn("INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY", connection.calls[-1][0])

    def test_project_management_and_member_removal(self):
        project_id = self.client.post("/api/projects", json={"name": "Original"}).json()["id"]
        old_code = self.client.get(f"/api/projects/{project_id}").json()["invite_code"]
        self.member.post(f"/api/join/{old_code}").raise_for_status()
        member_id = self.member.get("/api/auth/me").json()["id"]
        task_id = self.client.post(f"/api/projects/{project_id}/tasks", json={"title": "Assigned", "owner_id": member_id, "participant_ids": [member_id]}).json()["id"]
        self.assertEqual(self.member.patch(f"/api/projects/{project_id}", json={"name": "No"}).status_code, 403)
        self.client.patch(f"/api/projects/{project_id}", json={"name": "Updated", "deadline": "2026-12-09"}).raise_for_status()
        self.assertEqual(self.client.get(f"/api/projects/{project_id}").json()["name"], "Updated")
        self.assertEqual(self.client.patch(f"/api/projects/{project_id}", json={"name": "   "}).status_code, 400)
        new_code = self.client.post(f"/api/projects/{project_id}/rotate-invite").json()["invite_code"]
        self.assertNotEqual(old_code, new_code)
        self.assertEqual(self.other.post(f"/api/join/{old_code}").status_code, 404)
        self.assertEqual(self.member.delete(f"/api/projects/{project_id}/members/{member_id}").status_code, 403)
        self.client.delete(f"/api/projects/{project_id}/members/{member_id}").raise_for_status()
        task = self.client.get(f"/api/projects/{project_id}").json()["tasks"][0]
        self.assertEqual(task["id"], task_id)
        self.assertIsNone(task["owner_id"])
        self.assertEqual(task["participants"], [])
        self.assertEqual(self.member.get(f"/api/projects/{project_id}").status_code, 403)
        self.other.post(f"/api/join/{new_code}").raise_for_status()


    def test_postgres_duplicate_email_returns_409(self):
        """Under Postgres a duplicate signup must surface as 409, not a 500."""
        email = self.client.get("/api/auth/me").json()["email"]
        response = self.client.post("/api/auth/register", json={"name": "Dup", "email": email, "password": "long-password-9"})
        self.assertEqual(response.status_code, 409)


@unittest.skipUnless(os.environ.get("DATABASE_URL"), "DATABASE_URL not set; live PostgreSQL (Supabase) validation pending")
class PostgresEndToEnd(unittest.TestCase):
    """Runs the real project flow against DATABASE_URL when it is provided.

    Requires psycopg and a database where the schema can be created. When the
    environment variable is absent these tests are skipped, which does NOT
    count as proof that the live database works.
    """

    @classmethod
    def setUpClass(cls):
        import psycopg
        server.DATABASE_URL = os.environ["DATABASE_URL"]
        base = urlsplit(server.DATABASE_URL)
        cls.dbname = f"threadline_test_{secrets.token_hex(4)}"
        admin = psycopg.connect(
            dbname=(base.name or "postgres"),
            user=base.username, password=base.password,
            host=base.hostname, port=base.port,
            connect_timeout=10,
        )
        admin.autocommit = True
        admin.execute(f'CREATE DATABASE "{cls.dbname}"')
        admin.close()
        parsed = urlsplit(server.DATABASE_URL)
        cls.url = urlunsplit((parsed.scheme, f"{parsed.username}:{parsed.password}@{parsed.hostname}:{parsed.port}", f"/{cls.dbname}", "", ""))
        with psycopg.connect(cls.url) as conn:
            conn.execute("SELECT 1")

    @classmethod
    def tearDownClass(cls):
        import psycopg
        base = urlsplit(server.DATABASE_URL)
        admin = psycopg.connect(
            dbname=(base.name or "postgres"),
            user=base.username, password=base.password,
            host=base.hostname, port=base.port,
            connect_timeout=10,
        )
        admin.autocommit = True
        admin.execute(f"""
            SELECT pg_terminate_backend(pid) FROM pg_stat_activity
            WHERE datname = '{cls.dbname}' AND pid <> pg_backend_pid()
        """)
        admin.execute(f'DROP DATABASE IF EXISTS "{cls.dbname}"')
        admin.close()
        server.DATABASE_URL = ""

    def test_full_project_flow_on_postgres(self):
        with patch.object(server, "ilmu", fake_ilmu):
            owner = TestClient(server.app)
            member = TestClient(server.app)
            suffix = str(server.now()) + secrets.token_hex(3)
            owner.post("/api/auth/register", json={"name": "Owner", "email": f"pg-o{suffix}@example.com", "password": "long-password-1"}).raise_for_status()
            member.post("/api/auth/register", json={"name": "Peer", "email": f"pg-m{suffix}@example.com", "password": "long-password-2"}).raise_for_status()
            project_id = owner.post("/api/projects", json={"name": "PG flow", "deadline": "2026-12-20"}).json()["id"]
            invite = owner.get(f"/api/projects/{project_id}").json()["invite_code"]
            member.post(f"/api/join/{invite}").raise_for_status()
            owner.post(f"/api/projects/{project_id}/sources", data={"kind": "brief", "text": "Include a clear research question."}).raise_for_status()
            self.assertEqual(owner.post(f"/api/projects/{project_id}/requirements/suggest").json()["added"], 1)
            requirement_id = owner.get(f"/api/projects/{project_id}").json()["requirements"][0]["id"]
            member.patch(f"/api/projects/{project_id}/requirements/{requirement_id}", json={"text": "Include a clear research question.", "confirmed": True}).raise_for_status()
            member_id = member.get("/api/auth/me").json()["id"]
            task_id = owner.post(f"/api/projects/{project_id}/tasks", json={"title": "Draft intro", "owner_id": member_id, "participant_ids": [member_id], "requirement_id": requirement_id, "due": "2026-12-18"}).json()["id"]
            member.patch(f"/api/projects/{project_id}/tasks/{task_id}", json={"status": "Submitted", "evidence": "Our research question is clear."}).raise_for_status()
            owner.post(f"/api/projects/{project_id}/tasks/{task_id}/comments", json={"content": "Looks good."}).raise_for_status()
            member.post(f"/api/projects/{project_id}/tasks/{task_id}/issues", json={"content": "Add a citation."}).raise_for_status()
            owner.post(f"/api/projects/{project_id}/sources", data={"kind": "report", "text": "The research question is clear."}).raise_for_status()
            check = owner.post(f"/api/projects/{project_id}/checks", data={"kind": "final"})
            self.assertEqual(check.status_code, 200)
            view = owner.get(f"/api/projects/{project_id}").json()
            self.assertEqual(view["tasks"][0]["status"], "Submitted")
            self.assertEqual(len(view["comments"]), 1)
            self.assertEqual(len(view["issues"]), 1)
            self.assertEqual(len(view["checks"]), 1)
            self.assertFalse(view["checks"][0]["stale"])
            self.assertIn("project_created", [a["action"] for a in view["activity"]])
            duplicate = owner.post("/api/auth/register", json={"name": "Dup", "email": f"pg-o{suffix}@example.com", "password": "long-password-1"})
            self.assertEqual(duplicate.status_code, 409)
            owner.post(f"/api/projects/{project_id}/rotate-invite").raise_for_status()
            logout = owner.post("/api/auth/logout")
            logout.raise_for_status()
            self.assertEqual(owner.get("/api/auth/me").status_code, 401)


if __name__ == "__main__":
    unittest.main()
