# Moving from Intercom to Relay: the cutover runbook

For a workspace leaving Intercom (phase 17, I3b; decision 23 of `docs/IMPORT_PLAN.md`). It covers
what to do before, during and after the switch, and how to go back. Every step says how to check
it worked.

**The import only reads from Intercom.** It never writes to Intercom, sends anything, or changes a
setting there. Intercom stays exactly as it was until you turn it off yourself, so rolling back is
always possible.

## What the import does and doesn't bring

**It brings:**
- teammates (matched by email, or kept as names);
- tags, and customer, company and conversation attributes;
- companies and people;
- conversations, with every reply, note and file;
- tickets, with their types and states;
- the help center: collections and articles in every language, with images and old-address
  redirects;
- macros.

**It doesn't bring:**
- workflows, Fin's guidance and outbound messages;
- reports' settings;
- teams and SLAs;
- channel connections (email domains, WhatsApp, SMS, social);
- integrations and API keys;
- seats and billing.

Set these up in Relay yourself. Settings lists them all.

**A conversation is imported once.** Once the id map has a conversation, a later import skips it,
even if it changed in Intercom since. That's why the final import (step 4) comes after the switch,
when nothing new happens in Intercom.

## 1. Before: set Relay up

1. **Teammates:** invite everyone (Settings › Workspace › Teammates) **before** the first import.
   The import matches Intercom's admins to Relay teammates by email. Anyone not here yet becomes a
   name on their old replies and can't be assigned.
   - *Check:* each teammate has signed in.
2. **Brands:** name each Relay brand as its Intercom help center is named, so each help center lands
   on its brand (decision 18). Otherwise it joins the default brand.
3. **Channels:** set up email (Settings › Channels › Email: the brand's inbound address and its own
   support address) **before** the first import. Email conversations stay email only where Relay's
   email channel is on (decision 10).
4. **Tickets and knowledge:** turn on tickets and the help center if you use them in Intercom, or
   their parts of the import are skipped and reported.
5. **Connect Intercom** (Settings › Workspace › Import from Intercom) with an access token from an
   Intercom app with read access to people, companies, conversations, tickets, articles and macros.
   - *Check:* the page names your Intercom workspace and admin.

## 2. Try it: a dry run

1. **Start a dry run.** It reads everything and writes nothing.
2. **Read its counts and conflicts:**
   - people matched by external id or email;
   - Relay values kept;
   - attributes renamed or skipped;
   - files Relay doesn't take;
   - collections nested too deep;
   - macros shown to teams.
3. **Fix what you'd rather fix in Intercom or Relay first:** a teammate missing, an attribute's type,
   a brand's name. Then dry-run again until the report reads right.
   - *Check:* "Everything read is accounted for."

## 3. Dual running: the first import

1. **Start an import.** It runs in the background, page by page, and can be paused, resumed or
   cancelled. A cancelled run keeps what it brought, and the next run skips that.
   - As a guide: the acceptance run imported 100,000 conversations, 25,000 people and the rest in
     the time recorded in `docs/IMPORT_STEP5.md`.
2. **Nothing reaches a customer.** No message is sent, and no workflow, Zoe reply, SLA clock or
   webhook is set off by imported history (decision 6). The help center is made switched off.
3. **Keep answering in Intercom.** Teammates look around Relay meanwhile:
   - the inbox (imported conversations say *Imported from Intercom*);
   - tickets;
   - the help center's preview;
   - reports (which include the history).
4. **Recreate what isn't imported:** workflows, Zoe's guidance, teams and assignment, SLAs, office
   hours.
   - *Check:* the import ends with "Everything read is accounted for". Spot-check a few conversations
     and articles against Intercom.

## 4. The switch

Do it at a quiet time, in this order, within an hour or so:

1. **The messenger.** On your website and app, replace Intercom's snippet with Relay's (Settings ›
   Channels › Messenger › Install).
   - If you identify signed-in users, sign Relay's identity token as that page shows.
   - *Check:* the Install page lists your site with sessions (and verified ones, if you sign
     users in). A test message from a signed-in test user arrives in Relay's inbox.
2. **Email.** Point your support address's forwarding at the brand's Relay inbound address (Settings
   › Channels › Email).
   - *Check:* the page shows forwarding confirmed, once a forwarded message has arrived.
3. **The help center.** Turn the imported help center on (Knowledge › Help centers: *Save and set
   live*). Then move its custom domain to Relay (Settings › Channels › Customer portal › Custom
   domains).
   - Old Intercom addresses redirect to the new articles and collections, so links customers already
     have keep working on that domain.
   - *Check:* an old article address on your domain opens the article in Relay.
4. **The final import.** Start one more import. It brings what happened in Intercom since the first
   one (new people, conversations and tickets) and skips everything already here.
   - *Check:* the run's "already imported" counts cover the first import, and its new counts are
     small.
5. **Intercom.** Leave it running, read-only to customers, for the rollback window (a week is
   usual): turn off its messenger and its email forwarding, which is already done by steps 1 and 2.

## 5. After

1. **Disconnect Intercom** on the import page. The token is deleted, and the id map stays for
   reconciling old links and exports.
2. **Turn on what imported content is waiting for:**
   - Zoe's use of imported articles (each article's *AI agent can use it* setting, off by default);
   - the AI index, if you use it.
3. **Watch the first days:**
   - email deliveries and bounces (Settings › Channels › Email);
   - the messenger's install status;
   - the usage page.
4. **When the rollback window ends, cancel Intercom.** Export anything you keep for records first.

## Rolling back

Intercom was never changed, so going back is the switch in reverse:

1. Put Intercom's messenger snippet back on your site and app.
2. Point your support address's forwarding back at Intercom.
3. Move the help center's custom domain back to Intercom, and turn Relay's help center off.
4. Conversations customers started in Relay meanwhile stay in Relay. Answer them there, or tell those
   customers to write again.

Imported data stays in Relay and does no harm while unused. A later attempt starts from step 2,
and the id map skips what's already here.

## Who does what

| Step | Who | Where |
|---|---|---|
| Teammates, brands, channels, tickets, knowledge | A workspace manager | Relay Settings |
| Connect Intercom, dry run, import | A workspace manager | Settings › Import from Intercom |
| Messenger snippet, identity token | Your developers | Your website and app |
| Email forwarding | Whoever runs your mail | Your mail provider |
| Custom domain | Whoever runs your DNS | Your DNS provider |
| Turning the help center on | A knowledge manager | Knowledge › Help centers |
