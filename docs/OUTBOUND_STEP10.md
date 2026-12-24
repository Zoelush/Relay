# Phase 13, step O6c: surveys by email

Branch `phase-13/o6c-survey-email`. Plan: `docs/OUTBOUND_PLAN.md` (O6c, decisions of 24 December 2026). Behind `outbound_survey_email_v1`, with surveys (`outbound_survey_v1`) and email campaigns (`outbound_email_v1`, and the email channel) on. It is off by default, and on for the local relay. Migration `0137_outbound_survey_email`.

## What it does

**A survey has a new choice, "Ask in":** the messenger, or an email. By email it also has a subject, preview text, a brand, a template and an introduction, which can be left out. "Send a test" sends it to your own address.
- It needs what an email campaign needs: a verified sending domain, a postal address and an email subscription type. The editor says what's missing.
- Page rules don't apply, so the editor leaves them out.
- Where it's asked can't change once the survey has been live: its numbers and waiting entries belong to one place.

**The email** has the introduction, then the first question:

| First question | In the email |
|---|---|
| Rating or NPS | its numbers in one row, each a link; eleven fit a phone |
| One choice, or a dropdown of up to 10 | each option, a link |
| Several choices, a longer dropdown, free text | an "Answer" button |

It ends as every campaign does: why they get it, a link to unsubscribe, and the postal address.

**The page** the links open:
- The answer they pressed is chosen, and **kept only when they press Next**. Mail scanners open every link in an email; if opening one counted, they would answer for people.
- One question at a time, with the survey's rules. Next with nothing chosen says so. A reload or the back button repeats nothing.
- It needs no JavaScript, is in the brand's colour with its logo, follows light or dark, and uses the reader's language where Relay has its words (eight languages, Arabic from right to left). Questions stay as they were written.
- Links work for 30 days, for that person's survey only. After that, or once the survey is archived, it says the survey has closed. Someone who has finished still sees the thank-you.
- **Anyone with the email can answer it,** as with any survey link: forwarding it lets someone else answer.
- Pausing a survey stops new emails; those already sent can still be answered.

**After a conversation closes:**
- For conversations that are **by email**, with the survey's brand. The messenger's are asked in the messenger, and never both.
- **An hour after it closes, if it's still closed.** Reopened, it waits; closed again, it's an hour from then. If it can't be sent within 7 days (a cap, say), it isn't.
- It goes to the address the conversation is with, which may not be the person's main one.
- The first answer is the conversation's rating, given by the customer, and doesn't reopen it.
- Not asked: mailing lists and newsletters that became a conversation, internal tickets, merged conversations and blocked people.

**Replies:** a reply to a survey about a conversation goes back to that conversation and opens it. A reply to any other survey starts a conversation that begins with what the email asked. A reply isn't counted as an answer.

**Numbers:** sent, delivered, opened (approximate), started, completed, unsubscribed and bounced, then each question's answers, the free text and the CSV, as for a survey in the messenger.

**Not in this step:** surveys by text or WhatsApp, A/B tests, and emailing people who ignored a survey in the messenger. The email's own fixed words ("Answer", the footer) are in English, as every campaign's are.

## How it works

**Migration `0137_outbound_survey_email`** only adds the flag, off. A survey by email is a survey whose content has `channel: "email"`, so its entries, deliveries and answers use the tables surveys and campaigns already have. Erasure, test workspaces and a person's export cover it already.

**The rollback** (`db/rollback/0137_outbound_survey_email.sql`): the earlier code would show these surveys in the messenger, so live ones are paused, waiting entries suppressed and queued emails failed, each with "Surveys by email were rolled back." Answers and ratings stay. Links already sent stop working.

**Code:**
- **`lib/outbound.ts`:** `sentBy` says which channel a message goes by, for every place that treated the `email` type specially. `surveyProblems` has the email's checks.
- **`server/email-campaign.ts`:** sends it as a campaign, through `admit` and `mayDeliver`. `askedInEmail` makes the first question's links. `campaignThread` sends a reply back to the conversation it's about.
- **`server/outbound-surveys.ts`:**
  - `enterOnClose`: enters a conversation by email an hour ahead.
  - `closeReady`: the condition that it's still closed and within 7 days. It's checked when the sweep finds the entry, and again as it's sent.
  - `record`: keeps one answer, for the messenger and the page alike.
- **`server/survey-page.ts`:** `GET` and `POST /v1/email/s/<workspace>/<token>[/<n>]`, public. The token is the entry's own (24 random characters). A strict content security policy: no scripts, no framing, and the form only posts back.
- **The editor:** `agent/outbound.tsx`, `agent/outbound-survey.tsx`.
- **Local relay seed** (with `exampleSurveys`): a draft, "Survey by email: after a conversation closes".

**Also corrected:** "Insert placeholder" in the outbound editors looked like a plain browser button.

## Trying it locally

Run `npm run dev:relay`, then:
1. In Outbound, open "Survey by email: after a conversation closes" and press **Send a test**. If your sign-in has no address, it says so.
2. Make a new survey, choose **Ask in: An email**, the "All users" segment and **Once**, and set it live.
3. Open `/dev/outbox` on the relay's API port (8788 by default) to read the emails, and open a link from one.

An after-close survey waits a real hour, locally too. The tests move the clock.

## Checks

- **`tests/outbound-survey-email.test.ts`:**
  - **The rules:** every check in words, each kind of first question, the plain text.
  - **Through the API:** off by default; what stops it going live; a test; the email; every link opened without keeping an answer; wrong, missing and repeated answers; languages; another workspace, a made-up token, 30 days, archived.
  - **After a close:** within the hour, reopened, closed again, an unknown sender's address, the rating, a reply, asked once, 7 days, a newsletter, a messenger conversation.
  - A reply that starts a conversation, and the rollback.
- **`tests/browser/outbound-survey-email.spec.ts`:** written, tested and set live in the editor; answered from the email on a phone without JavaScript, partly by keyboard; the numbers; the after-close rating; and the failure paths.
