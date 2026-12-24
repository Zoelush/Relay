# Phase 17, L4a: the automated security checks, and the dependencies fixed

L4a is the first of L4's three parts (decision 34). It adds the automated checks decision 6 asks for
and fixes what they found. Decisions 6, 34 and 35 are in `docs/LAUNCH_PLAN.md`. No migration.

## What was found, and fixed

- **React's server runtime had a critical advisory, in the deployed app.**
  - `react-server-dom-webpack` 19.2.6 has an unauthenticated remote code execution advisory
    (GHSA-xqc2-xf4c-x3h3) and a denial of service (GHSA-wx67-qw84-cm4g).
  - npm lists it as a dev dependency, so `npm audit --omit=dev` never saw it. But vinext's build
    bundles it into the app Worker: the server build contains its Server Functions decoder
    (`decodeReply`, `decodeAction`). Relay defines no Server Functions (no `"use server"`).
  - React, React DOM and it are now 19.2.9, which fixes both.
  - **The app deployed today is on 19.2.6. Deploy this as soon as it's merged.**
- **Seven advisories in production dependencies,** all fixed by upgrading:
  - `next` 16.3.4 to 16.4.6 (critical), with `eslint-config-next` to match;
  - `zod` 3 to 4.6.7 (high). Only the legacy D1 routes use it, and their schemas behave the same
    (checked);
  - `postal-mime` 3.0.1 to 4.2.1 (high). The email corpus passes;
  - `sharp` 0.35.6, `source-map-js` 1.2.4 or later, `fast-uri` 3.1.9 or later and
    `baseline-browser-mapping` 2.11.43 or later, by override (two high, two moderate).
- **No page sent `Strict-Transport-Security`,** and other headers were set page by page, so a page
  that forgot one went without.
- **A messenger page request with no workspace threw** (a 500 with no headers) instead of answering
  404. It now answers 404.

## The checks

### Security headers on every response (`lib/security-headers.ts`)

- **Every response gets:**
  - `Strict-Transport-Security: max-age=63072000; includeSubDomains` (two years, every workspace
    address too; browsers ignore it over http, so local hosts are unaffected);
  - `X-Content-Type-Options: nosniff`;
  - `Referrer-Policy: strict-origin-when-cross-origin`;
  - `Permissions-Policy` turning off the camera, microphone, location, payments and USB, which
    nothing in Relay uses. The bundle scan fails if a bundle starts asking for one.
- **Framing:** an HTML page that says nothing about who may frame it gets `X-Frame-Options:
  SAMEORIGIN`. Pages framed on purpose keep their own rule: the messenger's page names the brand's
  websites, and the legacy `/embed` is framed by `public/widget.js`.
- **A page's own header always wins.** The baseline only fills what's missing, so a help center's
  `no-referrer` or `/ops`'s `DENY` stay.
- **Where it's applied:** once, where each public host answers, never page by page.
  - Relay's API Worker and the status Worker wrap their fetch in `secured()`.
  - The app sends the same headers through `next.config.ts` (`appHeaders()`).
  - The local relay secures every response the same way, so the browser suite sees what's deployed.
- **The app's framing default names its paths.** vinext's header rules can't exclude a path (no
  nested groups) and `/:path*` doesn't match `/`. So the framing default lists each of `app/`'s
  directories (`APP_PATHS`), and a test fails on a new directory that's in neither that list nor
  `FRAMED_ON_PURPOSE`.

### Writes that a cookie signs in refuse other sites (`tests/write-origins.test.ts`)

- **Every place that reads a cookie is listed** with how its writes check where they came from. A
  new one fails the test until it's listed.
- **Each check is tried with forged requests:** another site's origin, with and without fetch
  metadata, no origin at all, and the page's own origin claimed by a cross-site request.
  - every agent write route (97);
  - every sign-in and sign-up step;
  - the portal's writes and `/ops`'s.

  Each is refused, and nothing reaches the API.
- **Help center feedback, single sign-on, support access and SAML** already had cross-site tests.
  The legacy D1 routes check the origin first in each write (read from their source, since their
  module needs the hosting platform).

### No secrets in browser files (`scripts/bundle-secrets.ts`, `npm run security:bundles`)

- **What it scans:** every file Relay serves to browsers: the agent, messenger and portal bundles,
  the legacy widget, and the app's client build (`dist/client`) when it's there.
- **What it looks for:**
  - the shapes of secrets (provider keys, private keys, Stripe, AWS, GitHub, Slack and Twilio keys,
    Relay's API tokens and `/ops` keys);
  - the exact values of this machine's secrets, from `.dev.vars` and the environment;
  - code asking for a browser power that `Permissions-Policy` turns off.
- **It names the file and what was found, never a value.** The browser suite runs it on the bundles
  it has just built, and fails by name if one of them wasn't scanned (`SUITE_SCRIPTS`). It doesn't
  need the app's production build.

### The dependency audit (`scripts/security-audit.ts`, `npm run security:audit`)

- **It fails on a high or critical advisory in what's deployed** (decision 35). That's the production
  dependencies plus `SHIPPED`: the dev dependencies the app's build bundles into its Worker (vinext,
  `@vitejs/plugin-rsc` and `react-server-dom-webpack`). L4a found the critical advisory among those.
- **Deployed code may import no other dev dependency.** A test reads every import in `server/`,
  `lib/`, `workers/`, `agent/`, `messenger/`, `portal/`, `app/`, `components/` and `hooks/`.
- **An exception** goes in `scripts/audit-exceptions.json`. It names the advisory and package, gives
  its reason, and lasts at most 90 days. An expired or incomplete exception fails the audit.
- **Advisories only in dev tooling are reported, not failed.** Today that's 63, in `undici`
  (wrangler's), `vite`, `esbuild`, `cross-spawn`, `brace-expansion` and others. They run only on
  developers' machines and in builds.
- **It needs the registry,** so it isn't part of `npm test`. Run it with the checks before a merge
  and before a deploy.

## Tests

- **`tests/security-headers.test.ts`:**
  - what a response gains and keeps;
  - framing only for pages, never over a page's own rule or `/embed`;
  - a response with fixed headers is copied;
  - every public Worker wraps its fetch, and only `preview.ts` (a private service) is excused;
  - the app's rules under vinext's own matcher, with every directory of `app/` decided.
- **`tests/write-origins.test.ts`:** above.
- **`tests/security-checks.test.ts`:**
  - the audit's verdicts;
  - exceptions' rules, and the exceptions file;
  - the bundle scan's shapes, values and powers, without printing a value;
  - deployed code importing only what the audit counts as deployed.
- **`tests/browser/security.spec.ts`:**
  - **Happy path:** 17 kinds of response from both local hosts carry the headers. Each page says who
    may frame it, the messenger's page keeps its own rule, and the bundles just built hold no
    secret.
  - **Failure path:** the browser refuses to show the sign-in page framed by another origin. Malformed
    messenger page requests are secured 404s.

## Deploying it

`docs/RUNBOOK.md` › "Security checks (L4a)".
