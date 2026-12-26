# Phase 13, step O4d: Recognising someone who comes from an email

Branch `phase-13/o4d-recognise`. Plan: `docs/OUTBOUND_PLAN.md` (O4a's point 8, decided again on 26 December 2026). Behind `outbound_recognise_v1`, with `outbound_email_v1`; off by default, and on for the local relay. Migration `0144_email_recognition`.

**This replaces point 8 as first written.** That said the messenger would carry on as the lead by itself. Emails get forwarded, so Bob clicking Dana's email would have got what's meant for Dana, been Dana to the team, and taken her whole record with him when he signed in. Now Relay suggests, and a teammate confirms.

## What it does

- **In the inbox,** a visitor who came from a campaign email has a note in the conversation's details: "Came from an email sent to Linus Lead (linus@example.com)", with the campaign's title, the day, and "Yes, it's Linus" or "No". It's shown only to teammates who may see personal data, and answered only by those who also work on conversations.
- **The visitor is told nothing,** and nothing about them changes, until someone answers.
- **"Yes"** joins the visitor to the person: name, custom data, tags, companies and events, as every merge does. It works for leads and for signed-up users. The device still isn't signed in, so it sees only the conversations it took part in, never the person's others. Posts, surveys and other messages meant for the person do show there from then on.
- **"No"** is kept: that device isn't suggested to be that person again, by a later email either.
- **"Not Linus? Separate them"** undoes a "Yes", however much has changed since. The visitor has the device, its conversations and its events back. What the join gave the person goes if it's still as given, and everything else about them stays.

## When it's suggested

- **The link** must go to one of the brand's allowed websites and have no `#` part of its own. Untracked domains, other websites and test sends never carry anything.
- **Within 10 minutes** of the click, when the messenger starts there without a signed-in user.
- **The first device from each email only.** An email forwarded after it was used suggests nobody. One forwarded before the person themselves clicked does suggest them, which is why the note says to check.
- **Never a device somebody is known on:** a signed-in user's, or one with an email address or phone number of its own.

## If somebody signs in on that device

- **The person themselves** (the same user, or the lead signing in with the address the email was sent to): the match is proved, and a lead becomes their account, as any lead does.
- **Anyone else:** the device is separated first, so only the visitor becomes theirs. This happens even with the flag off. An address added after the email was sent proves nothing, since whoever was on the device may have typed it.

## How it works

**Migration `0144_email_recognition`** (additive): `email_recognitions`, one row an email that was used (the primary key is the entry, which is what makes it the first device only), with the person, the device, `status` (`suggested`, `confirmed`, `declined`, `separated`, `proved`), the merge and who answered. Row-level security; the flag, off.

**The rollback** turns the flag off and closes unanswered suggestions. People already joined stay joined. The earlier code can't separate a device when somebody else signs in on it, so the file has a query that lists the joined ones to check by hand.

**Code:**
- **`server/recognition.ts`:**
  - `recognisable` adds `#relay-from=<token>` to a clicked link. The token is a signed statement (workspace, brand and entry, audience `relay-recognise`, 10 minutes) and is never stored. A `#` part isn't sent to the website's server or in a referrer.
  - `arrived` checks it when the messenger starts and keeps the suggestion. Anything wrong with it is ignored, and the messenger starts as usual.
  - `recognitionOf` is what the inbox shows; `decideRecognition` is the answer; `signedIn` is asked by every verified boot.
- **`server/people.ts`:** `mergeVisitorIdentity` may join a visitor to a lead only with `recognised`; `separateMerge` is the tolerant undo (`reverseContactMerge` still refuses once a contact has changed).
- **`server/contact-attributes.ts`:** `unmergeContactAttributes`.
- **`public/messenger/loader.js`** takes the token out of the address at once and sends it with the first boot.
- **`agent/sidebar.tsx`:** the note.
- **Route:** `POST /v1/agent/recognition` (`confirm`, `decline`, `separate`).
- **Audit log:** `contact.recognised_from_email` and `contact.separated_from_email`.

**Privacy:** rows go when the person or the device's visitor is erased, and none are copied to a test workspace.

## Trying it locally

Run `npm run dev:relay`, then:
1. In Outbound, open the email "Trial tips" and set it live. It goes to Linus, a lead.
2. Find it in `/dev/outbox` on the API, and open its "Open Reports" link in a private window.
3. Choose "Contact support", write something, and open that conversation in the inbox.

## Checks

- **`tests/outbound-recognition.test.ts`:** off by default; which links carry the token; forged, late and misdirected tokens; devices somebody is known on; the suggestion changing nothing; the first device only, and two at once; who may see and answer; another workspace; joined, and still only its own conversations; separated after later changes; "No" kept; a stranger signing in after typing their own address, with the flag off; the person proving it; erasure; the rollback.
- **`tests/browser/outbound-recognition.spec.ts`** (ports 9430 and 9431): the email clicked, the address clean, the note, yes and separate; then a forwarded email, "No", and the flag off.

## Not included

- **Texts and WhatsApp broadcasts.** Their links aren't tracked.
- **A suggestion on a device with its own email address.** Joining two leads isn't something Relay does.
