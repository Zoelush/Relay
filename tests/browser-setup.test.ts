import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

test("every browser spec uses the shared setup, which closes the windows its tests open", () => {
  const dir = "tests/browser/";
  const missing = readdirSync(dir).filter((f) => f.endsWith(".spec.ts") && !/import \{[^}]*\btest\b[^}]*\} from "\.\/test";/.test(readFileSync(dir + f, "utf8")));
  assert.deepEqual(missing, [], 'Import `test` from "./test", not "@playwright/test".');
});
