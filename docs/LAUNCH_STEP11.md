# Phase 17, L4c2a: help articles on running a workspace

L4c2 writes the help articles L4c1 found owed (decisions 44 and 47). Once measured, it was split in
two (decision 48). L4c2a is the eight about running a workspace, and L4c2b writes the eight about
channels and data. Decisions 48 to 50 are in `docs/LAUNCH_PLAN.md`. No migration.

## The articles

All eight are in `scripts/help-articles/articles-workspace.ts`, appended to `ARTICLES` so the
earlier thirteen keep their fixed ids.

**In the new collection "Your workspace and security" (decision 49), appended to `COLLECTIONS`:**

| Article | Settings pages it covers |
|---|---|
| Signing in, two-factor and your devices | Your sign-in |
| Teammates, roles and permissions | Teammates, Roles & permissions |
| Your workspace and its brands | General, Brands |
| Moving from Intercom | Import from Intercom |
| Security: two-factor, single sign-on, sessions and the audit log | Access, Single sign-on, Sessions, Audit log, Support access, Health check, Links |
| Privacy: data requests, retention and redaction | Data requests, Retention, Data protection, Subprocessors and encryption |
| Your plan, seats, usage and invoices | Plan, Seats, Usage, Invoices |

**In "Automation and AI":**

| Article | Settings pages it covers |
|---|---|
| Using your own AI provider | AI providers |

Each article was written from the page as it renders and from the flows tried on a local Relay.
Claims about behaviour were checked against the code, for example:
- 10 recovery codes;
- a lock after 10 wrong passwords, for 15 minutes;
- a reset link only to the teammate, and only an owner resets an owner;
- groups never change an owner;
- the payment retries on days 1, 3 and 7.

## The pictures

There are 18, in `scripts/help-articles/scenes-workspace.ts`, appended to `SCENES`. They are
annotated stills of each page as it looks locally, with clips for:
- setting a password;
- inviting a teammate;
- adding a brand;
- connecting to Intercom;
- finding a person for a data request;
- trying a redaction pattern.

Nothing reaches a provider (decision 50):
- the import reads the local Intercom stand-in;
- the AI provider form is filled with a made-up key and never saved or tested.

A scene that needs earlier state makes it when it's missing, so each records alone:
- `signin-two-factor` sets a password;
- `import-dry-run` connects.

The two-factor still and the invitation clip show a key and a link from the capture's throwaway
in-memory Relay, which exists only while the capture runs.

The capture's relay seeds the articles, so a new scene needs a placeholder picture before its first
recording (`docs/HELP_ARTICLES.md`).

There are now 55 pictures, about 3.2 MB, within the test's 12 MB.

## Coverage

`lib/help-coverage.ts`:
- 22 Settings pages now point at a written article;
- `TO_WRITE` is down to the 8 for L4c2b;
- `tests/launch-docs.test.ts` expects 8.

44 of the 69 areas and pages have an article.

## Tests

- **`tests/help-articles.test.ts`:** every article is valid, at least 1,500 characters and has at
  least 2 pictures; every picture exists, is used and is under 5 MB; every link resolves; the seed
  adds its rows once and only to `demo`. Unchanged, now covering the eight.
- **`tests/launch-docs.test.ts`:** each new article exists, each planned one is new, and 8 are owed.
- **`tests/browser/help-articles.spec.ts`:** browses the help center, now with the new collection.
