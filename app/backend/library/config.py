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
VAULT = Path(os.environ.get("LABUK_VAULT", "D:/repo/engineering-vault/vault-data.js"))
LABUKDB = Path(os.environ.get("LABUK_DB", ROOT / "app" / "lake-server" / "target"))  # built by Maven from app/lake-server/pom.xml

for folder in (RESOURCES, DATA, STUDIES, MY_NOTES, COVERS):
    folder.mkdir(parents=True, exist_ok=True)
