#!/usr/bin/env python3
"""Print the recall rotation order — the words the sliding window will reach next.

The app walks its vocabulary in a fixed order given by hashing each permanent
entry.id (js/session.js `hashId`). That order never changes, so this script can
say exactly which words the learner will meet 50 or 100 cards from now, which is
what makes it possible to write mnemonics ahead of them instead of for all 558.

    python3 tools/rotation_order.py --limit 50          # next 50 in order
    python3 tools/rotation_order.py --missing-mnemonics # ...that have none yet

MUST stay identical to hashId() in js/session.js. If that function ever changes,
this one changes with it or the two walk different orders.
"""

import argparse
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
MASK = 0xFFFFFFFF


def hash_id(entry_id):
    """FNV-1a over the id, then MurmurHash3's fmix32 avalanche.

    The avalanche is not decorative: ids sharing a long prefix ("NEC-020" …
    "NEC-025") come out of plain FNV correlated and clump together.
    """
    h = 2166136261
    for ch in entry_id:
        h ^= ord(ch)
        h = (h * 16777619) & MASK
    h ^= h >> 16
    h = (h * 2246822507) & MASK
    h ^= h >> 13
    h = (h * 3266489909) & MASK
    h ^= h >> 16
    return h & MASK


def rotation_order(entries):
    return sorted(entries, key=lambda e: (hash_id(e["id"]), e["id"]))


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--limit", type=int, default=50)
    ap.add_argument("--offset", type=int, default=0)
    ap.add_argument("--missing-mnemonics", action="store_true",
                    help="only words with no mnemonics yet")
    ap.add_argument("--json", action="store_true", help="machine-readable output")
    args = ap.parse_args()

    with (ROOT / "tibetan_trainer_data.json").open(encoding="utf-8") as fh:
        data = json.load(fh)

    have = {}
    mn_path = ROOT / "tools" / "mnemonics.json"
    if mn_path.exists():
        with mn_path.open(encoding="utf-8") as fh:
            have = {k: v for k, v in json.load(fh).items() if not k.startswith("_")}

    ordered = rotation_order(data["entries"])
    if args.missing_mnemonics:
        ordered = [e for e in ordered if not have.get(e["id"])]
    window = ordered[args.offset:args.offset + args.limit]

    if args.json:
        print(json.dumps([{"id": e["id"], "tibetan": e["tibetan"],
                           "romanization": e["romanization"], "english": e["english"]}
                          for e in window], ensure_ascii=False, indent=1))
        return

    for i, e in enumerate(window, start=args.offset + 1):
        mark = "" if have.get(e["id"]) else "  (no mnemonics)"
        print(f"{i:4d}. {e['id']:10} {e['tibetan']:18} {e['romanization']:16} "
              f"{e['english'][:44]}{mark}")
    print(f"\n{len(ordered)} word(s) in scope; showing {len(window)}.")


if __name__ == "__main__":
    main()
