/**
 * Phase 17 L1a (docs/LAUNCH_PLAN.md, decision 1; docs/LAUNCH_STEP1.md): a Relay operator makes a
 * workspace for a customer, and its owner is emailed an invitation to `<address>.<Relay's domain>`.
 * This is how workspaces are made at launch; self-serve sign-up (L1b) stays off until turned on.
 *
 *   npm run workspace:create -- --address acme --name "Acme" --owner-email owner@acme.example \
 *     [--owner-name "Ada"] [--website https://acme.example] [--plan starter|pro|enterprise] [--show-link] --as <your name>
 *
 * Deployed: RELAY_OPERATOR_DATABASE_URL (a role row-level security applies to: each step sets its
 * tenant, as the app does), RELAY_APP_DOMAIN, RELAY_IDENTITY_MASTER and RELAY_CONNECTOR_KEY (to seal
 * the emailed link; the sweep sends it): `npm run deploy -- staging workspace …` sets them from the
 * deployment's own folder. `--show-link` shows the owner's link instead of emailing it, for a deployment
 * that can't send email yet: hand it over yourself. Locally: --local work/local-relay while the local relay is
 * stopped; without the connector key the link is printed instead of emailed, for local use only.
 */
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { Client } from "pg";
import { DomainError, type Connect, type Sql } from "../server/db";
import { localDatabase } from "./local-db";
import { createWorkspace } from "../server/workspaces";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
};

async function connection(local: string | undefined): Promise<{ connect: Connect; close: () => Promise<void> }> {
  if (local) {
    const db = await localDatabase(resolve(local, "postgres"));
    return { connect: db.connect, close: db.close };
  }
  const url = process.env.RELAY_OPERATOR_DATABASE_URL;
  if (!url) throw new DomainError("NO_DATABASE", "Set RELAY_OPERATOR_DATABASE_URL, or pass --local <the local relay's directory> while it is stopped.", 400);
  return {
    connect: async () => {
      const client = new Client({ connectionString: url, statement_timeout: 15000 });
      await client.connect();
      return { query: ((text: string, values?: unknown[]) => client.query(text, values)) as Sql["query"], close: () => client.end() };
    },
    close: async () => undefined,
  };
}

async function main() {
  const local = flag("--local");
  const as = flag("--as");
  if (!as) throw new DomainError("NO_OPERATOR", "Say who you are with --as <your name>: the workspace's audit log records it.", 400);
  // Locally, the relay's own keys and domain (work/local-relay/local-secrets.json); deployed, the environment's.
  const keys = local ? (JSON.parse(await readFile(resolve(local, "local-secrets.json"), "utf8")) as { identity: string; connector?: string }) : null;
  const identityMaster = keys?.identity ?? process.env.RELAY_IDENTITY_MASTER ?? "";
  const showLink = args.includes("--show-link");
  const key = showLink ? undefined : (keys?.connector ?? process.env.RELAY_CONNECTOR_KEY);
  const appDomain = local ? `relay.localhost:${process.env.RELAY_LOCAL_HOST_PORT ?? 8789}` : (process.env.RELAY_APP_DOMAIN ?? "");
  if (!identityMaster) throw new DomainError("CONFIGURATION", "Set RELAY_IDENTITY_MASTER.", 400);
  if (!local && !key && !showLink) throw new DomainError("CONFIGURATION", "Set RELAY_CONNECTOR_KEY, so the owner's link is emailed rather than shown.", 400);
  const { connect, close } = await connection(local);
  try {
    const made = await createWorkspace(connect, { identityMaster, key, appDomain }, {
      address: flag("--address"),
      name: flag("--name"),
      ownerEmail: flag("--owner-email"),
      ownerName: flag("--owner-name"),
      website: flag("--website"),
      plan: flag("--plan"),
      createdBy: as,
    });
    console.log(`Made ${made.workspace} at ${made.origin}.`);
    if (made.invitation.emailed) console.log("The owner's invitation is queued and will be emailed by the sweep (it works once, for 7 days).");
    // Only locally, without the key: there is no other way to reach the owner's link.
    else if (showLink) console.log(`Not emailed. The owner's link (it works once, for 7 days; anyone with it becomes the owner):\n${made.invitation.link}`);
    else console.log(`Not emailed (no connector key). The owner's link, for local use only: ${made.invitation.link}`);
  } finally {
    await close();
  }
}

main().catch((e) => {
  console.error(e instanceof DomainError ? e.message : "The workspace wasn't made. Nothing was kept.");
  process.exit(1);
});
