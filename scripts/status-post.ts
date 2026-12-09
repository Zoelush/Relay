import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { postIncident, readIncidents } from "../server/status-client";
import { INCIDENT_STATES, PART_IDS, postProblem, type Impact, type IncidentPost, type IncidentState, type PartId } from "../lib/status";

/**
 * Phase 17 L3a (docs/LAUNCH_STEP6.md; decision 29): post to the status page when Relay itself is down,
 * so `/ops` can't. It talks to the status Worker directly, signed with the same secret, and needs
 * nothing of Relay's.
 *
 *   npm run status:post -- --title "Messages are slow to arrive" --state investigating \
 *     --affects messenger=degraded --message "We're looking into it."
 *   npm run status:post -- --incident inc_… --state resolved --message "Fixed."
 *   npm run status:post -- --list
 *
 * `RELAY_STATUS_ORIGIN` and `RELAY_STATUS_SECRET` come from the environment or `.dev.vars`. The
 * secret is never printed. Unlike `/ops`, nothing is written to Relay's audit log (Relay may be down):
 * the operator says in the incident channel what was posted.
 */
function config() {
  let file: Record<string, string> = {};
  try {
    file = parseEnv(readFileSync(".dev.vars", "utf8")) as Record<string, string>;
  } catch {}
  const origin = process.env.RELAY_STATUS_ORIGIN ?? file.RELAY_STATUS_ORIGIN;
  const secret = process.env.RELAY_STATUS_SECRET ?? file.RELAY_STATUS_SECRET;
  if (!origin || !secret || secret.length < 32) throw new Error("Set RELAY_STATUS_ORIGIN and RELAY_STATUS_SECRET (at least 32 characters). Values are never printed.");
  return { origin, secret };
}

export function argsToPost(argv: string[]): IncidentPost | "list" {
  const { values } = parseArgs({
    args: argv,
    options: {
      title: { type: "string" },
      incident: { type: "string" },
      state: { type: "string" },
      message: { type: "string" },
      affects: { type: "string", multiple: true },
      list: { type: "boolean" },
    },
    strict: true,
  });
  if (values.list) return "list";
  const impact: Impact = {};
  for (const a of values.affects ?? []) {
    const [part, state] = a.split("=");
    if (!PART_IDS.includes(part as PartId) || (state !== "degraded" && state !== "outage"))
      throw new Error(`--affects takes part=degraded or part=outage, with a part among: ${PART_IDS.join(", ")}.`);
    impact[part as PartId] = state;
  }
  const post: IncidentPost = {
    key: `cli_${crypto.randomUUID().replace(/-/g, "")}`,
    ...(values.incident ? { incident: values.incident } : { title: values.title }),
    state: values.state as IncidentState,
    message: values.message ?? "",
    ...(values.affects ? { impact } : {}),
  };
  const problem = postProblem(post);
  if (problem) throw new Error(problem + (INCIDENT_STATES.includes(post.state) ? "" : ` (--state ${INCIDENT_STATES.join("|")})`));
  return post;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const env = config();
    const what = argsToPost(process.argv.slice(2));
    if (what === "list") {
      for (const i of await readIncidents(env)) console.log(`${i.id}  ${i.resolvedAt ? "resolved" : i.updates[i.updates.length - 1].state}  ${i.title}`);
    } else {
      const { incident } = await postIncident(env, what);
      console.log(`Posted: ${incident.id} (${what.state}). ${env.origin}/#${incident.id}`);
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : "Couldn't post to the status page.");
    process.exit(1);
  }
}
