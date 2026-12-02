# Phase 17, I3b: the acceptance run and the cutover runbook

Branch `feature/import-acceptance`. Plan: `docs/IMPORT_PLAN.md` (decisions 4 and 21 to 23). With
this step the importer's plan is complete.

No migration: I3b adds a script, a document and one fix.

## The acceptance run

`npm run import:acceptance` (`scripts/import-acceptance.ts`) imports a whole made-up Intercom
workspace into a throwaway PostgreSQL 17. It uses the importer's own job, `import.run`, as the
runtime role with row-level security on, then verifies and times the result. It fails if anything
doesn't add up, or if the run takes over an hour (decision 22). Its report is printed and written to
`test-results/import-acceptance.txt`. `IMPORT_SCALE=0.05` runs a trial at a fraction of the size.
It's never part of `npm test` or `npm run test:postgres` (decision 4).

**The workspace** (decision 21):
- 100,000 conversations: 908,000 parts, 6 a conversation on average, and one in a hundred with 200;
- a quarter of them email, a tenth still open, with tags, ratings, priority and attributes;
- 25,000 people and 2,500 companies;
- 1,000 tickets of three types (customer, tracker and back-office) with their links;
- 300 articles in English and French in the help center's collections, one in fifty with an image;
- 50 macros;
- files on 1% of conversations.

**Result (2 December 2026, this Mac, before the fix below):** passed in **34.4 minutes**, over 4,275
steps and 106,285 requests to the stand-in.

| Stage | Time |
|---|---|
| Admins, tags, attributes | 0.3 s |
| Companies (2,500) | 7.4 s |
| People (25,000) | 181 s |
| Conversations (100,000) | 1,767 s (17.7 ms each) |
| Tickets (1,000) | 17 s |
| Help center, articles (300), macros (50) | 2.3 s |

Verified in the database, not only by the run's own counts:
- 101,000 imported conversations (100,000 plus the tickets' own);
- 100,000 conversations and 25,000 people in the id map;
- 2,500 companies, 1,000 tickets, 300 articles and 50 macros;
- 908,000 parts imported;
- 718,000 messages, replies and notes stored;
- 1,006 files re-hosted;
- no discrepancy.

**Speed.** The 2% and 10% trials ran at 13 and 14 ms a conversation, and the full run at 17.7 ms. It
slows a little as the tables grow, and stays well inside the hour, so no speed-up was needed
(decision 22). Where it goes:
- Each conversation is about 50 small statements, since every part goes through `append`, and that
  is where the time is.
- Batching parts would be the first speed-up, if a larger workspace needs one.

**What the run found.** Relay's articles require every image to be described (alt text), and
Intercom's images usually aren't. The document rules refused those articles, so they were kept as
plain text and lost their formatting: 6 of the run's 300, the ones with an image. Fixed in
`htmlToDoc`: an image without a description takes its file name (*"settings page"*), the article
keeps its formatting, and the report says so, so the description can be improved in the editor.
`tests/import-help-center.test.ts` holds it. After the fix, a 10% trial (10,000 conversations) passed
in 2.8 minutes, its image article converted in full with the note. The full run's timings stand: the
fix only changes how an article with an image is converted.

## The cutover runbook

`docs/CUTOVER.md` (decision 23):
- **What the import brings and doesn't**, and why the final import comes after the switch: a
  conversation is imported once.
- **Before:**
  - invite teammates first, since admins are matched by email;
  - name brands after their help centers;
  - set up email;
  - turn on tickets and knowledge;
  - connect Intercom.
- **The dry run**, until its report reads right.
- **Dual running:** the first import, nothing reaching customers, and recreating what isn't
  imported.
- **The switch, in order:** the messenger snippet, email forwarding, turning the help center on and
  moving its domain (old addresses redirect), and the final import.
- **After:** disconnect Intercom, turn on Zoe's use of the articles, and watch the first days.
- **Rolling back:** the switch in reverse. Intercom was never changed.
- **Who does what, and where.**

Every step has its check, naming the screen in Relay that shows it worked.

## Checks

- **`npm run import:acceptance`:** passed (above), plus the 2% and 10% trials.
- **`tests/import-help-center.test.ts`:** now also covers an image without a description.
- **Typecheck, eslint, `npm test`, `npm run test:postgres`, `npm run test:e2e`.**

## What's next

Phase 17's importer (I1 to I3b) is complete. Phase 17's other parts wait until asked (decision 1):
- scale and degradation;
- observability and restore;
- the launch checklist.
