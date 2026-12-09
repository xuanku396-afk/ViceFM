import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createDigest } from "../src/digest.mjs";

for (const length of [0, 1, 55, 56, 63, 64, 65, 127, 128, 129, 10_000, 2_500_000]) {
  const bytes = randomBytes(length);
  const reference = createHash("sha256").update(bytes).digest("hex");
  for (const chunk of [17, 64, 65, 8891]) {
    const digest = createDigest();
    for (let offset = 0; offset < length; offset += chunk) digest.update(bytes.subarray(offset, offset + chunk));
    assert.equal(digest.hex(), reference);
  }
}
console.log("Incremental SHA-256 agrees with Node crypto at padding and chunk boundaries.");
