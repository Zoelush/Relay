import { env } from "cloudflare:workers";
import { apiReference } from "@/server/agent-bridge";
export const dynamic = "force-dynamic";
/** Settings › Developers links to the API's reference here; the API serves it (hosting H1). */
export const GET = () => apiReference(env);
