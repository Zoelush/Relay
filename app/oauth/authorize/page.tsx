import OAuthConsentPage from "./consent";
import { cookies } from "next/headers";
import { SESSION_COOKIE } from "@/server/agent-bridge";
import { requireChatGPTUser } from "../../chatgpt-auth";
export const dynamic = "force-dynamic";
/** Phase 15 D4: an app's consent screen, for the signed-in teammate (docs/DEVELOPER_PLATFORM_STEP4.md). */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // A Relay session first, as the inbox does (the API checks it on every request); else the platform's.
  if (!(await cookies()).get(SESSION_COOKIE)) {
    // What the app asked for comes back after signing in.
    const asked = new URLSearchParams(Object.entries(await searchParams).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : [])));
    await requireChatGPTUser("/oauth/authorize" + (asked.size ? "?" + asked : ""));
  }
  return <OAuthConsentPage />;
}
