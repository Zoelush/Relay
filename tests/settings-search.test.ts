import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { KEYWORDS, searchPages } from "../agent/settings-search";

// Settings' pages as the menu lists them, read from the source so the test follows every page added.
const source = readFileSync(new URL("../agent/settings.tsx", import.meta.url), "utf8");
const PAGES = [
  ...source.matchAll(/id: "([^"]+)",\s*label: "([^"]+)",\s*description:\s*"((?:[^"\\]|\\.)*)",[\s\S]*?group: "([^"]+)"/g),
].map(([, id, label, description, group]) => ({ id, label, description, group }));
const top = (query: string) => searchPages(PAGES, query)[0]?.id;
const ids = (query: string) => searchPages(PAGES, query).map((p) => p.id);

test("settings search: every page is found by its own name, first", () => {
  assert.ok(PAGES.length > 50, `read ${PAGES.length} pages`);
  for (const page of PAGES) assert.equal(top(page.label), page.id, page.label);
});

test("settings search: the words people use find the page that has no such word in it", () => {
  assert.equal(top("password"), "sign-in");
  assert.equal(top("dark mode"), "appearance");
  assert.equal(top("2fa"), "access");
  assert.equal(top("saml"), "sso");
  assert.equal(top("canned responses"), "macros");
  assert.equal(top("gdpr"), "data-requests");
  assert.equal(top("business hours"), "office-hours");
  assert.equal(top("zoe"), "ai-agent");
  assert.equal(top("widget"), "messenger");
  assert.ok(ids("billing").includes("invoices") && ids("billing").includes("plan"));
});

test("settings search: words start words, every word must match, and case and accents don't matter", () => {
  assert.equal(top("pass"), "sign-in");
  assert.equal(top("WEBHOOK"), "webhooks");
  assert.equal(top("Appéarance"), "appearance", "accents are set aside");
  assert.deepEqual(ids("ook"), [], "a word's middle doesn't match");
  assert.deepEqual(ids("password zebra"), [], "every word must match somewhere");
  assert.deepEqual(ids("xyzzy"), []);
  assert.equal(searchPages(PAGES, "   ").length, PAGES.length, "no words: every page, in order");
});

test("settings search: a page's name counts above its description, and ties keep the menu's order", () => {
  const sign = ids("sign");
  assert.ok(sign.indexOf("sign-in") < sign.indexOf("sessions"), sign.join(", "));
  const twilio = ids("twilio");
  assert.ok(twilio.indexOf("sms") < twilio.indexOf("voice"), "both by keyword: the menu's order");
});

test("settings search: other words are given only for pages that exist", () => {
  const known = new Set(PAGES.map((p) => p.id));
  for (const id of Object.keys(KEYWORDS)) assert.ok(known.has(id), `KEYWORDS names "${id}", which isn't a page`);
});
