import assert from "node:assert/strict";
import test from "node:test";
import { startLocalRelay } from "../scripts/local-relay";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("the local relay's upkeep: next to nothing while idle, and still within about a second of a write or a due time", async (t) => {
  const relay = await startLocalRelay({ apiPort: 8956, hostPort: 8957 });
  t.after(() => relay.close());
  let queries = 0;
  const real = relay.db.pg.query.bind(relay.db.pg);
  relay.db.pg.query = ((...a: Parameters<typeof real>) => (queries++, real(...a))) as typeof relay.db.pg.query;
  // The quietest of several three-second windows: the sweeps still run every ten seconds.
  let quietest = Infinity;
  for (let i = 0; i < 12 && quietest > 60; i++) {
    queries = 0;
    await wait(3000);
    quietest = Math.min(quietest, queries);
  }
  assert.ok(quietest <= 60, `an idle relay ran ${quietest} queries in 3 s (each pass used to run about 700)`);

  // A time that comes due with nothing written then: a snoozed conversation wakes. The best of a few
  // tries, for a busy machine: if passes didn't look for due times, every try would take about 7 s
  // (writing the row starts the sweeps, and they next run ten seconds later).
  const wake = async (id: string) => {
    await relay.db.query(
      `INSERT INTO conversations(workspace_id,id,brand_id,token_hash,name,email,title,status,assigned,created_at,updated_at,snooze_until)
       VALUES('demo',$1,'default','','Ada','','Snoozed','snoozed','',now(),now(),now()+interval '3 seconds')`,
      [id],
    );
    const due = Date.now() + 3000;
    const status = async () => (await relay.db.query<{ status: string }>("SELECT status FROM conversations WHERE workspace_id='demo' AND id=$1", [id])).rows[0].status;
    while ((await status()) === "snoozed") {
      assert.ok(Date.now() - due < 60_000, "a snoozed conversation never woke");
      await wait(50);
    }
    return Date.now() - due;
  };
  let soonest = Infinity;
  for (let i = 0; i < 5 && soonest >= 2500; i++) soonest = Math.min(soonest, await wake("upkeep-snoozed-" + i));
  assert.ok(soonest < 2500, `woken ${soonest} ms after it was due, at best`);
});
