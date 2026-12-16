/**
 * Rate limits (phase 15 D1; phase 17 L4b, decision 43): token buckets for the public API (per token
 * and per workspace), and for sign-in and sign-up (per address). The buckets are in memory, which
 * one Worker isolate sees; hosted, `sharedRateLimiter` also asks Cloudflare's rate limiting binding
 * for the same key, which every isolate in a location shares. Either refusing refuses. Locally and
 * in tests only the memory buckets run.
 */
export type Bucket = { capacity: number; perSecond: number };
export type Taken = { ok: boolean; remaining: number; resetSeconds: number; retryAfterSeconds: number };
export interface RateLimiter {
  take(key: string, bucket: Bucket, now?: number): Taken | Promise<Taken>;
}
export type MemoryRateLimiter = { take(key: string, bucket: Bucket, now?: number): Taken };

/** The documented limits: a burst of 100 per token refilling at 10 a second (600 a minute), and 1,500 a minute per workspace. */
export const LIMITS = {
  token: { capacity: 100, perSecond: 10 } satisfies Bucket,
  workspace: { capacity: 300, perSecond: 25 } satisfies Bucket,
};

export function memoryRateLimiter(): MemoryRateLimiter {
  const buckets = new Map<string, { tokens: number; at: number }>();
  return {
    take(key, bucket, now = Date.now()) {
      const b = buckets.get(key) ?? { tokens: bucket.capacity, at: now };
      b.tokens = Math.min(bucket.capacity, b.tokens + ((now - b.at) / 1000) * bucket.perSecond);
      b.at = now;
      const ok = b.tokens >= 1;
      if (ok) b.tokens -= 1;
      buckets.set(key, b);
      return {
        ok,
        remaining: Math.floor(b.tokens),
        resetSeconds: Math.ceil((bucket.capacity - b.tokens) / bucket.perSecond),
        retryAfterSeconds: ok ? 0 : Math.max(1, Math.ceil((1 - b.tokens) / bucket.perSecond)),
      };
    },
  };
}

/** Cloudflare's rate limiting binding (`ratelimits` in the Worker's config): one fixed limit per binding. */
export type RateLimitBinding = { limit(options: { key: string }): Promise<{ success: boolean }> };
/** Which binding counts a key, by the key's prefix (`auth:`, `signup:`, `token:`, `workspace:`). */
export type SharedLimits = Partial<Record<"auth" | "signup" | "token" | "workspace", RateLimitBinding>>;
export const SHARED_PREFIXES = ["auth", "signup", "token", "workspace"] as const;

/**
 * The memory buckets (which give the headers their figures), and the binding for the key's prefix
 * when one is bound. A binding that fails leaves the memory bucket's answer: a fault in Cloudflare's
 * counter never locks everyone out, and never lets more through than one isolate would.
 */
export function sharedRateLimiter(shared: SharedLimits, memory: MemoryRateLimiter = memoryRateLimiter()): RateLimiter {
  return {
    async take(key, bucket, now) {
      const local = memory.take(key, bucket, now);
      const binding = shared[key.slice(0, key.indexOf(":")) as keyof SharedLimits];
      if (!local.ok || !binding) return local;
      let success = true;
      try {
        success = (await binding.limit({ key })).success;
      } catch {
        return local;
      }
      if (success) return local;
      return { ok: false, remaining: 0, resetSeconds: Math.max(local.resetSeconds, 60), retryAfterSeconds: Math.max(local.retryAfterSeconds, 10) };
    },
  };
}
