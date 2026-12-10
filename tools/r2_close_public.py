#!/usr/bin/env python3
"""Disable public routes to a ViceFM bucket while preserving its objects."""
import argparse
import re

from r2_client import BUCKET, PUBLIC_BUCKET, CloudflareError, account, cf, public_domains


def close(profile, apply, bucket):
    managed, domains = public_domains(profile, bucket)
    if not managed["enabled"] and not any(item["enabled"] for item in domains):
        print(f"{bucket} currently has no enabled public domain.")
    misses = []
    if managed["enabled"]:
        print("Disable the managed r2.dev endpoint.")
        if apply:
            try:
                cf("r2", "buckets", "domains", "managed", "replace", bucket, "--enabled=false",
                   "--force", profile=profile)
            except CloudflareError as error:
                misses.append(f"Managed route: {error}")
    for item in domains:
        host = item["domain"]
        if item["enabled"]:
            print(f"Disable bucket access through {host}")
            if apply:
                try:
                    cf("r2", "buckets", "domains", "custom", "edit", host, "--bucket-name",
                       bucket, "--enabled=false", profile=profile)
                except CloudflareError as error:
                    misses.append(f"{host}: {error}")
                    continue
        if apply:
            zone = item.get("zoneId") or item.get("zone_id")
            if not isinstance(zone, str) or not re.fullmatch(r"[a-f0-9]{32}", zone):
                misses.append(f"Purge the dedicated CDN hostname {host} from its zone to clear cached media.")
                continue
            try:
                cf("cache", "purge", "--zone", zone, "--force",
                   body={"hosts": [host]}, profile=profile)
            except CloudflareError as error:
                misses.append(f"CDN purge for {host}: {error}")

    if apply:
        managed, domains = public_domains(profile, bucket)
        if managed["enabled"] or any(item["enabled"] for item in domains):
            misses.append("A public bucket route is still enabled.")
    if misses:
        raise CloudflareError("\n".join(misses))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bucket", choices=(BUCKET, PUBLIC_BUCKET), default=BUCKET,
                        help="Use vicefm-media-public to close the live media endpoint")
    parser.add_argument("--profile", help="Optional authorized cf profile")
    parser.add_argument("--account-id", help="Required for changes. Find it with cf auth whoami.")
    parser.add_argument("--apply", action="store_true", help="Disable public routes and purge dedicated CDN hosts")
    args = parser.parse_args()
    try:
        if args.apply and (not args.account_id or account(args.profile) != args.account_id):
            raise CloudflareError("Specify the verified account ID before applying changes")
        close(args.profile, args.apply, args.bucket)
    except CloudflareError as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
