"""Small wrapper around the authorized Cloudflare CLI."""
import json
import random
import re
import subprocess
import time

BUCKET = "vicefm-media"
PUBLIC_BUCKET = "vicefm-media-public"


class CloudflareError(RuntimeError):
    @property
    def transient(self):
        return bool(re.search(r"fetch failed|ECONNRESET|ETIMEDOUT|timed out|temporarily unavailable|"
                              r"too many requests|(?:HTTP|status[=:]?)\s*(429|50[0234])\b",
                              str(self), re.IGNORECASE))


def cf(*arguments, body=None, profile=None, timeout=45):
    command = ["cf", *arguments]
    if profile:
        command.extend(("--profile", profile))
    if body is not None:
        command += ["--body", json.dumps(body, separators=(",", ":"))]
    try:
        process = subprocess.run(command, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired as error:
        raise CloudflareError(f"{' '.join(arguments[:3])} timed out") from error
    if process.returncode:
        raise CloudflareError(process.stderr.strip() or process.stdout.strip() or "cf command failed")
    try:
        response = json.loads(process.stdout)
    except ValueError as error:
        raise CloudflareError("cf did not return JSON") from error
    if isinstance(response, dict) and "success" in response:
        if not response["success"]:
            raise CloudflareError(str(response.get("errors", "cf returned an error")))
        return response.get("result")
    return response


def cf_read(*arguments, profile=None):
    for attempt in range(3):
        try:
            return cf(*arguments, profile=profile, timeout=25)
        except CloudflareError as error:
            if not error.transient or attempt == 2:
                raise
            time.sleep(2**attempt + random.uniform(0, .4))


def account(profile=None):
    for attempt in range(3):
        current = cf_read("auth", "whoami", profile=profile)
        accounts = current.get("accounts", [])
        if current.get("authenticated") and current.get("tokenValid") and len(accounts) == 1:
            return accounts[0]["id"]
        if not current.get("authenticated") or len(accounts) > 1:
            break
        if attempt < 2:
            time.sleep(2**attempt)
    raise CloudflareError("Use a cf profile with one authenticated Cloudflare account")


def public_domains(profile=None, bucket=BUCKET):
    managed = cf_read("r2", "buckets", "domains", "managed", "get", bucket, profile=profile)
    custom = cf_read("r2", "buckets", "domains", "custom", "list", "--bucket-name", bucket, profile=profile)
    if isinstance(custom, dict):
        custom = custom.get("domains")
    if type(managed.get("enabled")) is not bool or not isinstance(custom, list):
        raise CloudflareError("Unexpected cf response for bucket public access")
    if any(type(domain.get("enabled")) is not bool for domain in custom):
        raise CloudflareError("Unexpected cf response for custom domain access")
    return managed, custom


def require_private(profile=None):
    managed, custom = public_domains(profile)
    if managed["enabled"] or any(domain["enabled"] for domain in custom):
        raise CloudflareError("The upload plan requires vicefm-media to be private")
