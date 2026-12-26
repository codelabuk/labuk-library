"""Paths and settings. Everything stays on this machine."""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
RESOURCES = Path(os.environ.get("LABUK_RESOURCES", ROOT / "resources"))  # one folder per shelf, PDFs inside
DATA = Path(os.environ.get("LABUK_DATA", ROOT / "data"))
NOTES = Path(os.environ.get("LABUK_NOTES", ROOT / "notes"))
STUDIES = NOTES / "studies"
MY_NOTES = NOTES / "mine"
COVERS = DATA / "covers"
DB = DATA / "library.db"
UI = ROOT / "app" / "frontend" / "dist"
LAKE = DATA / "lake"  # one Delta table per folder
# labukDB's own Flight server, the jar labukDB ships: `mvn install -DskipTests` in your labukDB checkout makes it. Run as it is.
SERVER_JAR = Path(os.environ.get("LABUKDB_SERVER_JAR", ROOT.parent / "labukDB" / "labukdb-server-app" / "target" / "labukdb-server-app.jar"))

for folder in (RESOURCES, DATA, STUDIES, MY_NOTES, COVERS):
    folder.mkdir(parents=True, exist_ok=True)
