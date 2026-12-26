/**
 * A request that must be answered where it's sent (hosting H1): a redirect is refused, so a signed proof
 * or a token never follows one somewhere else. `redirect: "error"` says this in Node and browsers, but
 * Cloudflare's runtime throws on it, on every request; `"manual"` works in all of them. Never write
 * `redirect: "error"` in code a Worker runs (`tests/hosting.test.ts` fails on it).
 */
export function answeredHere(response: Response): Response {
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400 && response.status !== 304)) throw new TypeError("The request was redirected, which isn't allowed here.");
  return response;
}
