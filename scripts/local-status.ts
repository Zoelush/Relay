import { createServer } from "node:http";
import { handleStatus, memoryStore } from "../server/status-site";

/**
 * Phase 17 L3a (docs/LAUNCH_STEP6.md): the status Worker on a loopback port, with its state in memory.
 * The local relay starts one (`statusPort`), or is given one a test started, so the test can stop Relay
 * and watch the page notice that snapshots have stopped.
 */
export async function startLocalStatus(options: { port: number; secret: string; staleAfterMs?: number }) {
  const origin = `http://127.0.0.1:${options.port}`;
  const store = memoryStore();
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > 128 * 1024) {
          res.writeHead(413);
          res.end();
          return;
        }
        chunks.push(chunk as Buffer);
      }
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const response = await handleStatus(
        new Request(origin + (req.url ?? "/"), { method: req.method, headers, body: ["GET", "HEAD"].includes(req.method ?? "GET") ? undefined : Buffer.concat(chunks) }),
        store,
        { secret: options.secret, staleAfterMs: options.staleAfterMs },
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(500);
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(options.port, "127.0.0.1", r));
  return {
    origin,
    secret: options.secret,
    async close() {
      await new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      });
    },
  };
}
