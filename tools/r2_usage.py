#!/usr/bin/env python3
"""Check account-wide R2 operation estimates against early-warning levels."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path

from r2_client import CloudflareError, account, cf_read
from r2_media import write_atomic

WARNING_LEVELS = {50: 5_000_000, 80: 8_000_000, 95: 9_500_000}


def report(state_file):
    tag = account()
    now = datetime.now(timezone.utc)
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    period = start.strftime("%Y-%m")
    result = cf_read("sql", "query",
                     "SELECT COUNT(*) AS operations FROM events.r2CombinedOperations FORMAT JSON",
                     "--scope-account", tag, "--time-since", start.isoformat(), "--time-until", now.isoformat())
    estimate = int(result["data"][0]["operations"])
    if estimate < 0:
        raise ValueError("Invalid R2 aggregate operations count")

    previous = json.loads(state_file.read_text()) if state_file.exists() else {}
    if previous.get("account") not in {None, tag}:
        raise ValueError("The usage state belongs to a different Cloudflare account")
    notified = previous.get("reported", []) if previous.get("period") == period else []
    crossed = [level for level, count in WARNING_LEVELS.items() if estimate >= count and level not in notified]
    write_atomic(state_file, json.dumps({"account": tag, "period": period,
                                         "reported": sorted({*notified, *crossed})}) + "\n")
    return {"period_utc": period, "estimated_all_r2_operations": estimate, "new_threshold_pct": crossed}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state", type=Path, required=True, help="Local state file outside a release")
    args = parser.parse_args()
    try:
        print(json.dumps(report(args.state)))
    except (CloudflareError, OSError, ValueError, TypeError, KeyError, IndexError) as error:
        parser.exit(1, f"R2 usage could not be verified: {error}\n")


if __name__ == "__main__":
    main()
