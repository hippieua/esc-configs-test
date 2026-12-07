#!/usr/bin/env python3
"""Checks every configuration file in configs/ against its model description. Standard library only.

Rules (the programmer's firmware applies the same ones to what it receives):
  - the file is a JSON object with exactly the keys format, model, name, values;
  - format is 1; model names a file in models/;
  - values holds `slots` integers, each from 0 to the highest option of its item; slots without an item must be 0;
  - name: 1 to 24 characters from the device fonts (U+0020-U+007E, U+0400-U+045F, U+0490, U+0491),
    not starting or ending with a space;
  - the file name is lower-case Latin letters, digits and hyphens, ending in .json.

Exit code 0 only when every file passes.
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FILE_NAME = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}\.json$")
NAME_MAX_CHARS = 24


def name_ok(name):
    if not isinstance(name, str) or not 1 <= len(name) <= NAME_MAX_CHARS:
        return False
    if name[0] == " " or name[-1] == " ":
        return False
    return all(0x20 <= ord(c) <= 0x7E or 0x400 <= ord(c) <= 0x45F or ord(c) in (0x490, 0x491) for c in name)


def load_model(model_id):
    if not isinstance(model_id, str) or not re.fullmatch(r"[a-z0-9-]+", model_id):
        return None
    path = ROOT / "models" / f"{model_id}.json"
    if not path.is_file():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def maxima(model):
    out = [len(item["options"]) - 1 for item in model["items"]]
    return out + [0] * (model["slots"] - len(out))


def check_config(data):
    """Returns a list of problems; empty when the configuration is valid."""
    if not isinstance(data, dict):
        return ["not a JSON object"]
    if set(data) != {"format", "model", "name", "values"}:
        return ["keys must be exactly: format, model, name, values"]
    problems = []
    if data["format"] != 1 or isinstance(data["format"], bool):
        problems.append("format must be 1")
    model = load_model(data["model"])
    if model is None:
        return problems + ["unknown model"]
    if not name_ok(data["name"]):
        problems.append("name: 1-24 characters, Latin or Cyrillic, no space at either end")
    values = data["values"]
    limits = maxima(model)
    if not isinstance(values, list) or len(values) != len(limits):
        return problems + [f"values must hold {len(limits)} numbers"]
    for i, (value, limit) in enumerate(zip(values, limits)):
        if not isinstance(value, int) or isinstance(value, bool) or not 0 <= value <= limit:
            problems.append(f"item {i + 1}: {value!r} is outside 0..{limit}")
    return problems


def check_file(path):
    problems = []
    if not FILE_NAME.fullmatch(path.name):
        problems.append("file name: lower-case Latin letters, digits and hyphens, .json")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, UnicodeDecodeError) as err:
        return problems + [f"not valid JSON: {err}"]
    return problems + check_config(data)


def main():
    files = sorted((ROOT / "configs").iterdir())
    failed = 0
    for path in files:
        problems = check_file(path)
        if problems:
            failed += 1
            for problem in problems:
                print(f"{path.name}: {problem}")
    names = {}
    for path in files:
        try:
            name = json.loads(path.read_text(encoding="utf-8")).get("name")
        except Exception:
            continue
        if name in names:
            failed += 1
            print(f"{path.name}: the name {name!r} is already used by {names[name]}")
        names.setdefault(name, path.name)
    print(f"{len(files)} files, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
