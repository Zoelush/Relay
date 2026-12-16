import { DurableObject } from "cloudflare:workers";
import { emptyState, handleStatus, type StatusState, type StatusStore } from "../server/status-site";
import { secured } from "../lib/security-headers";

/**
 * Phase 17 L3a (docs/LAUNCH_STEP6.md; decision 3): the public status page as a Worker of its own, on
 * its own host (`RELAY_STATUS_HOST`), with nothing of Relay's bound to it: no database, no queue, no
 * secret but the one it shares with Relay to check writes. It keeps its state in one Durable Object
 * (`StatusObject`), which also orders writes. Pages and the feed are cached at the edge for a few
 * seconds, so a rush of visitors during an incident reaches the object rarely.
 */
type StatusEnv = { STATUS: DurableObjectNamespace<StatusObject>; RELAY_STATUS_SECRET: string };

export class StatusObject extends DurableObject<StatusEnv> {
  private store: StatusStore = {
    read: async () => (await this.ctx.storage.get<StatusState>("state")) ?? emptyState(),
    write: async (state) => this.ctx.storage.put("state", state),
  };
  async fetch(request: Request) {
    return handleStatus(request, this.store, { secret: this.env.RELAY_STATUS_SECRET });
  }
}

const statusWorker = {
  // Phase 17 L4a: every response carries the security headers it lacks (`lib/security-headers.ts`).
  fetch: secured(async (request: Request, env: StatusEnv, ctx: ExecutionContext) => {
    const cacheable = request.method === "GET" && ["/", "/feed.atom"].includes(new URL(request.url).pathname);
    const cache = (caches as unknown as { default: Cache }).default;
    if (cacheable) {
      const hit = await cache.match(request);
      if (hit) return hit;
    }
    const response = await env.STATUS.get(env.STATUS.idFromName("status")).fetch(request);
    if (cacheable && response.ok) ctx.waitUntil(cache.put(request, response.clone()));
    return response;
  }),
};
export default statusWorker;
