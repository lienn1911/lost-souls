import os
import re
import sys
from pathlib import Path
import uvicorn

if os.environ.get("DATABASE_URL"):
    raise SystemExit("This synthetic pilot must never connect to an external database")
if not re.fullmatch(r"[a-f0-9]{64}", os.environ.get("THREADLINE_DOCS_PILOT_TOKEN", "")):
    raise SystemExit("Set a unique 64-character pilot token")
password = os.environ.pop("PILOT_LOGIN_PASSWORD", "")
if len(password) < 24:
    raise SystemExit("Set a unique pilot password of 24 characters or more")
if not re.fullmatch(r"[A-Za-z0-9_-]{15,160}", os.environ.get("THREADLINE_DOCS_PILOT_DOC_ID", "")):
    raise SystemExit("Set the synthetic Google document ID")

os.environ["THREADLINE_DATA_DIR"] = "/tmp/threadline-docs-pilot"
os.environ["THREADLINE_SECURE_COOKIE"] = "1"
import server
from fastapi.responses import JSONResponse

EMAIL = "owner@threadline-pilot.example"
BRIEF = "State a clear research question about reducing food waste on a university campus."
with server.database() as db:
    db.execute("BEGIN IMMEDIATE")
    u = db.execute("SELECT id FROM users WHERE email=?", (EMAIL,)).fetchone()
    if not u:
        owner_id = db.execute("INSERT INTO users(name,email,password_hash,created_at) VALUES(?,?,?,?)",
                              ("Pilot Owner", EMAIL, server.password_hash(password), server.now())).lastrowid
        project_id = db.execute("INSERT INTO projects(name,course,created_by,invite_code,created_at) VALUES(?,?,?,?,?)",
                                ("Google Docs synthetic pilot", "Sandbox", owner_id, server.secrets.token_urlsafe(24), server.now())).lastrowid
        db.execute("INSERT INTO members(project_id,user_id,role) VALUES(?,?,?)", (project_id, owner_id, "owner"))
        brief_id = db.execute("INSERT INTO sources(project_id,kind,filename,content,created_by,created_at) VALUES(?,?,?,?,?,?)",
                              (project_id, "brief", "Synthetic assignment brief", BRIEF, owner_id, server.now())).lastrowid
        db.execute("INSERT INTO requirements(project_id,text,source_id,source_quote,confirmed,created_at) VALUES(?,?,?,?,?,?)",
                   (project_id, BRIEF, brief_id, BRIEF, 1, server.now()))
    else:
        owner_id = u["id"]
        project_id = db.execute("SELECT id FROM projects WHERE created_by=? AND name=?",
                                (owner_id, "Google Docs synthetic pilot")).fetchone()["id"]
        db.execute("UPDATE users SET password_hash=? WHERE id=?", (server.password_hash(password), owner_id))
os.environ["THREADLINE_DOCS_PILOT_OWNER_ID"] = str(owner_id)
os.environ["THREADLINE_DOCS_PILOT_PROJECT_ID"] = str(project_id)

@server.app.middleware("http")
async def block_self_signup(request, call_next):
    if request.url.path == "/api/auth/register":
        return JSONResponse({"detail": "This is a closed synthetic pilot"}, status_code=403)
    return await call_next(request)

if __name__ == "__main__":
    uvicorn.run(server.app, host="0.0.0.0", port=int(os.environ.get("PORT", "8000")), workers=1)
