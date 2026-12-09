import assert from "node:assert/strict";
import { verifyRange } from "../src/library-pack.mjs";

const url = "https://media.example.com/test.ogg";
let requests = 0;
globalThis.fetch = (_, { headers }) => {
  assert.equal(headers.Range, "bytes=0-1");
  requests += 1;
  if (requests === 1) return Promise.resolve(new Response("", { status: 429 }));
  if (requests === 2) return Promise.resolve(new Response("", { status: 503 }));
  return Promise.resolve(new Response("ab", { status: 206, headers: { "Content-Range": "bytes 0-1/256" } }));
};
assert.equal(await verifyRange(url, 256), 256);
assert.equal(requests, 3);

for (const [status, retryAfter, expected] of [[404, "0", 1], [503, "60", 1], [503, "0", 3]]) {
  requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    return new Response("", { status, headers: { "Retry-After": retryAfter } });
  };
  await assert.rejects(verifyRange(url, 256), new RegExp("HTTP " + status));
  assert.equal(requests, expected);
}

requests = 0;
const controller = new AbortController();
globalThis.fetch = async () => {
  requests += 1;
  setTimeout(() => controller.abort(), 20);
  return new Response("", { status: 429, headers: { "Retry-After": "1" } });
};
await assert.rejects(verifyRange(url, 256, controller.signal), { name: "AbortError" });
assert.equal(requests, 1);
console.log("Range fetch retries transient failures at most twice and cancels pending backoff.");
