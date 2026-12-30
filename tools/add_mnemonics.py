#!/usr/bin/env python3
"""Merge new mnemonic candidates into tools/mnemonics.json.

Mnemonics cannot be produced inside the app: it is a static PWA with no server,
and the repo is public, so an API key in the client would be published. They are
therefore written ahead of time, against the deterministic recall rotation order
(tools/rotation_order.py), and shipped in the data.

    python3 tools/rotation_order.py --missing-mnemonics --limit 40   # what to write
    python3 tools/add_mnemonics.py --input new.json                  # merge them in
    python3 tools/add_mnemonics.py --input picks.json --picks        # fold in chosen ones

--input is {entry_id: [four strings]}. Existing ids are left alone unless
--replace is given, so a top-up can never quietly overwrite a word the learner
has already chosen a mnemonic for.

--picks takes the export from the app's Settings panel, {entry_id: "chosen text"},
and promotes each chosen string to the front of that word's list so it is the one
shown. That is how a pick made on the phone becomes durable and reaches the other
students.
"""

import argparse
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
STORE = ROOT / "tools" / "mnemonics.json"
PER_WORD = 4


def load_store():
    with STORE.open(encoding="utf-8") as fh:
        return json.load(fh)


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--input", required=True)
    ap.add_argument("--picks", action="store_true",
                    help="input is {id: chosen text} from the app's export")
    ap.add_argument("--replace", action="store_true",
                    help="overwrite ids that already have mnemonics")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    store = load_store()
    with open(args.input, encoding="utf-8") as fh:
        incoming = json.load(fh)
    incoming = {k: v for k, v in incoming.items() if not k.startswith("_")}

    with (ROOT / "tibetan_trainer_data.json").open(encoding="utf-8") as fh:
        known = {e["id"] for e in json.load(fh)["entries"]}

    unknown = sorted(k for k in incoming if k not in known)
    if unknown:
        sys.exit(f"unknown entry id(s): {unknown}")

    added, skipped, promoted = [], [], []

    for entry_id, value in incoming.items():
        if args.picks:
            chosen = value.strip() if isinstance(value, str) else ""
            if not chosen:
                continue
            existing = [m for m in store.get(entry_id, []) if m != chosen]
            # The learner's pick goes first: that is the one the card will show.
            store[entry_id] = [chosen] + existing
            promoted.append((entry_id, chosen))
            continue

        if not isinstance(value, list) or len(value) != PER_WORD:
            sys.exit(f"{entry_id}: expected exactly {PER_WORD} mnemonics, got "
                     f"{len(value) if isinstance(value, list) else type(value).__name__}")
        if any(not isinstance(m, str) or not m.strip() for m in value):
            sys.exit(f"{entry_id}: every mnemonic must be a non-empty string")
        if entry_id in store and not args.replace:
            skipped.append(entry_id)
            continue
        store[entry_id] = [m.strip() for m in value]
        added.append(entry_id)

    print(f"store: {STORE.name}")
    if added:
        print(f"added     : {len(added)}  {', '.join(added[:10])}"
              f"{' …' if len(added) > 10 else ''}")
    if promoted:
        print(f"picks set : {len(promoted)}")
        for entry_id, chosen in promoted:
            print(f"    {entry_id}: {chosen[:60]}")
    if skipped:
        print(f"left alone: {len(skipped)} (already present; pass --replace to overwrite)")
        print(f"    {', '.join(skipped[:10])}{' …' if len(skipped) > 10 else ''}")

    words = [k for k in store if not k.startswith("_")]
    print(f"total words with mnemonics: {len(words)}")

    if args.dry_run:
        print("\ndry run — nothing written")
        return
    STORE.write_text(json.dumps(store, ensure_ascii=False, indent=1) + "\n",
                     encoding="utf-8")
    print("\nnext: python3 tools/import_dictionary.py")


if __name__ == "__main__":
    main()
