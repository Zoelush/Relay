# Phase 17, L4c2b: help articles on channels and data

L4c2b writes the last eight help articles L4c1 found owed (decisions 44, 47 and 48): channels,
knowledge sources, people, outbound, reports and developers. With them every area in the strip and
every Settings page has a written article. Decisions 48 to 50 are in `docs/LAUNCH_PLAN.md`. No
migration.

## The articles

All eight are in `scripts/help-articles/articles-channels.ts`, appended to `ARTICLES` after
L4c2a's, so every earlier article keeps its fixed id.

**In three new collections (decision 49), appended to `COLLECTIONS`:**

| Collection | Article | What it covers |
|---|---|---|
| Channels | Email: your inbound address, sending domain and suppressions | Settings › Email, Suppression list |
| Channels | WhatsApp, SMS, Instagram, Facebook, Slack and Discord | Settings › WhatsApp, SMS, Instagram & Facebook, Slack & Discord |
| Channels | Phone calls | Settings › Voice |
| People, outbound and reports | People, companies and their data | the People area; Settings › Tags, Attributes, Custom objects |
| People, outbound and reports | Outbound messages, events and subscriptions | the Outbound area; Settings › Limits, Events, Subscriptions |
| People, outbound and reports | Reports and the live dashboard | the Reports area; Settings › Reporting data |
| Developers | The API, webhooks and apps | Settings › API tokens, Webhooks, Apps, App directory, Traces |

**In "Knowledge and channels":**

| Article | What it covers |
|---|---|
| Websites, the AI index and content health | Settings › Websites, AI index, Content health |

Each article was written from the page as it renders and from flows tried on a local Relay. Claims
about behaviour were checked against the code, for example:
- a brand's DKIM records are CNAMEs;
- forwarding help names Gmail, Google Workspace, Microsoft 365 and Outlook;
- voicemail plays when nobody answers;
- a suppression is lifted with **Lift**;
- a token is shown once;
- a webhook can be turned off, and its deliveries are logged.

## The pictures

There are 18, in `scripts/help-articles/scenes-channels.ts`, appended to `SCENES`. They are
annotated stills of each page as it looks locally, with clips for:
- blocking an address;
- trying a question against the AI index;
- opening a person;
- making an API token.

Nothing reaches a provider (decision 50):
- the channels shown are the dev command's stand-in connections;
- the website form and the webhook form are filled but never submitted, so nothing is fetched or
  sent;
- the token is the capture's throwaway in-memory Relay's.

There are now 73 pictures, about 3.8 MB, within the test's 12 MB.

## Found on the way

Recording showed two styling faults, both fixed here.

**Knowledge's pages drew as a drawer.** Knowledge's Websites, AI index and Content health pages
showed as a narrow panel fixed at the right, over an empty page. Two changes had combined:
- their layout class, `.pg-help`, lost its rule in the help center's rebuild (November), together
  with `.pg-help-bar` and `.pg-help-settings`, which they also used;
- L3b's Help panel then reused `.pg-help` for its fixed drawer.

Now:
- those pages have classes of their own: `.pg-knowledge-page`, `.pg-knowledge-bar` and
  `.pg-knowledge-form`, with the old rules;
- the Help panel is `.pg-help-panel`;
- `tests/browser/help.spec.ts` checks that the three pages fill the page with their own layout and
  that the Help panel is still a drawer.

**Tables stretched in a page's column.** `.pg-people-table` grows to fill its row beside People's
person panel. Placed straight in a page's column (Outbound's list, several Settings tables), it
grew to the page's height instead, spreading its rows apart. A table placed directly in a
`.pg-settings-body` now keeps its rows' height. `tests/browser/outbound-area.spec.ts` checks
Outbound's list.

## Coverage

`lib/help-coverage.ts`:
- the last 22 Settings pages and 3 areas that pointed at a planned article now point at a written
  one, so all 69 areas and pages have an article;
- the list of planned articles (`TO_WRITE`) and its helper are gone: an entry names an article, so
  a new area or page needs its article written;
- `tests/launch-docs.test.ts` checks that each of the eight covers what it was planned for.

## Tests

- **`tests/help-articles.test.ts`:** every article is valid, at least 1,500 characters and has at
  least 2 pictures; every picture exists, is used and is under 5 MB; every link resolves. Unchanged,
  now covering the eight.
- **`tests/launch-docs.test.ts`:** every area and page names a written article, and the eight cover
  their pages.
- **`tests/browser/help-articles.spec.ts`:** browses the help center with the three new collections,
  opens Phone calls and follows its link, opens Outbound and follows its link to Reports, and
  searches for "webhook".
- **`tests/browser/help.spec.ts`** and **`tests/browser/outbound-area.spec.ts`:** the two styling
  fixes above.

## Left for later

Item 12 of `docs/LAUNCH.md` still stands: the articles are seeded into the local demo only, and
publishing them in Relay's own hosted help center waits for hosting.
