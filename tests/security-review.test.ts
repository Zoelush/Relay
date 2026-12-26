import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { memoryRateLimiter, sharedRateLimiter, SHARED_PREFIXES, type RateLimitBinding } from "../server/rate-limit";

/**
 * Phase 17 L4b (docs/LAUNCH_STEP9.md, docs/SECURITY_REVIEW.md; decision 43): rate limits every
 * isolate shares. The in-memory buckets stay, and Cloudflare's binding for the key's prefix is asked
 * too: either refusing refuses. The reset link (decision 41) and SSO owners (decision 42) are tested
 * where they live, in tests/accounts.test.ts and tests/sso.test.ts.
 */

/** A stand-in for Cloudflare's binding: a fixed number of calls per key, then refused. */
function binding(limit: number) {
  const seen = new Map<string, number>();
  const calls: string[] = [];
  const b: RateLimitBinding = {
    async limit({ key }) {
      calls.push(key);
      seen.set(key, (seen.get(key) ?? 0) + 1);
      return { success: seen.get(key)! <= limit };
    },
  };
  return { b, calls };
}
const bucket = { capacity: 20, perSecond: 1 / 3 };

test("a shared limit refuses what one isolate's buckets would let through", async () => {
  const shared = binding(3);
  // Two isolates, each with its own memory: alone, each would allow 20.
  const one = sharedRateLimiter({ auth: shared.b }, memoryRateLimiter());
  const two = sharedRateLimiter({ auth: shared.b }, memoryRateLimiter());
  const results = [];
  for (const limiter of [one, two, one, two]) results.push((await limiter.take("auth:203.0.113.7", bucket, 1_000)).ok);
  assert.deepEqual(results, [true, true, true, false], "the fourth attempt, across isolates, is refused");
  const refused = await one.take("auth:203.0.113.7", bucket, 1_000);
  assert.equal(refused.ok, false);
  assert.ok(refused.retryAfterSeconds >= 10 && refused.resetSeconds >= 60, "a shared refusal says to wait");
  // Another address has its own count.
  assert.equal((await one.take("auth:198.51.100.1", bucket, 1_000)).ok, true);
});

test("each prefix has its own binding; without one, or when it fails, the memory bucket decides", async () => {
  const auth = binding(100);
  const token = binding(100);
  const limiter = sharedRateLimiter({ auth: auth.b, token: token.b }, memoryRateLimiter());
  await limiter.take("auth:203.0.113.7", bucket);
  await limiter.take("token:tok_1", bucket);
  await limiter.take("signup:203.0.113.7", bucket);
  assert.deepEqual(auth.calls, ["auth:203.0.113.7"]);
  assert.deepEqual(token.calls, ["token:tok_1"]);
  // A binding that throws leaves the memory answer: Cloudflare's fault neither locks everyone out
  // nor lets more through than one isolate would.
  const broken: RateLimitBinding = { limit: async () => Promise.reject(new Error("unavailable")) };
  const fallback = sharedRateLimiter({ auth: broken }, memoryRateLimiter());
  const tight = { capacity: 2, perSecond: 0.001 };
  const seen = [];
  for (let i = 0; i < 3; i++) seen.push((await fallback.take("auth:203.0.113.7", tight, 1_000)).ok);
  assert.deepEqual(seen, [true, true, false]);
  // Once memory refuses, the binding isn't asked (nothing is counted twice).
  const counted = binding(100);
  const both = sharedRateLimiter({ auth: counted.b }, memoryRateLimiter());
  for (let i = 0; i < 3; i++) await both.take("auth:203.0.113.7", tight, 1_000);
  assert.equal(counted.calls.length, 2);
});

test("the Worker binds a shared limit for every prefix, and the generated config declares each", async () => {
  const worker = await readFile("workers/relay.ts", "utf8");
  const config = await readFile("scripts/worker-config.mjs", "utf8");
  for (const prefix of SHARED_PREFIXES) {
    const name = `RELAY_${prefix.toUpperCase()}_LIMIT`;
    assert.match(worker, new RegExp(`${name}\\?: RateLimitBinding`), name + " is in the Worker's Env");
    assert.match(worker, new RegExp(`${prefix}: env\\.${name}`), name + " is passed to sharedRateLimiter");
    assert.match(config, new RegExp(`name: "${name}", namespace_id: String\\(limits \\+ \\d\\), simple: \\{ limit: \\d+, period: (10|60) \\}`), name + " is in the config");
  }
  // The isolate's memory lives across requests: made once, outside environment().
  assert.match(worker, /^const memoryLimits = memoryRateLimiter\(\);$/m);
  // Every caller awaits the limiter, so a shared refusal is never a promise mistaken for an answer.
  for (const file of ["server/api.ts", "server/rest.ts"]) {
    const source = await readFile(file, "utf8");
    const takes = source.match(/\.take\(/g)?.length ?? 0;
    const awaited = source.match(/await (\(env\.rateLimiter \?\? authLimiter\)|limiter)\.take\(/g)?.length ?? 0;
    assert.ok(takes > 0 && takes === awaited, `${file}: every take is awaited`);
  }
});
