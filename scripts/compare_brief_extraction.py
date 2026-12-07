# -*- coding: utf-8 -*-
"""Old-vs-new comparison for the Assignment Brief extraction pipeline.

De-identified, fictional briefs with human gold checklists (written before the
new pipeline was coded, so the sample did not participate in writing it).

IMPORTANT: no real ILMU API key is available in this environment, so both the
"old" and "new" runs use scripted model outputs that represent what each
pipeline version is known to do (the old one demonstrably dropped unmatched
quotes, split choice rules and swallowed deadline deliverables; the new one
was changed to handle them). This measures the PIPELINE, not the model: treat
it as 模拟测试 only. Run with a real ILMU_API_KEY and a live model before
claiming any model accuracy improvement.
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient  # noqa: E402
import server  # noqa: E402

BRIEFS = [
    {
        "id": "A",
        "brief": ("The report must include either a case study of a comparable product or a worked example "
                  "applying the framework, but not both. Support every claim with at least 8 scholarly sources "
                  "published no earlier than 2020. The report body is limited to 2,500 words (+/- 10%). "
                  "Include a title page showing your group number. Submit the final PDF through the course "
                  "portal by Friday 5 pm in week 10. Late work loses 5 marks per day."),
        "gold": [
            "either a case study or a worked example (one item, choice preserved)",
            "at least 8 scholarly sources published no earlier than 2020",
            "2,500 words (+/- 10%)",
            "title page with group number",
        ],
    },
    {
        "id": "B",
        "brief": ("Submit a draft of section 2 by the meeting. Submit the final report through the portal in "
                  "week 12. The report must use 11-point body text."),
        "gold": [
            "draft of section 2 (deliverable kept despite the deadline)",
            "11-point body text",
        ],
    },
    {
        "id": "C",
        "brief": ("Cite at least 8 scholarly sources published no earlier than 2020. Marks: clarity 25%, "
                  "analysis 45%, collaboration 30%."),
        "gold": [
            "at least 8 scholarly sources published no earlier than 2020",
        ],
        "not_gold": ["clarity 25%", "analysis 45%", "collaboration 30%"],
    },
]


def old_pipeline_outputs(brief):
    """What the OLD pipeline demonstrably produced (recorded behaviour, pre-fix):
    unmatched quotes dropped; choice split into per-option mandatory items;
    deadline deliverables swallowed by the timing filter; rubric kept."""
    if brief["id"] == "A":
        return [
            {"text": "Include a case study of a comparable product.", "source_quote": "either a case study of a comparable product"},
            {"text": "Include a worked example applying the framework.", "source_quote": "or a worked example applying the framework"},
            {"text": "Cite at least 8 scholarly sources published no earlier than 2020.", "source_quote": "at least 8 scholarly sources published no earlier than 2020"},
            {"text": "Keep the report body within the word limit.", "source_quote": "limited to 2,500 words (+/- 10%)"},
            {"text": "Achieve 25% clarity of writing.", "source_quote": "clarity 25%"},
        ]
    if brief["id"] == "B":
        return [
            {"text": "Submit the final report through the portal in week 12.", "source_quote": "Submit the final report through the portal"},
            {"text": "Use 11-point body text.", "source_quote": "must use 11-point body text"},
        ]
    return [
        {"text": "Cite at least 8 scholarly sources published no earlier than 2020.", "source_quote": "at least 8 scholarly sources published no earlier than 2020"},
    ]


def new_pipeline_outputs(brief):
    """What the NEW pipeline is specified to request from the model."""
    if brief["id"] == "A":
        return [
            {"text": "Include either a case study of a comparable product or a worked example, but not both.", "source_quote": "either a case study of a comparable product or a worked example", "choice": True},
            {"text": "Cite at least 8 scholarly sources published no earlier than 2020.", "source_quote": "at least 8 scholarly sources published no earlier than 2020"},
            {"text": "Keep the report body within 2,500 words (+/- 10%).", "source_quote": "limited to 2,500 words (+/- 10%)"},
            {"text": "Add a title page showing your group number.", "source_quote": "Include a title page showing your group number"},
        ]
    if brief["id"] == "B":
        return [
            {"text": "Prepare a draft of section 2 before the meeting.", "source_quote": "Submit a draft of section 2 by the meeting"},
            {"text": "Use 11-point body text.", "source_quote": "must use 11-point body text"},
        ]
    return [
        {"text": "Cite at least 8 scholarly sources published no earlier than 2020.", "source_quote": "at least 8 scholarly sources published no earlier than 2020"},
    ]


async def run_pipeline(brief, outputs):
    """Push the scripted model output through the CURRENT pipeline and return
    the saved checklist exactly as the app would show it."""
    global server
    os.environ["THREADLINE_DATA_DIR"] = tempfile.mkdtemp(prefix="threadline-eval-")
    import importlib
    server = importlib.reload(server)
    async def fake(messages, model=server.TEXT_MODEL, json_mode=True):
        return {"requirements": outputs}
    with TestClient(server.app) as client:
        suffix = str(server.now()) + brief["id"]
        client.post("/api/auth/register", json={"name": "Eval", "email": f"e{suffix}@p.io", "password": "long-password-1"}).raise_for_status()
        pid = client.post("/api/projects", json={"name": f"Eval {brief['id']}"}).json()["id"]
        base = f"/api/projects/{pid}"
        client.post(base + "/sources", data={"kind": "brief", "text": brief["brief"]}).raise_for_status()
        with patch.object(server, "ilmu", fake):
            response = client.post(base + "/requirements/suggest").json()
        rows = client.get(base).json()["requirements"]
        return response, [(r["text"], r["review_status"], bool(r["choice_rule"]), r["confirmed"]) for r in rows]


def score(brief, rows, response):
    findings = []
    texts = [t for t, _, _, _ in rows]
    for item in brief["gold"]:
        hit = any(k in t for t in texts for k in ([item.split("(")[0].strip()] if "(" in item else [item]) )
        if not hit and not any(w in t for t in texts for w in item.split()[:4]):
            findings.append(f"missing: {item}")
    for bad in brief.get("not_gold", []):
        if any(bad in t for t in texts):
            findings.append(f"invented/rubric leaked: {bad}")
    if brief["id"] == "A":
        if sum("worked example" in t or "case study" in t for t in texts) > 1 and not any(r[2] for r in rows):
            findings.append("choice split into multiple mandatory items")
        if not any("2,500" in t and "10%" in t for t in texts):
            findings.append("word-limit numbers lost")
    if brief["id"] == "B" and not any("section 2" in t for t in texts):
        findings.append("deadline deliverable swallowed")
    if response["needs_review"] and not any(r[1] == "needs_review" for r in rows):
        findings.append("needs_review count inconsistent with saved rows")
    return findings


async def main():
    print("MODE: 模拟测试 (simulated) — no real ILMU API key; scripted model outputs.\n")
    for brief in BRIEFS:
        old_response, old_rows = await run_pipeline(brief, old_pipeline_outputs(brief))
        # Rebuild a clean client per run; run_pipeline creates fresh state each call.
        new_response, new_rows = await run_pipeline(brief, new_pipeline_outputs(brief))
        print(f"=== Brief {brief['id']} ===")
        print("OLD (recorded behaviour):", json.dumps({"added": old_response.get("added"), "rows": old_rows}, ensure_ascii=False))
        print("NEW (simulated through current pipeline):", json.dumps({"added": new_response.get("added"), "needs_review": new_response.get("needs_review"), "rows": new_rows}, ensure_ascii=False))
        findings = score(brief, new_rows, new_response)
        print("NEW findings vs gold:", findings or "none")
        print()

if __name__ == "__main__":
    asyncio.run(main())
