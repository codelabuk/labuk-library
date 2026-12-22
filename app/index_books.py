#!/usr/bin/env python3
"""Read new or changed PDFs in resources/. The app's Books page does the same. Works on Windows, macOS and Linux: run `python index_books.py`."""
import os
import subprocess
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parent / "backend"


def venv_python():
    for p in (BACKEND / ".venv" / "Scripts" / "python.exe", BACKEND / ".venv" / "bin" / "python"):
        if p.exists():
            return str(p)
    sys.exit("The Python environment is not set up yet. See the setup steps in README.md.")


def run(args):
    """Run the backend's Python, and wait for it to finish even after Ctrl+C, so it can stop labukDB cleanly."""
    child = subprocess.Popen([venv_python(), *args], cwd=BACKEND, env=os.environ | {"PYTHONIOENCODING": "utf8"})
    while True:
        try:
            return child.wait()
        except KeyboardInterrupt:
            pass  # the child got Ctrl+C too and is shutting down



if __name__ == "__main__":
    sys.exit(run(["-m", "library.indexer"]))
