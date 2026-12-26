/**
 * The hosting platform's sign-in (ChatGPT Sites), and when to believe it (docs/HOSTING_PLAN.md, H1).
 *
 * The platform signs people in itself and says who they are in request headers, replacing any a
 * visitor sent. Nothing else does: on any other host those headers are whatever the visitor typed. So
 * they're read only here, and only where the host is configured as being behind the platform
 * (`RELAY_PLATFORM_SIGNIN=chatgpt`). Everywhere else there's only Relay's own sign-in.
 */
export type PlatformUser = { userId: string; displayName: string; email: string; fullName: string | null };
export const PLATFORM_USER_HEADER = "oai-authenticated-user-id";
const EMAIL = "oai-authenticated-user-email";
const FULL_NAME = "oai-authenticated-user-full-name";
const ENCODING = "oai-authenticated-user-full-name-encoding";

export const behindPlatform = (config: { RELAY_PLATFORM_SIGNIN?: string }) => config.RELAY_PLATFORM_SIGNIN === "chatgpt";

export function platformUser(headers: Pick<Headers, "get">, config: { RELAY_PLATFORM_SIGNIN?: string }): PlatformUser | null {
  if (!behindPlatform(config)) return null;
  const userId = headers.get(PLATFORM_USER_HEADER);
  const email = headers.get(EMAIL);
  if (!userId || !email) return null;
  const encoded = headers.get(FULL_NAME);
  let fullName: string | null = null;
  if (encoded && headers.get(ENCODING) === "percent-encoded-utf-8")
    try {
      fullName = decodeURIComponent(encoded);
    } catch {
      fullName = null;
    }
  return { userId, displayName: fullName ?? email, email, fullName };
}
