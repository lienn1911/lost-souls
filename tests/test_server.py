"""End-to-end API checks with a fake ILMU response; no network or secret needed."""
import os
import base64
import json
import asyncio
import hashlib
import io
import secrets
import zipfile
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit
from unittest.mock import patch

os.environ["THREADLINE_DATA_DIR"] = tempfile.mkdtemp(prefix="threadline-test-")
LIVE_TEST_DATABASE_URL = os.environ.pop("THREADLINE_TEST_DATABASE_URL", "")
# Running the ordinary local suite must never initialize the live DATABASE_URL.
os.environ.pop("DATABASE_URL", None)

from fastapi.testclient import TestClient
import server


async def fake_ilmu(messages, model=server.TEXT_MODEL, json_mode=True):
    prompt = messages[0]["content"]
    if "Extract explicit requirements" in prompt:
        return {"requirements": [{"text": "Include a clear research question.", "source_quote": "Include a clear research question."}]}
    payload = json.loads(messages[1]["content"])
    requirement_id = payload["requirements"][0]["id"]
    return {"items": [{"requirement_id": requirement_id, "status": "evidence_found", "source_id": payload["materials"][0]["id"], "evidence_quote": "research question", "reason": "The draft names it.", "question": ""}]}


def future_date(days=3):
    return (datetime.now(timezone.utc).date() + timedelta(days=days)).isoformat()


def final_check_args(client, project_id, report_id=None):
    state = client.get(f"/api/projects/{project_id}").json()
    latest = next(source["id"] for source in state["sources"] if source["kind"] == "report")
    return {"kind": "final", "expected_source_id": latest if report_id is None else report_id,
            "expected_input_hash": state["final_input_hash"]}


class ApiFlow(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(server.app)
        self.member = TestClient(server.app)
        self.other = TestClient(server.app)
        suffix = str(server.now()) + str(id(self))
        self.client.post("/api/auth/register", json={"name": "Aisha", "email": f"a{suffix}@example.com", "password": "long-password-1"}).raise_for_status()
        self.member.post("/api/auth/register", json={"name": "Daniel", "email": f"d{suffix}@example.com", "password": "long-password-2"}).raise_for_status()
        self.other.post("/api/auth/register", json={"name": "Outsider", "email": f"o{suffix}@example.com", "password": "long-password-3"}).raise_for_status()

    def test_workspace_and_compact_project_preserve_saved_report_access(self):
        pid = self.client.post("/api/projects", json={"name": "Performance test"}).json()["id"]
        base = f"/api/projects/{pid}"
        previous_text = "Historical detail with 25% and a_b. " * 1000
        old = self.client.post(base + "/sources", data={"kind": "report", "text": previous_text}).json()["id"]
        latest = self.client.post(base + "/sources", data={"kind": "report", "text": "Current report."}).json()["id"]
        self.client.post(base + "/requirements", json={"text": "Include a conclusion.", "confirmed": True}).raise_for_status()

        full = self.client.get(base).json()
        compact_response = self.client.get(base, params={"compact": True})
        compact_response.raise_for_status()
        compact = compact_response.json()
        self.assertEqual(full["final_input_hash"], compact["final_input_hash"])
        versions = {item["id"]: item for item in compact["sources"]}
        self.assertEqual(versions[latest]["content"], "Current report.")
        self.assertIsNone(versions[old]["content"])
        old_url = base + f"/sources/{old}/content"
        old_response = self.client.get(old_url)
        self.assertEqual(old_response.json()["content"].strip(), previous_text.strip())
        self.assertIn("no-store", old_response.headers["cache-control"])
        self.assertEqual(self.client.get(base + "/sources/search", params={"q": "25% and a_b"}).json()["ids"], [old])
        self.assertEqual(self.client.get(base + "/sources/search", params={"q": "25_"}).json()["ids"], [])
        self.assertEqual(self.other.get(old_url).status_code, 403)
        self.assertEqual(self.other.get(base + "/sources/search", params={"q": "historical"}).status_code, 403)
        self.client.post(base + "/teacher-invite", json={"email": self.other.get("/api/auth/me").json()["email"]}).raise_for_status()
        self.assertEqual(self.other.get(old_url).status_code, 403)
        self.assertEqual(self.other.get(base + "/sources/search", params={"q": "historical"}).status_code, 403)
        self.assertEqual(self.other.get(base, params={"compact": True}).json()["sources"], [])
        workspace = self.client.get("/api/projects", params={"workspace": True})
        workspace.raise_for_status()
        self.assertEqual(workspace.json()["projects"], self.client.get("/api/projects").json())
        self.assertEqual(workspace.json()["user"], self.client.get("/api/auth/me").json())
        self.assertIn("no-store", workspace.headers["cache-control"])

    def test_ai_plan_suggests_due_dates_inside_project_window(self):
        pid = self.client.post("/api/projects", json={"name":"Planning dates","deadline":future_date(8)}).json()["id"]
        path = f"/api/projects/{pid}"
        rid = self.client.post(path + "/requirements", json={"text":"Summarize the experiment", "confirmed":True}).json()["id"]
        owner = self.client.get("/api/auth/me").json()["id"]
        for value, expected, source in [(future_date(4), future_date(4), "ai"),
                                         (future_date(9), future_date(6), "default"),
                                         ("2020-01-01", future_date(6), "default")]:
            reply = {"items":[{"requirement_id":rid,"title":"Write summary","owner_id":owner,"due":value}]}
            with patch.object(server, "ilmu", return_value=reply) as model:
                proposal = self.client.post(path + "/sections/suggest")
            proposal.raise_for_status()
            self.assertEqual(proposal.json()["items"][0]["due"], expected)
            self.assertEqual(proposal.json()["items"][0]["date_source"], source)
            self.assertEqual(json.loads(model.call_args.args[0][1]["content"])["project_deadline"], future_date(8))
        self.assertEqual(self.client.get(path).json()["tasks"], [])

    def test_section_plan_requires_human_confirmation_and_evening_review_is_read_only(self):
        project_id = self.client.post("/api/projects", json={"name": "Section plan", "timezone": "Asia/Kuala_Lumpur"}).json()["id"]
        path = f"/api/projects/{project_id}"
        requirement_id = self.client.post(path + "/requirements", json={"text": "Explain the research method.", "confirmed": True}).json()["id"]
        member_id = self.client.get(path).json()["members"][0]["id"]
        async def suggest(messages, model=server.TEXT_MODEL, json_mode=True):
            return {"items": [{"requirement_id": requirement_id, "title": "Draft method", "owner_id": member_id}]}
        with patch.object(server, "ilmu", side_effect=suggest):
            proposed = self.client.post(path + "/sections/suggest")
        proposed.raise_for_status()
        self.assertEqual(self.client.get(path).json()["tasks"], [])
        self.assertEqual(proposed.json()["items"][0]["date_source"], "default")
        self.assertTrue(proposed.json()["items"][0]["due"])
        self.assertEqual(self.client.post(path + "/tasks", json={"title":"No due date"}).status_code, 400)
        plan = {"items": proposed.json()["items"]}
        plan["items"][0]["due"] = ""
        self.assertEqual(self.client.post(path + "/sections/confirm", json=plan).status_code, 400)
        self.assertEqual(self.other.post(path + "/sections/confirm", json=plan).status_code, 403)
        plan["items"][0]["due"] = "2026-12-33"
        self.assertEqual(self.client.post(path + "/sections/confirm", json=plan).status_code, 400)
        self.assertEqual(self.client.get(path).json()["tasks"], [])
        plan["items"][0]["due"] = future_date(9)
        confirmed = self.client.post(path + "/sections/confirm", json=plan)
        confirmed.raise_for_status()
        self.assertEqual(self.client.post(path + "/sections/confirm", json=plan).status_code, 409)
        task_id = confirmed.json()["task_ids"][0]
        self.assertEqual(self.client.get(path).json()["tasks"][0]["due"], future_date(9))
        self.assertEqual(self.client.patch(path + f"/tasks/{task_id}", json={"due":"2026-W50-1"}).status_code, 400)
        self.client.patch(path + f"/tasks/{task_id}", json={"due":future_date(10)}).raise_for_status()
        self.assertEqual(self.client.get(path).json()["tasks"][0]["due"], future_date(10))
        self.assertEqual(self.client.patch(path + f"/tasks/{task_id}", json={"due":""}).status_code, 400)
        self.assertEqual(self.client.get(path).json()["tasks"][0]["due"], future_date(10))
        self.client.patch(path + f"/tasks/{task_id}", json={"evidence": "I drafted the sampling method."}).raise_for_status()
        async def nightly(messages, model=server.TEXT_MODEL, json_mode=True):
            return {"sections": [{"task_id": task_id, "stage": "working", "note": "Draft update saved; method still needs review."}]}
        from datetime import datetime
        from zoneinfo import ZoneInfo
        before = datetime(2026, 12, 5, 19, 59, tzinfo=ZoneInfo("Asia/Kuala_Lumpur"))
        after = datetime(2026, 12, 5, 20, 0, tzinfo=ZoneInfo("Asia/Kuala_Lumpur"))
        with patch.object(server, "ilmu", side_effect=nightly) as ai:
            asyncio.run(server.run_due_daily_progress(before, project_id))
            self.assertEqual(ai.call_count, 0)
            asyncio.run(server.run_due_daily_progress(after, project_id))
            asyncio.run(server.run_due_daily_progress(after, project_id))
            self.assertEqual(ai.call_count, 1)
        state = self.client.get(path).json()
        self.assertEqual(state["tasks"][0]["status"], "Not started")
        self.assertEqual(state["daily_progress"]["sections"][0]["stage"], "working")

    def test_captioned_task_links_are_unreadable_without_verified_text(self):
        project_id = self.client.post("/api/projects", json={"name": "Task link review"}).json()["id"]
        path = f"/api/projects/{project_id}"
        self.client.post(path + "/requirements", json={"text": "Include a clear research question.", "confirmed": True}).raise_for_status()
        task_id = self.client.post(path + "/tasks", json={"due": future_date(3), "title": "Draft question"}).json()["id"]
        task_path = path + f"/tasks/{task_id}"
        check = {"kind": "task", "task_id": task_id}
        link = "https://docs.google.com/document/d/synthetic-private-doc/edit"
        with patch.object(server, "ilmu", side_effect=fake_ilmu) as ai:
            for evidence in (link, f"Survey report:\n{link}", f"[Survey report]({link})", "Draft: onedrive.live.com/edit?id=sample"):
                self.client.patch(task_path, json={"evidence": evidence}).raise_for_status()
                response = self.client.post(path + "/checks", data=check)
                response.raise_for_status()
                result = response.json()
                self.assertEqual(result["coverage"]["status"], "unreadable")
                self.assertEqual(result["items"][0]["status"], "unable_to_determine")
                self.assertIn("Unable to check document content", result["items"][0]["reason"])
                self.assertEqual(ai.call_count, 0)
                current = self.client.get(path).json()
                saved = next(c for c in current["checks"] if c["id"] == result["id"])
                self.assertFalse(saved["stale"])

            self.client.patch(task_path, json={"evidence": "Our research question is how students commute."}).raise_for_status()
            result = self.client.post(path + "/checks", data=check).json()
            self.assertEqual(result["coverage"]["status"], "full")
            self.assertEqual(result["items"][0]["status"], "evidence_found")
            self.assertEqual(ai.call_count, 1)

            self.client.patch(task_path, json={"evidence": f"Survey report:\n{link}"}).raise_for_status()
            self.client.post(task_path + "/evidence-file", files={"file": ("draft.txt", b"Our research question is how students commute.", "text/plain")}).raise_for_status()
            result = self.client.post(path + "/checks", data=check).json()
            self.assertEqual(result["coverage"]["status"], "partial")
            self.assertEqual([m["status"] for m in result["coverage"]["materials"]], ["full", "external"])
            self.assertEqual(result["items"][0]["status"], "evidence_found")
            sent = json.loads(ai.call_args.args[0][1]["content"])
            self.assertEqual(sent["materials"][0]["text"], "Our research question is how students commute.")
            self.assertNotIn(link, json.dumps(sent))

    def test_google_visual_snapshot_sends_rendered_pages_and_reports_unchecked_pages(self):
        project_id = self.client.post("/api/projects", json={"name": "Visual document"}).json()["id"]
        path = f"/api/projects/{project_id}"
        self.client.post(path + "/requirements", json={"text": "Include a clear research question.", "confirmed": True}).raise_for_status()
        from google_docs_source import GoogleDocSnapshot
        with server.fitz.open() as doc:
            page = doc.new_page()
            page.insert_text((60, 70), "Our research question is how students commute.")
            page.draw_rect(server.fitz.Rect(80, 120, 180, 200), fill=(.2,.5,.7))
            doc.new_page().insert_text((60,70), "Page two.")
            pdf = doc.tobytes()
        with patch.object(server, "fetch_shared_google_doc", return_value=GoogleDocSnapshot("", "partial", "Visual report.pdf", pdf)) as fetch:
            self.client.post(path + "/google-docs/import-link", json={
                "url": "https://docs.google.com/document/d/synthetic-shared-doc-000/edit",
                "expected_source_id": 0, "consent": True, "include_visuals": True,
            }).raise_for_status()
            self.assertTrue(fetch.call_args.kwargs["include_visuals"])
        calls = []
        async def vision_model(messages, model=server.TEXT_MODEL, json_mode=True):
            if not json_mode:
                calls.append(messages[1]["content"][1]["image_url"]["url"])
                if len(calls) == 2:
                    raise server.HTTPException(502, "Synthetic failure")
                return "A blue rectangle is visible in the upper half of the page."
            return await fake_ilmu(messages)
        with patch.object(server, "ilmu", side_effect=vision_model):
            response = self.client.post(path + "/checks", data=final_check_args(self.client, project_id))
        response.raise_for_status()
        result = response.json()
        self.assertEqual(len(calls), 2)
        self.assertTrue(all(call.startswith("data:image/jpeg;base64,") for call in calls))
        visual = result["coverage"]["visual_review"]
        self.assertEqual(visual["status"], "partial")
        self.assertEqual(visual["total_pages"], 2)
        self.assertIn("blue rectangle", visual["pages"][0]["note"])
        self.assertEqual(visual["pages"][1]["status"], "not_checked")
        state = self.client.get(path).json()
        self.assertTrue(state["sources"][0]["has_original"])
        self.assertEqual(state["checks"][0]["coverage"]["visual_review"], visual)

    def test_google_picker_owner_snapshot_and_manual_save_conflict(self):
        endpoint = "/google-docs/import"
        project_id = self.client.post("/api/projects", json={"name": "Docs picker test"}).json()["id"]
        base = f"/api/projects/{project_id}"
        data = {"document_id":"synthetic-google-doc-id", "expected_source_id":0}
        headers = {"Authorization":"Bearer " + "a" * 24}
        self.member.post("/api/join/" + self.client.get(base).json()["invite_code"]).raise_for_status()
        with patch.dict(os.environ, {"GOOGLE_DOCS_ENABLED": "0"}):
            self.assertEqual(self.client.post(base + endpoint,json=data,headers=headers).status_code,404)
        from google_docs_source import GoogleDocSnapshot
        config={"GOOGLE_DOCS_ENABLED":"1","GOOGLE_DOCS_BROWSER_CLIENT_ID":"test-client",
                "GOOGLE_DOCS_BROWSER_API_KEY":"test-public-key","GOOGLE_DOCS_CLOUD_PROJECT_NUMBER":"123"}
        with patch.dict(os.environ,config), patch.object(server,"fetch_selected_google_doc", return_value=GoogleDocSnapshot("Synthetic text","ready","Sample title")) as google:
            self.assertTrue(self.client.get(base).json()["google_docs_picker"])
            self.assertNotIn("google_docs_picker", self.member.get(base).json())
            self.assertEqual(self.member.post(base+endpoint,json=data,headers=headers).status_code,403)
            self.assertEqual(self.client.post(base+endpoint,json=data).status_code,401)
            out=self.client.post(base+endpoint,json=data,headers=headers)
            out.raise_for_status()
            source_id=out.json()["id"]
            self.assertFalse(out.json()["unchanged"])
            data["expected_source_id"]=source_id
            dup=self.client.post(base+endpoint,json=data,headers=headers)
            self.assertEqual(dup.json(),{"id":source_id,"unchanged":True})
            self.member.post(base+"/sources",data={"kind":"report","text":"Current team write"}).raise_for_status()
            self.assertEqual(self.client.post(base+endpoint,json=data,headers=headers).status_code,409)
            self.assertEqual(google.call_count,2)
            body=self.member.get(base).json()
            self.assertEqual(body["sources"][0]["content"],"Current team write")
            self.assertNotIn("picker_doc_id",body["sources"][1])
            self.assertTrue(body["sources"][1]["connected_google_doc"])
            self.assertEqual(body["sources"][1]["content"],"Synthetic text")

    def test_shared_google_doc_requires_owner_and_consent_and_pins_version(self):
        from google_docs_source import GoogleDocSnapshot
        project = self.client.post("/api/projects", json={"name":"Shared link test"}).json()
        path = f"/api/projects/{project['id']}"
        self.member.post("/api/join/" + self.client.get(path).json()["invite_code"]).raise_for_status()
        data = {"url":"https://docs.google.com/document/d/synthetic-shared-doc-000/edit?resourcekey=0-secret",
                "expected_source_id":0, "consent":False}
        route = path + "/google-docs/import-link"
        with patch.object(server,"fetch_shared_google_doc", return_value=GoogleDocSnapshot("Demo report", "partial", "Google Docs shared report")) as google:
            self.assertEqual(self.client.post(route,json=data).status_code,422)
            data["consent"] = True
            self.assertEqual(self.member.post(route,json=data).status_code,403)
            self.assertEqual(google.call_count,0)
            response = self.client.post(route,json=data)
            response.raise_for_status()
            doc_id = response.json()["id"]
            google.assert_awaited_once_with("synthetic-shared-doc-000","0-secret")
            data["expected_source_id"] = doc_id
            self.assertEqual(self.client.post(route,json=data).json(), {"id":doc_id,"unchanged":True})
            state = self.member.get(path)
            self.assertIn("Demo report",state.text)
            self.assertNotIn("0-secret",state.text)
            self.member.post(path+"/sources",data={"kind":"report","text":"A newer report"}).raise_for_status()
            self.assertEqual(self.client.post(route,json=data).status_code,409)
            self.assertEqual(google.call_count,2)

    def test_private_project_messages_are_not_team_discussion(self):
        project_id = self.client.post("/api/projects", json={"name": "Private messages"}).json()["id"]
        path = f"/api/projects/{project_id}"
        invite_code = self.client.get(path).json()["invite_code"]
        other_project = self.client.post("/api/projects", json={"name": "Other project"}).json()["id"]
        self.member.post(f"/api/join/{invite_code}").raise_for_status()
        owner_id = self.client.get("/api/auth/me").json()["id"]
        member_id = self.member.get("/api/auth/me").json()["id"]
        outsider_id = self.other.get("/api/auth/me").json()["id"]
        thread = f"{path}/direct-messages"
        secret = "Synthetic private message"
        self.assertEqual(self.client.post(f"{thread}/{outsider_id}", json={"content":secret}).status_code, 403)
        self.assertEqual(self.client.post(f"{thread}/{owner_id}", json={"content":secret}).status_code, 400)
        self.client.post(f"{thread}/{member_id}", json={"content":secret}).raise_for_status()
        self.assertEqual(self.member.get(f"{thread}/{owner_id}").json()["messages"][0]["content"], secret)
        self.assertEqual(self.member.get(thread).json()[0]["peer_id"], owner_id)
        self.assertNotIn(secret, self.client.get(path).text)
        self.assertEqual(self.other.get(f"{thread}/{owner_id}").status_code, 403)
        self.assertEqual(self.other.get(thread).status_code, 403)
        self.assertEqual(self.member.get(f"/api/projects/{other_project}/direct-messages/{owner_id}").status_code, 403)
        self.client.post(f"{path}/teacher-invite", json={"email": self.other.get("/api/auth/me").json()["email"]}).raise_for_status()
        self.assertEqual(self.other.get(f"{thread}/{owner_id}").status_code, 403)
        self.assertEqual(self.client.post(f"{thread}/{outsider_id}", json={"content":secret}).status_code, 403)
        self.client.delete(f"{path}/members/{member_id}").raise_for_status()
        self.assertEqual(self.member.get(f"{thread}/{owner_id}").status_code, 403)
        self.assertEqual(self.client.get(thread).json(), [])

    def test_team_previews_only_cover_active_member_projects(self):
        first = self.client.post("/api/projects", json={"name": "Design Research"}).json()["id"]
        second = self.client.post("/api/projects", json={"name": "Systems Project"}).json()["id"]
        invite = self.client.get(f"/api/projects/{first}").json()["invite_code"]
        self.member.post(f"/api/join/{invite}").raise_for_status()
        email = self.other.get("/api/auth/me").json()["email"]
        self.client.post(f"/api/projects/{first}/teacher-invite", json={"email": email}).raise_for_status()

        def teams(client):
            return {p["id"]: p.get("team_preview") for p in client.get("/api/projects").json()}

        self.assertEqual(teams(self.client), {
            first: {"count": 2, "initials": ["A", "D"]},
            second: {"count": 1, "initials": ["A"]},
        })
        self.assertEqual(teams(self.member), {first: {"count": 2, "initials": ["A", "D"]}})
        self.assertEqual(teams(self.other), {first: None})
        self.client.post(f"/api/projects/{second}/archive", json={"enabled": True}).raise_for_status()
        self.assertIsNone(teams(self.client)[second])

    def test_ai_skips_submission_deadline_in_report_requirements(self):
        project_id = self.client.post("/api/projects", json={"name": "Submission logistics"}).json()["id"]
        base = f"/api/projects/{project_id}"
        self.client.post(base + "/sources", data={"kind": "brief", "text": "Include a methods section. Submit by 15 December 2026."}).raise_for_status()
        suggestions = {"requirements": [
            {"text": "Include a methods section.", "source_quote": "Include a methods section."},
            {"text": "Submit by 15 December 2026.", "source_quote": "Submit by 15 December 2026."},
        ]}
        with patch.object(server, "ilmu", return_value=suggestions):
            response = self.client.post(base + "/requirements/suggest")
        response.raise_for_status()
        self.assertEqual(response.json()["added"], 1)
        self.assertEqual(response.json()["skipped_logistics"], 1)
        self.assertEqual(len(self.client.get(base).json()["requirements"]), 1)

    def test_existing_deadline_requirement_stays_visible_but_is_not_report_checked(self):
        project_id = self.client.post("/api/projects", json={"name": "Legacy deadline"}).json()["id"]
        base = f"/api/projects/{project_id}"
        content_id = self.client.post(base + "/requirements", json={"text": "Include a clear research question"}).json()["id"]
        timing_id = self.client.post(base + "/requirements", json={"text": "Submit by 15 December 2026", "confirmed": False}).json()["id"]
        report_id = self.client.post(base + "/sources", data={"kind": "report", "text": "The research question is clear."}).json()["id"]
        before = self.client.get(base).json()
        self.assertTrue(next(r for r in before["requirements"] if r["id"] == timing_id)["submission_logistics"])
        self.assertIsNotNone(before["final_input_hash"])
        self.assertIn("deadline", self.client.post(base + "/submission", json={"status": "Ready"}).json()["detail"].lower())
        result = {"items": [{"requirement_id": content_id, "status": "evidence_found", "source_id": f"report:{report_id}",
                             "evidence_quote": "research question", "reason": "Found in the introduction.", "question": ""}]}
        with patch.object(server, "ilmu", return_value=result):
            checked = self.client.post(base + "/checks", data=final_check_args(self.client, project_id))
        checked.raise_for_status()
        self.assertEqual([item["requirement_id"] for item in checked.json()["items"]], [content_id])
        self.client.patch(base, json={"name": "Legacy deadline", "deadline": future_date(15)}).raise_for_status()
        after = self.client.get(base).json()
        self.assertFalse(after["checks"][0]["stale"])
        self.assertEqual(len(after["requirements"]), 2)

    def test_evidence_with_open_question_requires_human_review(self):
        project_id = self.client.post("/api/projects", json={"name": "Partial evidence"}).json()["id"]
        base = f"/api/projects/{project_id}"
        rid = self.client.post(base + "/requirements", json={"text": "Explain recruitment and sample size"}).json()["id"]
        source = self.client.post(base + "/sources", data={"kind": "report", "text": "We surveyed 18 students."}).json()["id"]
        partial = {"items": [{"requirement_id": rid, "status": "evidence_found", "source_id": f"report:{source}",
                              "evidence_quote": "We surveyed 18 students.", "reason": "Recruitment remains unclear.",
                              "question": "How were students recruited?"}]}
        with patch.object(server, "ilmu", return_value=partial):
            response = self.client.post(base + "/checks", data=final_check_args(self.client, project_id))
        response.raise_for_status()
        self.assertEqual(response.json()["items"][0]["status"], "possible_gap")
        self.assertEqual(response.json()["items"][0]["evidence_quote"], "We surveyed 18 students.")

    def test_final_requires_pins_and_marks_truncated_coverage(self):
        project_id = self.client.post("/api/projects", json={"name": "Check coverage"}).json()["id"]
        path = f"/api/projects/{project_id}"
        req = self.client.post(path + "/requirements", json={"text": "Explain research question"}).json()["id"]
        self.client.post(path + "/sources", data={"kind": "report", "text": "A" * 50010 + " research question"}).raise_for_status()
        self.assertEqual(self.client.post(path + "/checks", data={"kind": "final"}).status_code, 400)
        stale_args = final_check_args(self.client, project_id)
        self.client.patch(path + f"/requirements/{req}", json={"text": "Explain the research question", "confirmed": True}).raise_for_status()
        self.assertEqual(self.client.post(path + "/checks", data=stale_args).status_code, 409)
        with patch.object(server, "ilmu", fake_ilmu):
            checked = self.client.post(path + "/checks", data=final_check_args(self.client, project_id))
        checked.raise_for_status()
        self.assertEqual(checked.json()["coverage"]["status"], "partial")
        self.assertEqual(checked.json()["items"][0]["status"], "unable_to_determine")

    def test_final_materials_require_verified_citation_and_recheck_after_upload(self):
        project_id = self.client.post("/api/projects", json={"name": "Appendix check"}).json()["id"]
        path = f"/api/projects/{project_id}"
        rid = self.client.post(path + "/requirements", json={"text": "Include participant consent in the appendix"}).json()["id"]
        report = self.client.post(path + "/sources", data={"kind": "report", "text": "Methods and results"}).json()["id"]
        appendix = self.client.post(path + "/deliverables", json={"title": "Consent appendix"}).json()["id"]

        async def no_appendix(*args, **kwargs):
            return {"items": [{"requirement_id": rid, "status": "possible_gap"}]}

        with patch.object(server, "ilmu", no_appendix):
            response = self.client.post(path + "/checks", data=final_check_args(self.client, project_id))
        response.raise_for_status()
        self.assertEqual(response.json()["items"][0]["status"], "unable_to_determine")
        self.assertEqual(response.json()["coverage"]["materials"][1]["status"], "missing")
        before = final_check_args(self.client, project_id)
        file_path = path + f"/deliverables/{appendix}/file"
        self.client.post(file_path, files={"file": ("appendix.txt", b"1. Participant consent obtained.", "text/plain")}).raise_for_status()
        self.assertEqual(self.client.post(path + "/checks", data=before).status_code, 409)

        for source_id, quote, status in [
            (f"report:{report}", "Participant consent obtained", "unable_to_determine"),
            (f"deliverable:{appendix}", "No participant consent required", "unable_to_determine"),
            (f"deliverable:{appendix}", "Participant consent obtained", "evidence_found"),
        ]:
            async def citation(*args, **kwargs):
                return {"items": [{"requirement_id": rid, "status": "evidence_found", "source_id": source_id,
                                   "evidence_quote": quote}]}
            with patch.object(server, "ilmu", citation):
                response = self.client.post(path + "/checks", data=final_check_args(self.client, project_id))
            response.raise_for_status()
            item = response.json()["items"][0]
            self.assertEqual(item["status"], status)
            if status == "evidence_found":
                self.assertEqual(item["evidence_source"]["id"], f"deliverable:{appendix}")
                self.assertEqual(item["evidence_source"]["offset"], 3)
                self.assertEqual(item["evidence_source"]["version"], response.json()["coverage"]["materials"][1]["version"])
            else:
                self.assertIsNone(item["evidence_source"])
        self.assertFalse(self.client.get(path).json()["checks"][0]["stale"])
        self.client.post(file_path, files={"file": ("appendix.txt", b"2. Revised copy", "text/plain")}).raise_for_status()
        self.assertTrue(self.client.get(path).json()["checks"][0]["stale"])

    def test_ocr_failure_retains_original_and_blocks_analysis(self):
        project_id = self.client.post("/api/projects", json={"name": "Scan"}).json()["id"]
        path = f"/api/projects/{project_id}"
        with patch.object(server, "extract_file", side_effect=server.HTTPException(503, "Synthetic OCR failure")):
            upload = self.client.post(path + "/sources", data={"kind": "brief"}, files={"file": ("brief.png", b"synthetic-file", "image/png")})
        upload.raise_for_status()
        self.assertEqual(upload.json()["extraction_status"], "unavailable")
        source_id = upload.json()["id"]
        self.assertEqual(self.client.get(path + f"/sources/{source_id}/file").content, b"synthetic-file")
        self.assertEqual(self.client.post(path + f"/requirements/suggest?source_id={source_id}").status_code, 409)

    def test_linked_report_progress_estimates_with_verified_quotes_without_updating_task_status(self):
        from google_docs_source import GoogleDocSnapshot
        project = self.client.post("/api/projects", json={"name": "Linked report"}).json()["id"]
        path = f"/api/projects/{project}"
        requirement = self.client.post(path + "/requirements", json={
            "text": "Explain the survey sample, method and response rate.", "confirmed": True})
        requirement.raise_for_status()
        created = self.client.post(path + "/tasks", json={"due": future_date(3), "title": "Explain how survey data was gathered.",
                                    "requirement_id": requirement.json()["id"]})
        created.raise_for_status()
        task = created.json()["id"]
        other = self.client.post(path + "/tasks", json={"due": future_date(3), "title": "Include a chart."})
        other.raise_for_status()
        url = path + "/google-docs/progress"
        phrase = "We surveyed thirty students using a structured questionnaire."
        fixture = GoogleDocSnapshot(phrase, "partial", "Shared report")
        link = "https://docs.google.com/document/d/AAAAAAAAAAAAAAAAAAAA/edit?resourcekey=0-test-sharing"
        with patch.object(server, "fetch_shared_google_doc", return_value=fixture):
            imported = self.client.post(path + "/google-docs/import-link", json={"url": link,
                                        "expected_source_id": 0, "consent": True, "track_progress": True})
            imported.raise_for_status()
            self.assertEqual(self.other.post(url).status_code, 403)
            with patch.object(server, "ilmu", return_value={"items": [
                {"task_id": task, "percent": 100, "quote": "This text is not in the report.", "next_step": ""},
                {"task_id": task, "percent": True, "quote": phrase, "next_step": ""},
                {"task_id": task, "percent": 85, "quote": phrase, "next_step": "Add the response rate."},
                {"task_id": task, "percent": 60, "quote": phrase, "next_step": ""},
                {"task_id": other.json()["id"], "percent": 0, "quote": "", "next_step": "Add a chart."},
                {"task_id": task, "percent": 60, "quote": phrase, "next_step": "Add the response rate."},
                {"task_id": 999999, "percent": 100, "quote": phrase, "next_step": ""},
            ]}) as model:
                self.client.post(url).raise_for_status()
                self.assertEqual(self.client.post(url).json()["status"], "recent")
                model.assert_awaited_once()
                self.assertIn("Explain the survey sample, method and response rate.", model.await_args.args[0][-1]["content"])
            current = self.client.get(path).json()
            self.assertEqual(current["report_tracking"]["items"], [{"task_id": task, "percent": 60,
                "quote": phrase, "next_step": "Add the response rate."}])
            self.assertNotIn("doc_id", current["report_tracking"])
            self.assertEqual(current["report_tracking"]["title"], "Shared report")
            self.assertEqual(current["report_tracking"]["source_id"], imported.json()["id"])
            self.assertEqual(current["report_tracking"]["original_url"], link)
            compact = self.client.get(path, params={"compact": "true"}).json()
            self.assertEqual(compact["report_tracking"], current["report_tracking"])
            self.member.post("/api/join/" + current["invite_code"]).raise_for_status()
            teammate_tracking = self.member.get(path).json()["report_tracking"]
            self.assertEqual(teammate_tracking["source_id"], imported.json()["id"])
            self.assertNotIn("original_url", teammate_tracking)
            self.assertNotIn("resource_key", teammate_tracking)

            self.assertEqual(current["tasks"][0]["status"], "Not started")
            self.assertEqual(len(current["sources"]), 1)
            self.client.delete(url).raise_for_status()
            self.assertNotIn("report_tracking", self.client.get(path).json())
            self.assertEqual(self.client.post(url).status_code, 404)

    def test_bulk_requirement_confirmation_leaves_text_and_rejects_invalid_batch(self):
        project_id = self.client.post("/api/projects", json={"name": "Checklist review"}).json()["id"]
        path = f"/api/projects/{project_id}"
        first, second = [
            self.client.post(path + "/requirements", json={"text": title, "confirmed": False}).json()["id"]
            for title in ("Include an introduction.", "Summarize the findings.")
        ]
        url = path + "/requirements/confirm"
        changes = {"choices": {str(first): True, str(second): True}}
        self.assertEqual(self.other.post(url, json=changes).status_code, 403)
        self.assertEqual(self.client.post(url, json={"choices": {str(first): True, "99999999": True}}).status_code, 409)
        self.assertFalse(self.client.get(path).json()["requirements"][0]["confirmed"])
        self.client.post(url, json=changes).raise_for_status()
        self.client.post(url, json={"choices": {str(second): False}}).raise_for_status()
        result = {row["id"]: (row["text"], bool(row["confirmed"])) for row in self.client.get(path).json()["requirements"]}
        self.assertEqual(result, {first: ("Include an introduction.", True), second: ("Summarize the findings.", False)})

    def test_word_brief_preview_is_read_only_and_private(self):
        project_id = self.client.post("/api/projects", json={"name": "Word preview"}).json()["id"]
        path = f"/api/projects/{project_id}"
        word = io.BytesIO()
        with zipfile.ZipFile(word, "w") as bundle:
            bundle.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Original &lt;script&gt;brief&lt;/script&gt;</w:t></w:r></w:p></w:body></w:document>')
        response = self.client.post(path + "/sources", data={"kind": "brief", "text": "Different extraction text."},
                                    files={"file": ("brief.docx", word.getvalue(), "application/octet-stream")})
        response.raise_for_status()
        url = path + f"/sources/{response.json()['id']}/file"
        preview = self.client.get(url, params={"preview": True})
        preview.raise_for_status()
        self.assertIn("Original &lt;script&gt;brief&lt;/script&gt;", preview.text)
        self.assertNotIn("Different extraction text.", preview.text)
        self.assertIn("sandbox", preview.headers["Content-Security-Policy"])
        self.assertEqual(preview.headers["Cache-Control"], "private, no-store")
        self.assertEqual(self.client.get(url).content, word.getvalue())
        self.assertEqual(self.other.get(url, params={"preview": True}).status_code, 403)
        self.client.post(path + "/teacher-invite", json={"email": self.member.get("/api/auth/me").json()["email"]}).raise_for_status()
        self.assertEqual(self.member.get(url, params={"preview": True}).status_code, 403)

    def test_brief_file_preview_does_not_save_and_submit_keeps_reviewed_text(self):
        project_id = self.client.post("/api/projects", json={"name": "Brief preview"}).json()["id"]
        path = f"/api/projects/{project_id}"
        attachment = {"file": ("brief.txt", b"Original instructions", "text/plain")}
        preview = self.client.post(path + "/sources/preview", files=attachment)
        preview.raise_for_status()
        self.assertEqual(preview.json()["content"], "Original instructions")
        self.assertEqual(self.client.get(path).json()["sources"], [])
        submitted = self.client.post(path + "/sources", data={"kind": "brief", "text": "Reviewed instructions"}, files=attachment)
        submitted.raise_for_status()
        self.assertEqual(submitted.json()["content"], "Reviewed instructions")
        self.assertEqual(self.client.get(path + f"/sources/{submitted.json()['id']}/file").content, b"Original instructions")

    def test_package_and_archive_keep_version_and_privacy(self):
        project_id = self.client.post("/api/projects", json={"name": "Package"}).json()["id"]
        path = f"/api/projects/{project_id}"
        report = self.client.post(path + "/sources", data={"kind": "report", "text": "Frozen report"}).json()["id"]
        self.client.post(path + "/deliverables", json={"title": "Slides", "file_ref": "https://example.com/slides"}).raise_for_status()
        auxiliary = self.client.post(path + "/deliverables", json={"title": "Appendix"}).json()["id"]
        self.client.post(path + f"/deliverables/{auxiliary}/file", files={"file": ("appendix.pdf", b"old synthetic bytes", "application/pdf")}).raise_for_status()
        edition = self.client.post(path + "/editions", json={"expected_source_id": report})
        edition.raise_for_status()
        edition_id = edition.json()["id"]
        self.client.post(path + f"/deliverables/{auxiliary}/file", files={"file": ("appendix.pdf", b"new synthetic bytes", "application/pdf")}).raise_for_status()
        self.client.post(path + "/sources", data={"kind": "report", "text": "Newer draft"}).raise_for_status()
        self.client.post(path + "/archive", json={"enabled": True}).raise_for_status()
        self.assertEqual(self.client.post(path + "/sources", data={"kind": "report", "text": "Cannot edit"}).status_code, 409)
        download = self.client.get(path + f"/editions/{edition_id}/file")
        download.raise_for_status()
        with zipfile.ZipFile(io.BytesIO(download.content)) as archive:
            self.assertEqual(archive.read("report.txt"), b"Frozen report")
            manifest = json.loads(archive.read("manifest.json"))
            self.assertFalse(manifest["other_deliverables"][0]["included"])
            self.assertTrue(manifest["other_deliverables"][1]["included"])
            self.assertEqual(archive.read(manifest["other_deliverables"][1]["path"]), b"old synthetic bytes")
            self.assertFalse(manifest["external_submission_verified"])
        shared = self.client.get(path + "/export?audience=shared").json()
        self.assertNotIn("hand_ins", shared)
        self.assertNotIn("invite_code", shared)
        self.assertEqual(shared["sources"], [])
        self.client.post(path + "/archive", json={"enabled": False}).raise_for_status()
        self.client.post(path + "/submission", json={"status": "Submitted", "submitted_by": "Aisha", "submitted_where": "Portal", "submitted_at": "2026-12-05T19:30:00+08:00", "edition_id": edition_id}).raise_for_status()
        self.assertEqual(self.client.get(path).json()["hand_ins"][0]["report_id"], report)

    def test_multilink_task_owner_and_timezone(self):
        project = self.client.post("/api/projects", json={"name": "Report", "timezone": "Asia/Kuala_Lumpur"})
        project.raise_for_status()
        path = f"/api/projects/{project.json()['id']}"
        state = self.client.get(path).json()
        self.assertEqual(state["timezone"], "Asia/Kuala_Lumpur")
        self.member.post(f"/api/join/{state['invite_code']}").raise_for_status()
        owner = self.member.get("/api/auth/me").json()["id"]
        ids = [self.client.post(path + "/requirements", json={"text": line}).json()["id"] for line in ("Question", "Evidence")]
        task = self.client.post(path + "/tasks", json={"due": future_date(3), "title": "Write both", "owner_id": owner, "requirement_ids": ids})
        task.raise_for_status()
        task_path = path + f"/tasks/{task.json()['id']}"
        self.assertEqual(self.client.patch(task_path, json={"status": "Submitted"}).status_code, 403)
        self.assertEqual(self.member.patch(task_path, json={"status": "Submitted", "evidence": "Unsaved output"}).status_code, 409)
        self.member.patch(task_path, json={"evidence": "Saved output"}).raise_for_status()
        self.member.patch(task_path, json={"status": "Submitted"}).raise_for_status()
        state = self.client.get(path).json()
        self.assertEqual(state["tasks"][0]["requirement_ids"], ids)
        self.assertEqual(state["tasks"][0]["status"], "Submitted")
        self.member.patch(task_path, json={"evidence": "New version"}).raise_for_status()
        self.assertEqual(self.client.get(path).json()["tasks"][0]["status"], "In progress")

    def test_shared_project_permissions_and_ai_checks(self):
        project_id = self.client.post("/api/projects", json={"name": "Research report", "course": "SOC 2104", "deadline": future_date(8)}).json()["id"]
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
            task = self.client.post(f"/api/projects/{project_id}/tasks", json={"title": "Draft introduction", "owner_id": member_id, "participant_ids": [member_id], "requirement_id": requirement_id, "due": future_date(4)})
            self.assertEqual(task.status_code, 200)
            task_id = task.json()["id"]
            self.member.patch(f"/api/projects/{project_id}/tasks/{task_id}", json={"evidence": "Our research question is clear."}).raise_for_status()
            self.member.patch(f"/api/projects/{project_id}/tasks/{task_id}", json={"status": "Submitted"}).raise_for_status()
            self.client.post(f"/api/projects/{project_id}/tasks/{task_id}/comments", json={"content": "Please add the reason it matters."}).raise_for_status()
            issue_id = self.member.post(f"/api/projects/{project_id}/tasks/{task_id}/issues", json={"content": "The method needs a citation."}).json()["id"]
            self.client.patch(f"/api/projects/{project_id}/issues/{issue_id}", json={"resolved": True}).raise_for_status()
            self.client.post(f"/api/projects/{project_id}/sources", data={"kind": "report", "text": "The research question is clear."}).raise_for_status()
            check = self.member.post(f"/api/projects/{project_id}/checks", data=final_check_args(self.member, project_id))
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
        original = b"Private file version one"
        source_id = self.client.post(f"/api/projects/{project_id}/sources", data={"kind": "report"}, files={"file": ("draft.txt", original, "text/plain")}).json()["id"]
        self.client.post(f"/api/projects/{project_id}/teacher-invite", json={"email": "teacher@example.com"}).raise_for_status()
        preview = self.client.get(f"/api/projects/{project_id}/teacher-share").json()
        self.client.post(f"/api/projects/{project_id}/teacher-share", json={"enabled": True, "expected_snapshot_hash": preview["snapshot_hash"]}).raise_for_status()
        view = teacher.get(f"/api/projects/{project_id}").json()
        self.assertEqual(view["sources"], [])
        self.assertEqual(view["requirements"], [])
        self.assertEqual(self.client.get(f"/api/projects/{project_id}/sources/{source_id}/file").content, original)
        self.assertEqual(teacher.get(f"/api/projects/{project_id}/sources/{source_id}/file").status_code, 403)
        self.assertEqual(teacher.post(f"/api/projects/{project_id}/tasks", json={"due": future_date(3), "title": "Cannot edit"}).status_code, 403)

    def test_project_list_summarizes_each_project_and_teacher_visibility(self):
        teacher = TestClient(server.app)
        teacher.post("/api/auth/register", json={"name": "Teacher", "email": f"summary-teacher-{server.now()}-{id(self)}@example.com", "password": "long-password-4"}).raise_for_status()
        first = self.client.post("/api/projects", json={"name": "First project"}).json()["id"]
        second = self.client.post("/api/projects", json={"name": "Second project"}).json()["id"]
        self.client.post(f"/api/projects/{first}/tasks", json={"title": "Private task", "due": future_date(5)}).raise_for_status()
        shared = self.client.post(f"/api/projects/{first}/tasks", json={"title": "Shared task", "due": future_date(6), "teacher_visible": True}).json()["id"]
        submitted = self.client.post(f"/api/projects/{second}/tasks", json={"title": "Submitted task", "due": future_date(7), "owner_id": self.client.get("/api/auth/me").json()["id"], "evidence": "The group saved its result."}).json()["id"]
        self.client.patch(f"/api/projects/{second}/tasks/{submitted}", json={"status": "Submitted"}).raise_for_status()
        self.client.post(f"/api/projects/{first}/teacher-invite", json={"email": teacher.get("/api/auth/me").json()["email"]}).raise_for_status()
        preview = self.client.get(f"/api/projects/{first}/teacher-share").json()
        self.client.post(f"/api/projects/{first}/teacher-share", json={"enabled": True, "expected_snapshot_hash": preview["snapshot_hash"]}).raise_for_status()
        owner_projects = {project["id"]: project for project in self.client.get("/api/projects").json()}
        self.assertEqual(owner_projects[first]["task_total"], 2)
        self.assertEqual(len(owner_projects[first]["upcoming_tasks"]), 2)
        self.assertEqual(owner_projects[second]["task_submitted"], 1)
        self.assertEqual(owner_projects[second]["upcoming_tasks"], [])
        self.assertEqual([task["id"] for task in owner_projects[second]["all_tasks"]], [submitted])
        self.assertEqual({task["title"] for task in owner_projects[first]["all_tasks"]}, {"Private task", "Shared task"})
        self.assertTrue(all(set(task) == {"id", "title", "status", "due"} for task in owner_projects[first]["all_tasks"]))
        self.assertEqual(self.other.get("/api/projects").json(), [])
        teacher_projects = teacher.get("/api/projects").json()
        self.assertEqual(len(teacher_projects), 1)
        self.assertEqual(teacher_projects[0]["task_total"], 1)
        self.assertEqual([task["id"] for task in teacher_projects[0]["upcoming_tasks"]], [shared])
        self.assertEqual(teacher_projects[0]["all_tasks"], [])

    def test_readiness_and_immutable_hand_in_are_separate(self):
        project_id = self.client.post("/api/projects", json={"name": "Final report"}).json()["id"]
        self.client.post(f"/api/projects/{project_id}/requirements", json={"text": "Include a clear research question."}).raise_for_status()
        task_id = self.client.post(f"/api/projects/{project_id}/tasks", json={"due": future_date(3), "title": "Draft main section", "owner_id": self.client.get("/api/auth/me").json()["id"], "evidence": "research question"}).json()["id"]
        self.client.patch(f"/api/projects/{project_id}/tasks/{task_id}", json={"status": "Submitted"}).raise_for_status()
        report_id = self.client.post(f"/api/projects/{project_id}/sources", data={"kind": "report", "text": "The research question is clear.", "expected_source_id": 0}).json()["id"]
        self.client.patch(f"/api/projects/{project_id}/tasks/{task_id}", json={"merged_to_report": True}).raise_for_status()
        issue_id = self.client.post(f"/api/projects/{project_id}/tasks/{task_id}/issues", json={"content": "Check the citation"}).json()["id"]
        deliverable_id = self.client.post(f"/api/projects/{project_id}/deliverables", json={"title": "Slides"}).json()["id"]
        slides = b"sample slide bytes"
        self.client.post(f"/api/projects/{project_id}/deliverables/{deliverable_id}/file", files={"file": ("slides.pptx", slides, "application/octet-stream")}).raise_for_status()
        self.assertEqual(self.client.get(f"/api/projects/{project_id}/deliverables/{deliverable_id}/file").content, slides)
        with patch.object(server, "ilmu", fake_ilmu):
            checked = self.client.post(f"/api/projects/{project_id}/checks", data=final_check_args(self.client, project_id, report_id))
        self.assertEqual(checked.status_code, 200)
        self.assertEqual(self.client.post(f"/api/projects/{project_id}/submission", json={"status": "Ready"}).status_code, 409)
        self.client.patch(f"/api/projects/{project_id}/issues/{issue_id}", json={"resolved": True}).raise_for_status()
        self.client.patch(f"/api/projects/{project_id}/deliverables/{deliverable_id}", json={"title": "Slides", "file_ref": "Uploaded: slides.pptx", "status": "Ready"}).raise_for_status()
        self.client.post(f"/api/projects/{project_id}/submission", json={"status": "Ready"}).raise_for_status()
        self.client.patch(f"/api/projects/{project_id}/deliverables/{deliverable_id}", json={"title": "Slides", "file_ref": "Uploaded: slides.pptx", "status": "Submitted"}).raise_for_status()
        self.client.post(f"/api/projects/{project_id}/submission", json={"status": "Submitted", "submitted_by": "Aisha", "submitted_where": "Moodle"}).raise_for_status()
        self.assertEqual(self.client.get("/api/projects").json()[0]["submission_status"], "Submitted")
        changed = self.client.post(f"/api/projects/{project_id}/sources", data={"kind": "report", "text": "A newer report.", "expected_source_id": report_id})
        self.assertEqual(changed.status_code, 200)
        state = self.client.get(f"/api/projects/{project_id}").json()
        self.assertEqual(state["submission_status"], "Submitted")
        self.assertIsNone(state["hand_ins"][0]["report_id"])
        self.assertEqual(state["tasks"][0]["merged_to_report"], 0)
        self.assertTrue(state["checks"][0]["stale"])
        self.assertEqual(self.client.post(f"/api/projects/{project_id}/checks", data=final_check_args(self.client, project_id, report_id)).status_code, 409)

    def test_requirement_supersession_conflict_and_owner_handoff(self):
        project_id = self.client.post("/api/projects", json={"name": "Changing brief"}).json()["id"]
        invite = self.client.get(f"/api/projects/{project_id}").json()["invite_code"]
        self.member.post(f"/api/join/{invite}").raise_for_status()
        old_id = self.client.post(f"/api/projects/{project_id}/requirements", json={"text": "Write 1500 words"}).json()["id"]
        announcement_id = self.client.post(f"/api/projects/{project_id}/sources", data={"kind": "announcement", "text": "The word limit is now 1800."}).json()["id"]
        new_id = self.client.post(f"/api/projects/{project_id}/requirements", json={"text": "Write 1800 words", "source_id": announcement_id, "supersedes_id": old_id}).json()["id"]
        requirements = self.client.get(f"/api/projects/{project_id}").json()["requirements"]
        self.assertEqual([(r["id"], r["active"]) for r in requirements], [(old_id, 0), (new_id, 1)])
        task_id = self.client.post(f"/api/projects/{project_id}/tasks", json={"due": future_date(3), "title": "Draft report"}).json()["id"]
        self.assertEqual(self.client.patch(f"/api/projects/{project_id}/tasks/{task_id}", json={"status": "In progress", "expected_updated_at": 0}).status_code, 409)
        member_id = self.member.get("/api/auth/me").json()["id"]
        self.assertEqual(self.client.post(f"/api/projects/{project_id}/leave").status_code, 409)
        self.client.post(f"/api/projects/{project_id}/owner", json={"user_id": member_id}).raise_for_status()
        self.client.post(f"/api/projects/{project_id}/leave").raise_for_status()
        self.assertEqual(self.member.get(f"/api/projects/{project_id}").json()["role"], "owner")

    def test_compound_requirement_needs_distinct_exact_citations(self):
        project_id = self.client.post("/api/projects", json={"name": "Compound check"}).json()["id"]
        base = f"/api/projects/{project_id}"
        rid = self.client.post(base + "/requirements", json={"text": "Name the speaker; Give the timestamp"}).json()["id"]
        source = self.client.post(base + "/sources", data={"kind": "report", "text": "The speaker was Mira Chen. Her comment begins at 08:22."}).json()["id"]
        target = f"report:{source}"
        pin = self.client.get(base).json()["final_input_hash"]
        data = {"kind": "final", "expected_source_id": source, "expected_input_hash": pin}
        first = {"part_index": 1, "source_id": target, "evidence_quote": "Mira Chen"}
        valid = {"part_index": 2, "source_id": target, "evidence_quote": "08:22"}
        for second, expected in ((None, "unable_to_determine"),
                                 (dict(first, part_index=2), "unable_to_determine"),
                                 (dict(valid, source_id="report:999"), "unable_to_determine"),
                                 (valid, "evidence_found")):
            with self.subTest(second=second), patch.object(server, "ilmu", return_value={"items": [
                {"requirement_id": rid, "status": "evidence_found", "source_id": target,
                 "evidence_quote": "Mira Chen", "evidence_parts": [first] + ([second] if second else [])}
            ]}):
                response = self.client.post(base + "/checks", data=data)
                response.raise_for_status()
                item = response.json()["items"][0]
                self.assertEqual(item["status"], expected)
                self.assertEqual(item["evidence_parts"][0]["evidence_quote"], "Mira Chen")
                self.assertEqual(bool(item["evidence_parts"][1]["evidence_source"]), expected == "evidence_found")

    def test_personal_ilmu_key_is_verified_isolated_and_cleared(self):
        import httpx
        key = "demo-personal-key-not-real"
        real_client = httpx.AsyncClient
        path = "/api/settings/ilmu"
        calls = []
        def provider(request):
            self.assertEqual(str(request.url), "https://api.ilmu.ai/v1/chat/completions")
            calls.append(request.headers.get("Authorization"))
            if request.headers.get("Authorization") != f"Bearer {key}":
                return httpx.Response(401, json={"error": "upstream payload is private"})
            content = ("OK" if b"Reply only with OK." in request.content else json.dumps({
                "requirements": [{"text":"Include a clear research question.",
                                  "source_quote":"Include a clear research question."}]}))
            return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})
        self.assertEqual(TestClient(server.app).post(path, json={"key": key}).status_code, 401)
        self.assertEqual(self.client.post(path, headers={"Origin":"https://different.example"}, json={"key":key}).status_code, 403)
        with patch.object(server, "API_BASE", "https://unrelated.example/v1"), patch.dict(server.os.environ, {"ILMU_API_KEY": ""}), patch.object(
            server.httpx, "AsyncClient", side_effect=lambda **kw: real_client(transport=httpx.MockTransport(provider), **kw)
        ):
            invalid = self.client.post(path, json={"key":"invalid-test-key"})
            self.assertEqual(invalid.status_code, 502)
            self.assertNotIn("upstream payload", invalid.text)
            connected = self.client.post(path, json={"key": key})
            connected.raise_for_status()
            self.assertNotIn(key, connected.text)
            self.assertEqual(connected.headers["cache-control"], "no-store")
            self.assertTrue(self.client.get(path).json()["connected"])
            self.assertFalse(self.member.get(path).json()["connected"])
            pid = self.client.post("/api/projects", json={"name":"API key test"}).json()["id"]
            source = self.client.post(f"/api/projects/{pid}/sources",
                data={"kind":"brief","text":"Include a clear research question."})
            source.raise_for_status()
            extracted = self.client.post(f"/api/projects/{pid}/requirements/suggest?source_id={source.json()['id']}")
            extracted.raise_for_status()
            self.assertGreaterEqual(calls.count(f"Bearer {key}"), 2)
            self.client.delete(path).raise_for_status()
            self.assertFalse(self.client.get(path).json()["connected"])
            self.client.post(path, json={"key":key}).raise_for_status()
            session = server.personal_ilmu_session(self.client.cookies.get("threadline_session"))
            self.client.post("/api/auth/logout").raise_for_status()
            self.assertIsNone(server.personal_ilmu_key(session))

    def test_ilmu_trims_key_and_does_not_echo_transport_header_errors(self):
        import httpx
        key = "fixture-test-token"
        real_client = httpx.AsyncClient
        def provider(request):
            self.assertEqual(request.headers["Authorization"], f"Bearer {key}")
            return httpx.Response(200, json={"choices": [{"message": {"content": '{"ok": true}'}}]})
        with patch.dict(server.os.environ, {"ILMU_API_KEY": key + "\n"}), patch.object(
            server.httpx, "AsyncClient", side_effect=lambda **kw: real_client(transport=httpx.MockTransport(provider), **kw)
        ):
            self.assertEqual(asyncio.run(server.ilmu([])), {"ok": True})
        def bad_transport(request):
            raise httpx.LocalProtocolError(f"Bad header Bearer {key}")
        with patch.dict(server.os.environ, {"ILMU_API_KEY": key}), patch.object(
            server.httpx, "AsyncClient", side_effect=lambda **kw: real_client(transport=httpx.MockTransport(bad_transport), **kw)
        ):
            with self.assertRaises(server.HTTPException) as caught:
                asyncio.run(server.ilmu([]))
            self.assertNotIn(key, str(caught.exception.detail))
            self.assertEqual(caught.exception.status_code, 502)

    def test_competition_flash_returns_structured_text_without_provider_json_flag(self):
        import httpx
        real_client = httpx.AsyncClient
        def provider(request):
            data = json.loads(request.content)
            self.assertEqual(data["model"], "ilmu-glm-5.3-flash")
            self.assertNotIn("response_format", data)
            self.assertIn("JSON object", data["messages"][0]["content"])
            return httpx.Response(200, json={"choices": [{"message": {"content": chr(96)*3 + 'json\n{"items": []}\n' + chr(96)*3}}]})
        with patch.dict(server.os.environ, {"ILMU_API_KEY": "fixture-test-token"}), patch.object(
            server.httpx, "AsyncClient", side_effect=lambda **kw: real_client(transport=httpx.MockTransport(provider), **kw)
        ):
            self.assertEqual(asyncio.run(server.ilmu([], model="ilmu-glm-5.3-flash")), {"items": []})

    def test_document_extraction(self):
        docx = io.BytesIO()
        with zipfile.ZipFile(docx, "w") as archive:
            archive.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Research question</w:t></w:r></w:p></w:body></w:document>')
        self.assertIn("Research question", asyncio.run(server.extract_file("report.docx", docx.getvalue())))
        pdf = server.fitz.open()
        page = pdf.new_page()
        page.insert_text((72, 72), "Methodology and evidence are explained in this report.")
        self.assertIn("Methodology", asyncio.run(server.extract_file("report.pdf", pdf.tobytes())))

    def test_mixed_pdf_keeps_readable_pages_and_reports_partial_coverage(self):
        project_id = self.client.post("/api/projects", json={"name": "Mixed PDF"}).json()["id"]
        base = f"/api/projects/{project_id}"
        rid = self.client.post(base + "/requirements", json={"text": "Explain the finding"}).json()["id"]
        marker = "Known facts remain visible on the first page of this test."
        with server.fitz.open() as document:
            document.new_page().insert_text((72, 72), marker)
            document.new_page()
            raw = document.tobytes()
        with patch.object(server, "vision_text", return_value=""):
            source = self.client.post(base + "/sources", data={"kind": "report"},
                                      files={"file": ("mixed.pdf", raw, "application/pdf")})
        source.raise_for_status()
        saved = source.json()
        self.assertEqual(saved["extraction_status"], "partial")
        self.assertIn(marker, saved["content"])
        self.assertNotIn("[Page 2]", saved["content"])
        self.assertEqual(self.client.get(f"{base}/sources/{saved['id']}/file").content, raw)
        project = self.client.get(base).json()
        with patch.object(server, "ilmu", return_value={"items": [{"requirement_id": rid, "status": "possible_gap"}]}):
            checked = self.client.post(base + "/checks", data={"kind": "final", "expected_source_id": saved["id"],
                                       "expected_input_hash": project["final_input_hash"]})
        checked.raise_for_status()
        self.assertEqual(checked.json()["coverage"]["materials"][0]["status"], "partial")
        self.assertEqual(checked.json()["items"][0]["status"], "unable_to_determine")

    def test_attachment_discussion_pins_version_after_new_upload(self):
        project_id = self.client.post("/api/projects", json={"name": "Versioned discussion"}).json()["id"]
        base = f"/api/projects/{project_id}"
        task_id = self.client.post(base + "/tasks", json={"due": future_date(3), "title": "Draft method"}).json()["id"]
        other_id = self.client.post(base + "/tasks", json={"due": future_date(3), "title": "Draft elsewhere"}).json()["id"]
        route = f"{base}/tasks/{task_id}"
        first = self.client.post(route + "/evidence-file", files={"file": ("method.txt", b"Version one.", "text/plain")}).json()["id"]
        self.client.post(route + "/comments", json={"content": "Check this version", "attachment_id": first}).raise_for_status()
        self.client.post(route + "/issues", json={"content": "Needs sources", "attachment_id": first}).raise_for_status()
        second = self.client.post(route + "/evidence-file", files={"file": ("method.txt", b"Version two.", "text/plain")}).json()["id"]
        self.assertNotEqual(first, second)
        project = self.client.get(base).json()
        self.assertEqual(project["comments"][0]["attachment_id"], first)
        self.assertEqual(project["issues"][0]["attachment_name"], "method.txt")
        self.assertEqual(self.client.post(f"{base}/tasks/{other_id}/comments",
            json={"content": "Not this task's file", "attachment_id": first}).status_code, 400)

    def test_teacher_only_sees_explicitly_shared_progress_and_links(self):
        teacher = TestClient(server.app)
        teacher.post("/api/auth/register", json={"name": "Teacher", "email": f"teacher-{server.now()}-{id(self)}@example.com", "password": "long-password-4"}).raise_for_status()
        project_id = self.client.post("/api/projects", json={"name": "Group work"}).json()["id"]
        hidden = self.client.post(f"/api/projects/{project_id}/tasks", json={"due": future_date(3), "title": "Private draft"}).json()["id"]
        shared = self.client.post(f"/api/projects/{project_id}/tasks", json={"due": future_date(3), "title": "Shared milestone", "teacher_visible": True}).json()["id"]
        self.client.post(f"/api/projects/{project_id}/resources", json={"name": "Internal notes", "url": "https://example.com/private"}).raise_for_status()
        self.client.post(f"/api/projects/{project_id}/resources", json={"name": "Shared report", "url": "https://example.com/report", "teacher_visible": True}).raise_for_status()
        email = teacher.get("/api/auth/me").json()["email"]
        self.client.post(f"/api/projects/{project_id}/teacher-invite", json={"email": email}).raise_for_status()
        preview = self.client.get(f"/api/projects/{project_id}/teacher-share").json()
        self.client.post(f"/api/projects/{project_id}/teacher-share", json={"enabled": True, "expected_snapshot_hash": preview["snapshot_hash"]}).raise_for_status()
        view = teacher.get(f"/api/projects/{project_id}").json()
        self.assertEqual([t["title"] for t in view["tasks"]], ["Shared milestone"])
        self.assertEqual([r["name"] for r in view["resources"]], ["Shared report"])
        self.client.patch(f"/api/projects/{project_id}", json={"name": "Changed privately"}).raise_for_status()
        self.assertEqual(teacher.get(f"/api/projects/{project_id}").json()["name"], "Group work")
        self.assertEqual(view["sources"], [])
        self.assertEqual(view["requirements"], [])
        self.assertEqual(teacher.patch(f"/api/projects/{project_id}/tasks/{shared}", json={"status": "Submitted"}).status_code, 403)
        self.client.patch(f"/api/projects/{project_id}/tasks/{hidden}", json={"teacher_visible": True}).raise_for_status()
        self.assertEqual(len(teacher.get(f"/api/projects/{project_id}").json()["tasks"]), 1)
        preview = self.client.get(f"/api/projects/{project_id}/teacher-share").json()
        self.client.post(f"/api/projects/{project_id}/teacher-share", json={"enabled": True, "expected_snapshot_hash": preview["snapshot_hash"]}).raise_for_status()
        self.assertEqual(len(teacher.get(f"/api/projects/{project_id}").json()["tasks"]), 2)
        self.client.post(f"/api/projects/{project_id}/teacher-share", json={"enabled": False}).raise_for_status()
        self.assertEqual(teacher.get(f"/api/projects/{project_id}").json()["tasks"], [])
        self.assertNotIn("submission_where", view)
        self.assertNotIn("hand_ins", view)

    def test_assistant_uses_selected_project_and_teacher_visibility(self):
        teacher = TestClient(server.app)
        teacher.post("/api/auth/register", json={"name": "Teacher", "email": f"assistant-teacher-{server.now()}-{id(self)}@example.com", "password": "long-password-4"}).raise_for_status()
        project_id = self.client.post("/api/projects", json={"name": "Research report", "deadline": future_date(8)}).json()["id"]
        other_id = self.client.post("/api/projects", json={"name": "Different assignment"}).json()["id"]
        hidden_id = self.client.post(f"/api/projects/{project_id}/tasks", json={"due": future_date(3), "title": "Private methodology", "blocker_note": "Confidential blocker"}).json()["id"]
        shared_id = self.client.post(f"/api/projects/{project_id}/tasks", json={"due": future_date(3), "title": "Shared milestone", "teacher_visible": True}).json()["id"]
        self.client.post(f"/api/projects/{project_id}/tasks/{hidden_id}/issues", json={"content": "Private question"}).raise_for_status()
        email = teacher.get("/api/auth/me").json()["email"]
        self.client.post(f"/api/projects/{project_id}/teacher-invite", json={"email": email}).raise_for_status()
        preview = self.client.get(f"/api/projects/{project_id}/teacher-share").json()
        self.client.post(f"/api/projects/{project_id}/teacher-share", json={"enabled": True, "expected_snapshot_hash": preview["snapshot_hash"]}).raise_for_status()
        captured = []

        async def assistant_reply(messages, model=server.TEXT_MODEL, json_mode=True):
            facts = json.loads(messages[1]["content"])["facts"]
            captured.append(facts)
            return {"answer": "The shared milestone is recorded.", "references": [{"type": "task", "id": shared_id}, {"type": "task", "id": hidden_id}]}

        with patch.object(server, "ilmu", assistant_reply):
            self.assertEqual(self.other.post(f"/api/projects/{project_id}/assistant", json={"question": "How is it going?"}).status_code, 403)
            response = teacher.post(f"/api/projects/{project_id}/assistant", json={"question": "How is it going?"})
            self.assertEqual(response.status_code, 200)
            self.assertEqual([ref["id"] for ref in response.json()["references"]], [shared_id])
            self.assertEqual([task["title"] for task in captured[-1]["tasks"]], ["Shared milestone"])
            self.assertEqual(captured[-1]["open_issues"], [])
            self.assertNotIn("Confidential blocker", json.dumps(captured[-1]))
            self.client.post(f"/api/projects/{other_id}/assistant", json={"question": "How is it going?"}).raise_for_status()
            self.assertEqual(captured[-1]["project"]["name"], "Different assignment")
            self.assertEqual(captured[-1]["tasks"], [])

    def test_evidence_upload_and_stale_checks(self):
        project_id = self.client.post("/api/projects", json={"name": "Report project"}).json()["id"]
        requirement_id = self.client.post(f"/api/projects/{project_id}/requirements", json={"text": "Explain the method", "confirmed": True}).json()["id"]
        task_id = self.client.post(f"/api/projects/{project_id}/tasks", json={"due": future_date(3), "title": "Write method", "requirement_id": requirement_id}).json()["id"]
        upload = self.client.post(f"/api/projects/{project_id}/tasks/{task_id}/evidence-file", files={"file": ("notes.txt", b"The research question explains the method.", "text/plain")})
        self.assertEqual(upload.status_code, 200)
        self.assertEqual(self.client.get(f"/api/projects/{project_id}/tasks/{task_id}/attachments/{upload.json()['id']}/file").content, b"The research question explains the method.")
        retry = self.client.post(f"/api/projects/{project_id}/tasks/{task_id}/evidence-file", files={"file": ("notes.txt", b"The research question explains the method.", "text/plain")})
        retry.raise_for_status()
        self.assertEqual(retry.json()["id"], upload.json()["id"])
        self.assertTrue(retry.json()["deduplicated"])
        self.assertIn("notes.txt", self.client.get(f"/api/projects/{project_id}").json()["tasks"][0]["evidence"])
        with patch.object(server, "ilmu", fake_ilmu):
            self.client.post(f"/api/projects/{project_id}/checks", data={"kind": "task", "task_id": task_id}).raise_for_status()
            self.client.post(f"/api/projects/{project_id}/sources", data={"kind": "report", "text": "The research question explains the method."}).raise_for_status()
            self.client.post(f"/api/projects/{project_id}/checks", data=final_check_args(self.client, project_id)).raise_for_status()
        before = self.client.get(f"/api/projects/{project_id}").json()
        self.assertTrue(all(not check["stale"] for check in before["checks"]))
        self.client.patch(f"/api/projects/{project_id}/requirements/{requirement_id}", json={"text": "Explain the method and limitations", "confirmed": True}).raise_for_status()
        after_requirement_edit = self.client.get(f"/api/projects/{project_id}").json()
        self.assertTrue(all(check["stale"] for check in after_requirement_edit["checks"]))
        self.client.patch(f"/api/projects/{project_id}/tasks/{task_id}", json={"evidence": "A revised method."}).raise_for_status()
        self.client.post(f"/api/projects/{project_id}/sources", data={"kind": "report", "text": "A revised method."}).raise_for_status()
        after = self.client.get(f"/api/projects/{project_id}").json()
        self.assertTrue(all(check["stale"] for check in after["checks"]))

    def test_schedule_validates_project_timezone_and_preserves_existing_deadlines(self):
        # 16:30 UTC is already the next date in Kuala Lumpur.
        first = int(datetime(2026, 12, 7, 16, 30, tzinfo=timezone.utc).timestamp())
        payload = {"name": "Scheduling", "timezone": "Asia/Kuala_Lumpur", "deadline": "2026-12-07"}
        with patch.object(server, "now", return_value=first):
            self.assertEqual(self.client.post("/api/projects", json=payload).status_code, 400)
            payload["deadline"] = "2026-12-08"
            pid = self.client.post("/api/projects", json=payload).json()["id"]
            base = f"/api/projects/{pid}"
            requirement = self.client.post(base + "/requirements", json={"text": "Include the conclusion."}).json()["id"]
            owner = self.client.get("/api/auth/me").json()["id"]
            for path, title in [("tasks", "Write the draft"), ("deliverables", "Prepare slides")]:
                self.assertEqual(self.client.post(base + "/" + path, json={"title": title, "due": "2026-12-07"}).status_code, 400)
            plan = {"items": [{"title": "Review the conclusion", "owner_id": owner, "requirement_id": requirement, "due": "2026-12-07"}]}
            self.assertEqual(self.client.post(base + "/sections/confirm", json=plan).status_code, 400)
            self.assertEqual(self.client.get(base).json()["tasks"], [])
            plan["items"][0]["due"] = "2026-12-08"
            task = self.client.post(base + "/sections/confirm", json=plan).json()["task_ids"][0]
            deliverable = self.client.post(base + "/deliverables", json={"title": "Review slides", "due": "2026-12-08"}).json()["id"]
            self.assertEqual(self.client.post(base + "/submission", json={"status": "Submitted", "submitted_by": "Aisha", "submitted_where": "Portal", "submitted_at": "2026-12-08T01:00:00+08:00"}).status_code, 400)
            self.client.post(base + "/submission", json={"status": "Submitted", "submitted_by": "Aisha", "submitted_where": "Portal", "submitted_at": "2026-12-07T23:30:00+08:00"}).raise_for_status()
        with patch.object(server, "now", return_value=first + 86400):
            self.client.patch(base, json={"name": "Renamed", "deadline": "2026-12-08"}).raise_for_status()
            self.client.patch(base + f"/tasks/{task}", json={"status": "In progress", "due": "2026-12-08"}).raise_for_status()
            self.client.patch(base + f"/deliverables/{deliverable}", json={"title": "Updated slides", "due": "2026-12-08"}).raise_for_status()
            self.assertEqual(self.client.patch(base, json={"deadline": "2026-12-07"}).status_code, 400)
            self.assertEqual(self.client.patch(base + f"/tasks/{task}", json={"due": "2026-12-07"}).status_code, 400)
            self.assertEqual(self.client.patch(base + f"/deliverables/{deliverable}", json={"title": "Updated slides", "due": "2026-12-07"}).status_code, 400)
            self.assertEqual(self.client.patch(base + f"/tasks/{task}", json={"due": ""}).status_code, 400)

    def test_requirement_text_edit_preserves_confirmation_and_skips_timing_for_work(self):
        pid = self.client.post("/api/projects", json={"name": "Requirements"}).json()["id"]
        base = f"/api/projects/{pid}"
        pending = self.client.post(base + "/requirements", json={"text": "Include an introduction.", "confirmed": False}).json()["id"]
        self.client.patch(base + f"/requirements/{pending}", json={"text": "Include a brief introduction."}).raise_for_status()
        self.assertFalse(self.client.get(base).json()["requirements"][0]["confirmed"])
        self.assertEqual(self.client.patch(base + f"/requirements/{pending}", json={"text": " x "}).status_code, 400)
        timing = self.client.post(base + "/requirements", json={"text": "Submit through the university portal.", "confirmed": True}).json()["id"]
        self.assertEqual(self.client.post(base + "/tasks", json={"due": future_date(3), "title": "Prepare report", "requirement_id": timing}).status_code, 400)

    def test_attachment_only_evidence_can_be_submitted_without_claiming_ai_readability(self):
        pid = self.client.post("/api/projects", json={"name": "Attachments"}).json()["id"]
        base = f"/api/projects/{pid}"
        self.client.post(base + "/requirements", json={"text": "Explain the research question."}).raise_for_status()
        owner = self.client.get("/api/auth/me").json()["id"]
        task = self.client.post(base + "/tasks", json={"due": future_date(3), "title": "Upload the diagram", "owner_id": owner}).json()["id"]
        with patch.object(server, "extract_file", return_value=""):
            upload = self.client.post(base + f"/tasks/{task}/evidence-file", files={"file": ("diagram.png", base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg=="), "image/png")})
        upload.raise_for_status()
        self.assertEqual(upload.json()["extraction_status"], "unavailable")
        self.client.patch(base + f"/tasks/{task}", json={"status": "Submitted"}).raise_for_status()
        self.assertEqual(self.client.post(base + "/checks", data={"kind": "task", "task_id": task}).status_code, 409)

    def test_validation_and_owner_clear(self):
        self.assertEqual(self.client.post("/api/projects", json={"name": "  "}).status_code, 400)
        self.assertEqual(self.client.post("/api/projects", json={"name": "Valid", "deadline": "not-a-date"}).status_code, 400)
        project_id = self.client.post("/api/projects", json={"name": "Valid"}).json()["id"]
        self.assertEqual(self.client.post(f"/api/projects/{project_id}/requirements", json={"text": "   "}).status_code, 400)
        self.assertEqual(self.client.post(f"/api/projects/{project_id}/tasks", json={"due": future_date(3), "title": "  "}).status_code, 400)
        outsider_id = self.other.get("/api/auth/me").json()["id"]
        self.assertEqual(self.client.post(f"/api/projects/{project_id}/tasks", json={"due": future_date(3), "title": "Wrong participant", "participant_ids": [outsider_id]}).status_code, 400)
        member_id = self.client.get("/api/auth/me").json()["id"]
        task_id = self.client.post(f"/api/projects/{project_id}/tasks", json={"due": future_date(3), "title": "Assigned", "owner_id": member_id}).json()["id"]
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
        self.assertEqual(self.client.post(f"/api/projects/{project_id}/tasks", json={"due": future_date(3), "title": "Cannot link yet", "requirement_id": requirement_id}).status_code, 400)
        task_id = self.client.post(f"/api/projects/{project_id}/tasks", json={"due": future_date(3), "title": "Independent work", "evidence": "Research question"}).json()["id"]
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

    def _suggest(self, project_id, brief_text, suggestions):
        """Save a brief, run suggest with a stubbed model, return (response, state)."""
        base = f"/api/projects/{project_id}"
        self.client.post(base + "/sources", data={"kind": "brief", "text": brief_text}).raise_for_status()
        with patch.object(server, "ilmu", return_value={"requirements": suggestions}):
            response = self.client.post(base + "/requirements/suggest")
        return response, self.client.get(base).json()

    def test_quote_mismatch_is_saved_as_needs_review_not_dropped(self):
        project_id = self.client.post("/api/projects", json={"name": "Quote review"}).json()["id"]
        base = f"/api/projects/{project_id}"
        brief = "Include a methods section. Support every claim with at least 8 scholarly sources published no earlier than 2020."
        response, state = self._suggest(project_id, brief, [
            # Paraphrased quote: not verbatim in the brief. Old code dropped it silently.
            {"text": "Cite at least 8 scholarly sources published 2020 or later.", "source_quote": "at least 8 scholarly sources (2020 or later)"},
            {"text": "Include a methods section.", "source_quote": "Include a methods section."},
        ])
        response.raise_for_status()
        body = response.json()
        self.assertEqual(body["added"], 1)
        self.assertEqual(body["needs_review"], 1)
        requirements = state["requirements"]
        self.assertEqual(len(requirements), 2)
        flagged = next(r for r in requirements if "8 scholarly sources" in r["text"])
        self.assertEqual(flagged["review_status"], "needs_review")
        self.assertFalse(flagged["confirmed"])
        # A needs-review item keeps a verbatim copy's behaviour: confirmable after human check.
        solid = next(r for r in requirements if r["text"] == "Include a methods section.")
        self.assertEqual(solid["review_status"], "verified")
        # Confirming the flagged item records the human verification.
        ids = {r["id"]: True for r in requirements}
        self.client.post(base + "/requirements/confirm", json={"choices": ids}).raise_for_status()
        for row in self.client.get(base).json()["requirements"]:
            self.assertEqual(row["review_status"], "verified", row["text"])
            self.assertTrue(row["confirmed"])

    def test_choice_rule_becomes_one_requirement_and_both_options_are_not_mandatory(self):
        project_id = self.client.post("/api/projects", json={"name": "Choice rule"}).json()["id"]
        base = f"/api/projects/{project_id}"
        brief = ("The report must include either a case study of a comparable product or a worked example "
                 "applying the framework, but not both.")
        response, state = self._suggest(project_id, brief, [
            {"text": "Include either a case study or a worked example, but not both.", "source_quote": "either a case study of a comparable product or a worked example", "choice": True},
        ])
        response.raise_for_status()
        requirements = state["requirements"]
        self.assertEqual(len(requirements), 1)
        self.assertTrue(requirements[0]["choice_rule"])
        self.assertEqual(response.json()["added"], 1)
        # Final check: one item for the choice requirement, not one per option.
        member_id = self.client.get("/api/auth/me").json()["id"]
        self.client.patch(f"{base}/requirements/{requirements[0]['id']}", json={"text": requirements[0]["text"], "confirmed": True}).raise_for_status()
        self.client.post(f"{base}/tasks", json={"title": "Case study", "owner_id": member_id, "requirement_id": requirements[0]["id"], "due": future_date(3)}).raise_for_status()
        self.client.post(base + "/sources", data={"kind": "report", "text": "Our case study covers a comparable product."}).raise_for_status()
        with patch.object(server, "ilmu", fake_ilmu):
            check = self.client.post(base + "/checks", data=final_check_args(self.client, project_id))
        self.assertEqual(check.status_code, 200)
        self.assertEqual(len(check.json()["items"]), 1)

    def test_deadline_deliverable_is_kept_while_only_timing_is_excluded(self):
        project_id = self.client.post("/api/projects", json={"name": "Deadline deliverable"}).json()["id"]
        base = f"/api/projects/{project_id}"
        brief = "Submit a draft of section 2 by the meeting. The final report is due on the portal in week 10."
        response, state = self._suggest(project_id, brief, [
            # The deliverable ("draft of section 2") must survive the timing filter.
            {"text": "Prepare a draft of section 2 before the meeting.", "source_quote": "Submit a draft of section 2 by the meeting"},
            {"text": "Submit the final report on the portal in week 10.", "source_quote": "The final report is due on the portal in week 10"},
        ])
        response.raise_for_status()
        texts = [r["text"] for r in state["requirements"]]
        self.assertTrue(any("section 2" in t for t in texts), texts)
        self.assertEqual(response.json()["skipped_logistics"], 1)
        self.assertEqual(response.json()["added"], 1)

    def test_exact_numbers_survive_extraction(self):
        project_id = self.client.post("/api/projects", json={"name": "Exact numbers"}).json()["id"]
        base = f"/api/projects/{project_id}"
        brief = ("Support every claim with at least 8 scholarly sources published no earlier than 2020. "
                 "The report body is limited to 2,500 words (+/- 10%).")
        response, state = self._suggest(project_id, brief, [
            {"text": "Cite at least 8 scholarly sources published no earlier than 2020.", "source_quote": "at least 8 scholarly sources published no earlier than 2020"},
            {"text": "Keep the report body within 2,500 words (+/- 10%).", "source_quote": "limited to 2,500 words (+/- 10%)"},
        ])
        response.raise_for_status()
        joined = " ".join(r["text"] for r in state["requirements"])
        for number in ("8", "2020", "2,500", "10%"):
            self.assertIn(number, joined)

    def test_duplicate_extraction_across_sources_and_paraphrase(self):
        project_id = self.client.post("/api/projects", json={"name": "Duplicate extraction"}).json()["id"]
        base = f"/api/projects/{project_id}"
        brief = "Cite at least 8 scholarly sources published no earlier than 2020."
        response, _ = self._suggest(project_id, brief, [
            {"text": "Cite at least 8 scholarly sources published no earlier than 2020.", "source_quote": "at least 8 scholarly sources published no earlier than 2020"},
        ])
        response.raise_for_status()
        # Same wording again from the same source: dropped.
        with patch.object(server, "ilmu", return_value={"requirements": [
            {"text": "Cite at least 8 scholarly sources published no earlier than 2020.", "source_quote": "at least 8 scholarly sources published no earlier than 2020"},
        ]}):
            again = self.client.post(base + "/requirements/suggest")
        self.assertEqual(again.json()["added"], 0)
        # Paraphrase of an existing requirement: one row, flagged for human
        # review instead of a second auto-confirmed copy.
        with patch.object(server, "ilmu", return_value={"requirements": [
            {"text": "Use 8 or more recent scholarly sources for every claim.", "source_quote": "at least 8 scholarly sources published no earlier than 2020"},
        ]}):
            paraphrase = self.client.post(base + "/requirements/suggest")
        body = paraphrase.json()
        self.assertEqual(body["added"], 0)
        self.assertEqual(body["needs_review"], 1)
        rows = [r for r in self.client.get(base).json()["requirements"] if r["review_status"] == "needs_review"]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["text"], "Use 8 or more recent scholarly sources for every claim.")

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
        task_id = self.client.post(f"/api/projects/{project_id}/tasks", json={"due": future_date(3), "title": "Assigned", "owner_id": member_id, "participant_ids": [member_id]}).json()["id"]
        self.assertEqual(self.member.patch(f"/api/projects/{project_id}", json={"name": "No"}).status_code, 403)
        self.client.patch(f"/api/projects/{project_id}", json={"name": "Updated", "deadline": future_date(9)}).raise_for_status()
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
        self.assertEqual(self.member.post(f"/api/join/{new_code}").status_code, 404)
        replacement = self.client.get(f"/api/projects/{project_id}").json()["invite_code"]
        self.other.post(f"/api/join/{replacement}").raise_for_status()
        email = self.other.get("/api/auth/me").json()["email"]
        self.assertEqual(self.client.post(f"/api/projects/{project_id}/teacher-invite", json={"email": email}).status_code, 409)


    def test_postgres_duplicate_email_returns_409(self):
        """Under Postgres a duplicate signup must surface as 409, not a 500."""
        email = self.client.get("/api/auth/me").json()["email"]
        response = self.client.post("/api/auth/register", json={"name": "Dup", "email": email, "password": "long-password-9"})
        self.assertEqual(response.status_code, 409)


class AssistantResponse(unittest.TestCase):
    def test_teacher_payload_excludes_private_fields_and_rejects_bad_references(self):
        project = {"name": "Shared project", "course": "BIO 101", "deadline": future_date(8), "role": "teacher", "tasks": [{"id": 7, "title": "Shared milestone", "status": "In progress", "due": future_date(6), "owner_name": "Aisha", "blocker_note": "Private note"}], "issues": [{"id": 9, "content": "Private issue"}], "requirements": [{"id": 11, "text": "Private requirement"}], "checks": [{"kind": "final", "result_json": "[]", "stale": False}]}
        captured = []

        async def reply(messages, model=server.TEXT_MODEL, json_mode=True):
            captured.append(json.loads(messages[1]["content"]))
            return {"answer": "The shared milestone is in progress.", "references": [{"type": "task", "id": 7}, {"type": "issue", "id": 9}, {"type": "requirement", "id": 11}]}

        request = server.Request({"type": "http", "headers": [], "method": "POST", "path": "/api/projects/1/assistant"})
        with patch.object(server, "get_project", return_value=project), patch.object(server, "ilmu", reply):
            result = asyncio.run(server.ask_project_assistant(1, server.AssistantQuestion(question="What is the progress?"), request, "test-session"))
        self.assertEqual(result["references"], [{"type": "task", "id": 7, "label": "Shared milestone"}])
        self.assertEqual(captured[0]["facts"]["requirements"], [])
        self.assertEqual(captured[0]["facts"]["open_issues"], [])
        self.assertNotIn("Private note", json.dumps(captured[0]))

        async def no_references(messages, model=server.TEXT_MODEL, json_mode=True):
            return {"answer": "No problem is recorded.", "references": []}

        with patch.object(server, "get_project", return_value=project), patch.object(server, "ilmu", no_references):
            result = asyncio.run(server.ask_project_assistant(1, server.AssistantQuestion(question="Any problems?"), request, "test-session"))
        self.assertEqual(result["references"], [{"type": "tasks", "id": 0, "label": "Team progress"}])


    def test_assistant_returns_friendly_replies_instead_of_provider_errors(self):
        project = {"name":"Example", "course":"", "deadline":"", "role":"member", "tasks":[], "requirements":[]}
        request = server.Request({"type":"http","headers":[],"method":"POST","path":"/api/projects/1/assistant"})
        samples = [
            ({"can_answer":False,"answer":"internal error 105"},"needs_context"),
            ({"answer":"Error 105: private trace"},"unavailable"),
            ({"answer":" "},"unavailable"),
            (server.HTTPException(429,"internal limit"),"busy"),
            (server.HTTPException(504,"private trace"),"timeout"),
            (server.HTTPException(502,"private trace 105"),"unavailable"),
            (server.HTTPException(503,"private trace",headers={"X-Threadline-Ilmu":"not_connected"}),"not_connected"),
            (server.HTTPException(502,"private trace",headers={"X-Threadline-Ilmu":"key_rejected"}),"key_rejected"),
            (server.HTTPException(502,"private trace",headers={"X-Threadline-Ilmu":"default_unavailable"}),"default_unavailable"),
            (TimeoutError(),"timeout"),
        ]
        for sample, state in samples:
            async def model(*args):
                if isinstance(sample, Exception):
                    raise sample
                return sample
            with self.subTest(state=state,sample=sample):
                with patch.object(server,"get_project",return_value=project),patch.object(server,"ilmu",model):
                    result = asyncio.run(server.ask_project_assistant(1,server.AssistantQuestion(question="这个项目的进度？"),request,"test-session"))
                self.assertEqual(result["state"],state)
                self.assertEqual(result["references"],[])
                self.assertNotIn("105",result["answer"])
                self.assertNotIn("private",result["answer"])
                self.assertRegex(result["answer"],r"[\u3400-\u9fff]")

    def test_assistant_ignores_malformed_reference_objects(self):
        project = {"name":"Example", "course":"", "deadline":"", "role":"member", "tasks":[], "requirements":[]}
        request = server.Request({"type":"http","headers":[],"method":"POST","path":"/api/projects/1/assistant"})
        async def model(*args):
            return {"answer":"There are no tasks.", "references":[{"type":[],"id":0}]}
        with patch.object(server,"get_project",return_value=project),patch.object(server,"ilmu",model):
            result = asyncio.run(server.ask_project_assistant(1,server.AssistantQuestion(question="Which tasks are open?"),request,"test-session"))
        self.assertEqual(result["references"],[{"type":"tasks","id":0,"label":"Team progress"}])


@unittest.skipUnless(LIVE_TEST_DATABASE_URL, "THREADLINE_TEST_DATABASE_URL not set; live PostgreSQL validation pending")
class PostgresEndToEnd(unittest.TestCase):
    """Runs the real project flow in a unique schema in the supplied database.

    Requires permission to create a schema. It never creates or drops a database,
    and an ordinary DATABASE_URL alone cannot activate this test.
    """

    @classmethod
    def setUpClass(cls):
        import psycopg
        from psycopg import sql
        cls.schema = f"threadline_test_{secrets.token_hex(6)}"
        cls.original_url, cls.original_schema = server.DATABASE_URL, server.DATABASE_SCHEMA
        with psycopg.connect(LIVE_TEST_DATABASE_URL, connect_timeout=10) as conn:
            conn.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(cls.schema)))
        server.DATABASE_URL, server.DATABASE_SCHEMA = LIVE_TEST_DATABASE_URL, cls.schema
        try:
            server.init_db()
        except Exception:
            server.DATABASE_URL, server.DATABASE_SCHEMA = cls.original_url, cls.original_schema
            with psycopg.connect(LIVE_TEST_DATABASE_URL, connect_timeout=10) as conn:
                conn.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(cls.schema)))
            raise

    @classmethod
    def tearDownClass(cls):
        import psycopg
        from psycopg import sql
        try:
            with psycopg.connect(LIVE_TEST_DATABASE_URL, connect_timeout=10) as conn:
                conn.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(cls.schema)))
        finally:
            server.DATABASE_URL, server.DATABASE_SCHEMA = cls.original_url, cls.original_schema

    def test_full_project_flow_on_postgres(self):
        with patch.object(server, "ilmu", fake_ilmu):
            owner = TestClient(server.app)
            member = TestClient(server.app)
            suffix = str(server.now()) + secrets.token_hex(3)
            owner.post("/api/auth/register", json={"name": "Owner", "email": f"pg-o{suffix}@example.com", "password": "long-password-1"}).raise_for_status()
            member.post("/api/auth/register", json={"name": "Peer", "email": f"pg-m{suffix}@example.com", "password": "long-password-2"}).raise_for_status()
            project_id = owner.post("/api/projects", json={"name": "PG flow", "deadline": future_date(20)}).json()["id"]
            invite = owner.get(f"/api/projects/{project_id}").json()["invite_code"]
            member.post(f"/api/join/{invite}").raise_for_status()
            owner.post(f"/api/projects/{project_id}/sources", data={"kind": "brief", "text": "Include a clear research question."}).raise_for_status()
            self.assertEqual(owner.post(f"/api/projects/{project_id}/requirements/suggest").json()["added"], 1)
            requirement_id = owner.get(f"/api/projects/{project_id}").json()["requirements"][0]["id"]
            member.patch(f"/api/projects/{project_id}/requirements/{requirement_id}", json={"text": "Include a clear research question.", "confirmed": True}).raise_for_status()
            member_id = member.get("/api/auth/me").json()["id"]
            task_id = owner.post(f"/api/projects/{project_id}/tasks", json={"title": "Draft intro", "owner_id": member_id, "participant_ids": [member_id], "requirement_id": requirement_id, "due": future_date(18)}).json()["id"]
            member.patch(f"/api/projects/{project_id}/tasks/{task_id}", json={"evidence": "Our research question is clear."}).raise_for_status()
            member.patch(f"/api/projects/{project_id}/tasks/{task_id}", json={"status": "Submitted"}).raise_for_status()
            owner.post(f"/api/projects/{project_id}/tasks/{task_id}/comments", json={"content": "Looks good."}).raise_for_status()
            member.post(f"/api/projects/{project_id}/tasks/{task_id}/issues", json={"content": "Add a citation."}).raise_for_status()
            owner.post(f"/api/projects/{project_id}/sources", data={"kind": "report", "text": "The research question is clear."}).raise_for_status()
            check = owner.post(f"/api/projects/{project_id}/checks", data=final_check_args(owner, project_id))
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


class GoogleLoginFlow(unittest.TestCase):
    class TokenResponse:
        def raise_for_status(self):
            return None

        def json(self):
            return {"id_token": "signed-token"}

    class TokenClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def post(self, *args, **kwargs):
            return GoogleLoginFlow.TokenResponse()

    def setUp(self):
        self.client = TestClient(server.app)
        self.settings = patch.dict(os.environ, {"GOOGLE_CLIENT_ID": "client-id", "GOOGLE_CLIENT_SECRET": "test-secret", "GOOGLE_REDIRECT_URI": "http://localhost:8000/api/auth/google/callback"})
        self.settings.start()
        self.addCleanup(self.settings.stop)

    def begin(self, mode="login", invite=""):
        url = f"/api/auth/google/start?mode={mode}"
        if invite:
            url += f"&invite={invite}"
        response = self.client.get(url, follow_redirects=False)
        self.assertEqual(response.status_code, 303)
        return parse_qs(urlsplit(response.headers["location"]).query)["state"][0]

    def finish(self, state, email, subject, identity=None):
        claims = identity or {"iss": "https://accounts.google.com", "sub": subject, "email": email, "email_verified": True, "name": "Google Student"}
        with patch.object(server.httpx, "AsyncClient", self.TokenClient), patch.object(server, "verify_google_identity", return_value=claims):
            return self.client.get(f"/api/auth/google/callback?state={state}&code=auth-code", follow_redirects=False)

    def test_google_creates_account_and_reuses_subject(self):
        email = f"google-{secrets.token_hex(6)}@gmail.com"
        state = self.begin()
        self.assertEqual(self.finish(state, email, "google-sub-" + email).status_code, 303)
        original = self.client.get("/api/auth/me").json()
        self.assertTrue(original["google_connected"])
        self.assertEqual(self.client.get(f"/api/auth/google/callback?state={state}&code=again", follow_redirects=False).status_code, 400)
        self.client.post("/api/auth/logout").raise_for_status()
        self.assertEqual(self.finish(self.begin(), email, "google-sub-" + email).status_code, 303)
        self.assertEqual(self.client.get("/api/auth/me").json()["id"], original["id"])

    def test_existing_password_account_requires_explicit_link(self):
        email = f"linked-{secrets.token_hex(6)}@gmail.com"
        self.client.post("/api/auth/register", json={"name": "Existing", "email": email, "password": "long-password-1"}).raise_for_status()
        existing_id = self.client.get("/api/auth/me").json()["id"]
        self.client.post("/api/auth/logout").raise_for_status()
        self.assertIn("google_link_required", self.finish(self.begin(), email, "google-sub-" + email).headers["location"])
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)
        self.client.post("/api/auth/login", json={"email": email, "password": "long-password-1"}).raise_for_status()
        self.assertEqual(self.finish(self.begin("link"), email, "google-sub-" + email).status_code, 303)
        self.assertTrue(self.client.get("/api/auth/me").json()["google_connected"])
        self.client.post("/api/auth/logout").raise_for_status()
        self.assertEqual(self.finish(self.begin(), email, "google-sub-" + email).status_code, 303)
        self.assertEqual(self.client.get("/api/auth/me").json()["id"], existing_id)

    def test_state_cookie_mismatch_rejected(self):
        self.begin()
        response = self.finish("attacker-state-value", f"mismatch-{secrets.token_hex(4)}@gmail.com", "sub-x")
        self.assertEqual(response.status_code, 400)
        self.assertIn("state did not match", response.json()["detail"])
        # a callback with no state cookie at all is rejected as well
        plain = TestClient(server.app)
        self.assertEqual(plain.get("/api/auth/google/callback?state=x&code=c", follow_redirects=False).status_code, 400)

    def test_state_expiry_rejected(self):
        email = f"expired-{secrets.token_hex(6)}@gmail.com"
        state = self.begin()
        with server.database() as db:
            db.execute("UPDATE oauth_states SET expires_at=? WHERE state_hash=?", (server.now() - 1, hashlib.sha256(state.encode()).hexdigest()))
        self.assertEqual(self.finish(state, email, "sub-expired").status_code, 400)
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)

    def test_state_replay_rejected(self):
        email = f"replay-{secrets.token_hex(6)}@gmail.com"
        state = self.begin()
        self.assertEqual(self.finish(state, email, "sub-replay").status_code, 303)
        first_id = self.client.get("/api/auth/me").json()["id"]
        self.client.post("/api/auth/logout").raise_for_status()
        # replaying the same state with a fresh code fails and issues no session
        self.assertEqual(self.finish(state, email, "sub-replay").status_code, 400)
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)
        # and the account is still reachable only through a fresh state
        self.assertEqual(self.finish(self.begin(), email, "sub-replay").status_code, 303)
        self.assertEqual(self.client.get("/api/auth/me").json()["id"], first_id)

    def test_invalid_nonce_rejected(self):
        email = f"nonce-{secrets.token_hex(6)}@gmail.com"
        state = self.begin()
        with server.database() as db:
            stored_nonce = db.execute("SELECT nonce FROM oauth_states WHERE state_hash=?", (hashlib.sha256(state.encode()).hexdigest(),)).fetchone()["nonce"]
        # the verifier server-side rejects whenever the token nonce differs from the state nonce
        def mismatched(token, client_id, nonce):
            self.assertEqual(nonce, stored_nonce)
            raise ValueError("Invalid Google identity")
        with patch.object(server.httpx, "AsyncClient", self.TokenClient), patch.object(server, "verify_google_identity", mismatched):
            response = self.client.get(f"/api/auth/google/callback?state={state}&code=auth-code", follow_redirects=False)
        self.assertEqual(response.status_code, 303)
        self.assertIn("auth_error=google_failed", response.headers["location"])
        self.assertEqual(self.client.get("/api/auth/me").status_code, 401)

    def test_link_mode_with_different_email_rejected(self):
        email = f"owner-{secrets.token_hex(6)}@gmail.com"
        other = f"other-{secrets.token_hex(6)}@gmail.com"
        self.client.post("/api/auth/register", json={"name": "Owner", "email": email, "password": "long-password-1"}).raise_for_status()
        response = self.finish(self.begin("link"), other, "sub-other")
        self.assertEqual(response.status_code, 403)
        self.assertIn("matching Threadline account", response.json()["detail"])
        self.assertFalse(self.client.get("/api/auth/me").json()["google_connected"])

    def test_invite_survives_google_sign_in_and_failure(self):
        owner = TestClient(server.app)
        owner.post("/api/auth/register", json={"name": "Inviter", "email": f"inviter-{secrets.token_hex(5)}@example.com", "password": "long-password-1"}).raise_for_status()
        project_id = owner.post("/api/projects", json={"name": "Invite project"}).json()["id"]
        invite_code = owner.get(f"/api/projects/{project_id}").json()["invite_code"]
        email = f"invited-{secrets.token_hex(6)}@gmail.com"
        # success path: invite param rides along and lands in the redirect
        state = self.begin(invite=invite_code)
        response = self.finish(state, email, "sub-invited")
        self.assertEqual(response.status_code, 303)
        self.assertIn(f"invite={invite_code}", response.headers["location"])
        self.assertEqual(self.client.get("/api/auth/me").status_code, 200)
        # not yet a member: joining happens client-side from the ?invite= URL
        self.assertEqual(self.client.get(f"/api/projects/{project_id}").status_code, 403)
        self.client.post("/api/auth/logout").raise_for_status()
        # failed sign-in path: invite param is preserved in the error redirect
        state2 = self.begin(invite=invite_code)
        with patch.object(server.httpx, "AsyncClient", self.TokenClient), patch.object(server, "verify_google_identity", side_effect=ValueError("bad token")):
            failed = self.client.get(f"/api/auth/google/callback?state={state2}&code=auth-code", follow_redirects=False)
        self.assertEqual(failed.status_code, 303)
        self.assertIn("google_failed", failed.headers["location"])
        self.assertIn(f"invite={invite_code}", failed.headers["location"])


if __name__ == "__main__":
    unittest.main()
