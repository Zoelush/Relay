# Phase 13, step O6b: surveys

Branch `phase-13/o6b-surveys`. Plan: `docs/OUTBOUND_PLAN.md` (O6b, decisions of 23 December 2026). Behind `outbound_survey_v1`, with `outbound_v1` and `segments_v1`. It is off by default, and on for the local relay. Migration `0136_outbound_surveys`.

Decided: surveys are split in two. **O6b** (this step) is the survey in the messenger and after a conversation closes. **O6c** adds surveys by email.

## What it does

**An eighth type of message, the survey** (Outbound › New message › Survey): a title, who it's from, 1 to 10 questions and what it says at the end, in plain text.

| Question | Answered with |
|---|---|
| Rating | 1 to 5, with words for each end if you like |
| NPS | 0 to 10, with words for each end if you like |
| Multiple choice | one or several of 2 to 10 options |
| Dropdown | one of 2 to 50 options |
| Free text | up to 2,000 characters |

- **Each question is required or can be skipped.** Free text starts as skippable, the rest as required.
- **Rules choose what's next:** "is at most 6", "is Support", "is written", "is skipped", each going to a later question or the end. The first rule that fits decides, otherwise it's the next question. Rules only go forward, so a survey always ends.
- **Moving or removing a question keeps the rules that pointed at it,** and the editor asks where they should go now.
- **"Try it"** runs the survey in the editor with the messenger's own form and rules. Nothing is kept.

**In the messenger** (decided: a small card above the launcher):
- One question at a time. A rating, a score or a single choice is answered by pressing it; the rest have Next.
- It never opens the messenger or takes focus. After an answer, focus moves to the next question, for a keyboard or screen reader.
- It stays from page to page, where its page rules allow, until it's finished or closed. Closed, it doesn't come back; what was answered stays.
- One survey at a time. It waits while a chat, a post or the messenger is open.
- Every delivery (once, ongoing, after an event, daily or weekly), page rules, caps, quiet hours, the control group, a goal and its subscription type work as for other messages.

**After a conversation closes** (delivery "After a conversation closes", for surveys only; decided: inside the conversation):
- **The first question is the 1 to 5 rating and can't be skipped.** Its answer is the conversation's rating, given by the customer, so the CSAT report counts it. It doesn't reopen the conversation.
- **Who's asked:** whoever wrote in, if they match the audience. Only messenger conversations with a message from the customer: not internal tickets, merged conversations, other channels or blocked people.
- **When:** the survey shows in the conversation while it's closed, for 7 days. If they're looking at it as it closes, it appears there and then. Reopened, it goes; closed again, it's the same survey.
- **"After each conversation"** asks once about each. "Once" or "Once a period" asks about the latest one to close.
- Page rules don't apply, and the editor leaves them out.

**Answers:**
- Each is saved as it's given, so an unfinished survey counts. If one can't be saved, the survey says so and what they chose stays, to try again.
- Someone part-way through when the survey is edited stays on the version they started. A question that's been live can't change its type.
- **One person, before and after signing in,** as for news: a survey started as a visitor carries on once they sign in, and isn't asked again.

**Results, on the survey's page** (decided):
- Shown, started, completed and closed early. "Waiting" leaves out surveys whose 7 days passed unopened.
- Each question's answers over every version, in the latest one's words. Questions and options since removed keep their answers.
- The average rating; the NPS score (the share of 9 and 10 less the share of 0 to 6).
- Free text, newest first, with a link to the conversation it's about.
- **Export CSV:** a row per response (the newest 20,000, and it says when there are more). Text that a spreadsheet would run as a formula is made safe. The audit log records each export.
- **Names and emails** are only for teammates who may see personal data; without that, the answers show and export without them.

**Not in this step:** surveys by email (O6c, `docs/OUTBOUND_STEP10.md`), a Reports dataset, A/B tests (refused in words), images, going back to an earlier question.

## How it works

**Migration `0136_outbound_surveys`** (additive):
- The `outbound_messages` type check allows `survey`.
- **`survey_responses`:** one per entry, made with the first answer. It holds the version, the person, the closed conversation it's about (if any), and when it was started and completed.
- **`survey_answers`:** one row per question answered or skipped: a number, options' ids, or words.
- Both have row-level security. The flag is off.
- **The rollback** (`db/rollback/0136_outbound_surveys.sql`): live surveys are paused, and waiting entries are suppressed with "Surveys were rolled back." Responses, answers and conversations' ratings stay.

**Code:**
- **`lib/survey.ts`:** the questions' checks, the answers each takes, `nextQuestion`, `progress` and `npsScore`. The server and the editor's "Try it" share it; the messenger shows the question the server gives it, which leaves the rules out.
- **`lib/outbound.ts`:** `survey` in `OutboundType`, the `close` delivery, and `surveyProblems`.
- **`server/outbound-surveys.ts`:**
  - `dueSurvey`: the card, through `admit`. One already showing comes first.
  - `enterOnClose`: called by `transition` in `server/conversations.ts`, where every close happens. It adds a waiting entry whose `occurrence` is `close:<conversation>`; an index finds it by that.
  - `surveyAfterClose`: admits that entry when the customer sees the closed conversation, so its subscription and caps are checked then.
  - `answerSurvey`: works out from the kept answers which question they're on. A repeat or a late answer changes nothing. The rating goes through the `rating` command, as the customer.
  - `surveyStats`, `surveyWords`, `exportSurvey`: the results.
- **Routes:** `GET /v1/messenger/survey?conversation=`, `POST /v1/messenger/survey-answer` and `survey-dismiss`, on the session's own person; `/v1/messenger/due` also returns `surveys`, and takes `open` (whether the messenger is). For managers, `GET survey-words` and `POST survey-export`.
- **The messenger:** `messenger/survey.tsx` is the form. `messenger/survey-card.tsx` is the card's own page (`/messenger/survey.html`), framed by the loader with the same protection as the messenger's, so the site can't read or give answers. `messenger/frame.tsx` shows the form in a closed conversation. Strings in all eight languages.
- **The editor:** `agent/outbound-survey.tsx`.
- **Customer data:** both tables are copied with a test workspace's customers, deleted when a person is erased or a conversation deleted, and listed in a person's export as `surveys`.
- **Local relay seed (`exampleSurveys`):** "Survey: would you recommend us?" (live, for All users, on pages with "survey" in the address) and "Survey: after a conversation closes" (live). Seeded for `npm run dev:relay` and the O6b spec only.

**Also corrected:** the CSAT response rate's description said it covers conversations "where a rating was asked for". It has always counted every closed conversation, and now says so. The number is unchanged.

## Trying it locally

Run `npm run dev:relay`, then:
1. Visit `/survey?user=jo`. The card appears above the launcher. Choose 7, then tick Speed and press Next, and skip the last question.
2. Visit `/survey?user=kim` and choose 9: it skips to "What do you like most?".
3. In Outbound, open "Survey: would you recommend us?" for the results, and export them.
4. As any customer, start a conversation. Close it in the inbox: the messenger asks how the help was. The rating is on the conversation.

Page rules see the address without anything after `?`, as Relay keeps it.

## Checks

- **`tests/outbound-surveys.test.ts`:**
  - **The rules:** every problem in words, rules forward only, the answers each kind takes, every branch test, an old version that points backwards, NPS, safe CSV cells.
  - **Through the API and the messenger's routes:** off by default; the card; an opted-out person; wrong, repeated, simultaneous and strangers' answers; an edit part-way; dismissing; another workspace refused; the results over versions; the CSV and its audit entry.
  - **After a close:** who's asked and who isn't, reopened and closed again, the 7 days, the rating given once without reopening, each conversation, and once per person.
  - A visitor who signs in, the data export, erasure and the rollback.
- **`tests/browser/outbound-surveys.spec.ts`:** the happy and failure paths, in a browser.
