"""One question to Claude through the Claude Code command line, on the user's own plan. Claude gets no tools."""
import json
import shutil
import subprocess

from .config import DATA


def ask(rules, prompt, timeout=600):
    exe = shutil.which("claude")
    if not exe:
        raise RuntimeError("Claude Code was not found on this computer.")
    try:
        run = subprocess.run(
            [exe, "-p", "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands",
             "--no-session-persistence", "--output-format", "text", "--system-prompt", " ".join(rules.split("\r"))],
            input=prompt, capture_output=True, text=True, encoding="utf8", timeout=timeout, cwd=DATA)
    except subprocess.TimeoutExpired as e:
        raise RuntimeError("Claude took too long to answer. Try again.") from e
    if run.returncode:
        raise RuntimeError("Claude could not answer: " + (run.stderr or run.stdout or "no output").strip()[-300:])
    return run.stdout.strip()


def ask_json(rules, prompt, needs):
    """The answer as an object holding a list called `needs`. One more try if it is not readable."""
    for last in (False, True):
        text = ask(rules, prompt)
        try:
            d = json.loads(text[text.index("{"):text.rindex("}") + 1])
            if isinstance(d, dict) and isinstance(d.get(needs), list):
                return d
        except ValueError:
            pass
        if last:
            raise RuntimeError("Claude's answer could not be read. Try again.")
