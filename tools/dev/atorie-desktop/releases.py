"""The releases Atorie's front page lists (packages/cloud/deploy/atorie/landing.ts).

    releases.py check <version>                         the notes for a version are written
    releases.py text <version>                          the notes as the updater shows them
    releases.py add <version> <date> <setup.exe> <published.json> [Mac app.tar.gz]
                                                        the new list, newest first

Notes are in notes.json beside this file. The list keeps as many versions as prune.sh keeps builds.
"""

import hashlib
import json
import pathlib
import sys

KEEP = 3
notes = json.loads((pathlib.Path(__file__).parent / "notes.json").read_text())
command, version = sys.argv[1:3]
if not notes.get(version):
    sys.exit(f"write the notes for {version} in tools/dev/atorie-desktop/notes.json first")
if command == "text":
    print("、".join(item for _, items in notes[version] for item in items))
elif command == "add":
    date, setup, published = sys.argv[3], pathlib.Path(sys.argv[4]), pathlib.Path(sys.argv[5])
    entry = {
        "version": version,
        "date": date,
        "size": setup.stat().st_size,
        "sha256": hashlib.sha256(setup.read_bytes()).hexdigest(),
        "file": setup.name,
        "notes": notes[version],
    }
    if len(sys.argv) > 6:
        mac = pathlib.Path(sys.argv[6])
        entry["mac"] = {"file": mac.name, "size": mac.stat().st_size}
    others = [release for release in json.loads(published.read_text()) if release["version"] != version]
    print(json.dumps([entry, *others][:KEEP], ensure_ascii=False))
