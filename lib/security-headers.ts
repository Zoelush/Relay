/**
 * Phase 17 L4a (docs/LAUNCH_STEP8.md): the security headers every response from Relay carries, applied
 * once where each public host answers (`secured` around a Worker's fetch, `next.config.ts` for the
 * app, and the local relay's servers), never page by page.
 *
 * A page's own header always wins: these fill only what it left out, so a page that is stricter (a
 * help center's `no-referrer`, the messenger's `frame-ancestors`) stays as it is. This module imports
 * nothing, so every Worker can use it.
 */

/** Sent with every response. */
export const BASELINE: Readonly<Record<string, string>> = {
  // Two years, every workspace address too. Browsers ignore it over http, so local hosts are unaffected.
  "strict-transport-security": "max-age=63072000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  // Nothing in Relay asks for these (a test fails on a bundle that does).
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
};

/** For an HTML page that says nothing about who may frame it: only its own origin. */
export const FRAME_DEFAULT = { "x-frame-options": "SAMEORIGIN" } as const;

/**
 * The app's top-level paths whose pages are framed by other sites on purpose, so they get no framing
 * default: the legacy messenger, framed by `public/widget.js` on customers' sites (D1, until it's
 * retired).
 */
export const FRAMED_ON_PURPOSE: readonly string[] = ["embed"];

/**
 * The app's other top-level paths (`app/`'s directories), each framed only by its own origin. A test
 * fails on a directory in neither list.
 */
export const APP_PATHS: readonly string[] = ["agent", "api", "auth", "developers", "invite", "link", "messenger", "oauth", "signin", "signup", "welcome"];

const framedOnPurpose = (pathname: string) => FRAMED_ON_PURPOSE.some((p) => pathname === "/" + p || pathname.startsWith("/" + p + "/"));

/** Whether the response already says who may frame it. */
function saysWhoFrames(headers: Headers) {
  return headers.has("x-frame-options") || /(^|;)\s*frame-ancestors\s/i.test(headers.get("content-security-policy") ?? "");
}

/** The headers to add to a response: what it lacks of the baseline, and the framing default for an HTML page. */
export function missingHeaders(headers: Headers, pathname: string): [string, string][] {
  const add: [string, string][] = Object.entries(BASELINE).filter(([name]) => !headers.has(name));
  const html = /^text\/html/i.test(headers.get("content-type") ?? "");
  if (html && !saysWhoFrames(headers) && !framedOnPurpose(pathname))
    add.push(...Object.entries(FRAME_DEFAULT));
  return add;
}

/**
 * The response with the security headers it lacks. A socket's upgrade is returned as it is (its
 * headers are the protocol's), and a response whose headers can't be changed (one fetched from
 * elsewhere) is copied first.
 */
export function secureResponse(response: Response, pathname: string): Response {
  if (response.status === 101 || (response as Response & { webSocket?: unknown }).webSocket) return response;
  const add = missingHeaders(response.headers, pathname);
  if (!add.length) return response;
  let out = response;
  try {
    for (const [name, value] of add) out.headers.set(name, value);
  } catch {
    out = new Response(response.body, response);
    for (const [name, value] of add) out.headers.set(name, value);
  }
  return out;
}

/** A Worker's fetch, with every response it gives secured. */
export function secured<A extends unknown[]>(fetch: (request: Request, ...rest: A) => Response | Promise<Response>) {
  return async (request: Request, ...rest: A): Promise<Response> =>
    secureResponse(await fetch(request, ...rest), new URL(request.url).pathname);
}

/**
 * The same for the app, as `next.config.ts` headers. vinext's sources take no nested groups and
 * `/:path*` doesn't match `/`, so `/` is named, and the framing default names each of `APP_PATHS`
 * rather than excluding `FRAMED_ON_PURPOSE`. It can't look at the content type there, but frame rules
 * do nothing on a response that isn't a page.
 */
export function appHeaders() {
  const list = (o: Readonly<Record<string, string>>) => Object.entries(o).map(([key, value]) => ({ key, value }));
  return [
    { source: "/", headers: [...list(BASELINE), ...list(FRAME_DEFAULT)] },
    { source: "/:path*", headers: list(BASELINE) },
    ...APP_PATHS.flatMap((p) => [`/${p}`, `/${p}/:path*`]).map((source) => ({ source, headers: list(FRAME_DEFAULT) })),
  ];
}
