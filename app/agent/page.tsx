import { notFound } from "next/navigation";
import { env } from "cloudflare:workers";
import { postgresInboxEnabled } from "@/server/agent-bridge";
import Inbox from "../page";
export const dynamic = "force-dynamic";
/**
 * The inbox at `/agent`, where every way of signing in ends and links to it point (hosting H1: until
 * then only the local relay served it). The same page as `/`.
 */
export default function Page() {
  if (!postgresInboxEnabled(env)) notFound();
  return <Inbox />;
}
