import { Client } from "pg";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import {
  importSnapshot,
  exportSnapshot,
  type LegacySnapshot,
} from "../server/migration";
import { migrate } from "./migrations";
try {
  process.loadEnvFile(".dev.vars");
} catch {}
const [action = "status", ...args] = process.argv.slice(2),
  option = (key: string) => args[args.indexOf(key) + 1];
const url = process.env.DATABASE_URL;
if (!url)
  throw new Error(
    "Configure DATABASE_URL in ignored .dev.vars. No database connection was attempted.",
  );
const client = new Client({
  connectionString: url,
  connectionTimeoutMillis: 10000,
});
try {
  await client.connect();
  await client.query(
    "SELECT pg_advisory_lock(hashtextextended('relay:schema',0))",
  );
  if (["status", "up"].includes(action)) {
    // `up` stops at 0001 unless told how far (`--through 0144_…` or `--through latest`).
    const states = await migrate(client, {
      through: args.includes("--through") ? option("--through") : "0001_chat.sql",
      dryRun: action === "status",
      onApplied: (file) => console.log("Applied " + file),
    });
    if (action === "status")
      for (const { file, applied } of states) console.log(file + ": " + (applied ? "applied" : "pending"));
  } else if (["import", "export"].includes(action)) {
    const workspace = args.includes("--workspace")
      ? option("--workspace")
      : null;
    if (!workspace) throw new Error("--workspace is required.");
    await client.query("BEGIN");
    await client.query("SELECT set_config('relay.workspace_id',$1,true)", [
      workspace,
    ]);
    if (action === "import") {
      const source = args.includes("--source") ? option("--source") : null;
      if (!source) throw new Error("--source is required.");
      if (!args.includes("--source-frozen"))
        throw new Error(
          "Freeze D1 writes and verify the fence before using --source-frozen.",
        );
      const snapshot = JSON.parse(
        await readFile(source, "utf8"),
      ) as LegacySnapshot;
      const result = await importSnapshot(client, workspace, snapshot);
      await client.query(
        "INSERT INTO storage_migration_state(workspace_id,authority,source_digest,verified_at) VALUES($1,'frozen',$2,now()) ON CONFLICT(workspace_id) DO UPDATE SET authority='frozen',source_digest=$2,verified_at=now(),version=storage_migration_state.version+1",
        [workspace, result.digest],
      );
      await client.query("COMMIT");
      console.log(
        JSON.stringify({ workspace, ...result, authority: "frozen" }),
      );
    } else {
      const target = args.includes("--output")
        ? resolve(option("--output"))
        : null;
      if (!target || !target.startsWith(resolve("work") + "/"))
        throw new Error("--output must be inside ignored work/.");
      const snapshot = await exportSnapshot(client, workspace);
      await client.query("COMMIT");
      await mkdir(resolve("work"), { recursive: true });
      await writeFile(target, JSON.stringify(snapshot), {
        mode: 0o600,
        flag: "wx",
      });
      console.log(
        "Private rollback snapshot written. It contains contact data and token hashes; do not commit it.",
      );
    }
  } else
    throw new Error(
      "Use status, up, import or export. No automated authority cutover is enabled.",
    );
} catch (error) {
  try {
    await client.query("ROLLBACK");
  } catch {}
  console.error(
    error instanceof Error &&
      /^(Unknown|An applied|--|Freeze|Use )/.test(error.message)
      ? error.message
      : "Migration failed. Database details were suppressed; authority remains unchanged.",
  );
  process.exitCode = 1;
} finally {
  await client.end();
}
