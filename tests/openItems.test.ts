import test from "node:test";
import assert from "node:assert/strict";
import { parseTaskMeta } from "../src/actionItems";
import { openItemsText, withoutStamp } from "../src/openItems";
import type { TrackerMeeting } from "../src/tracker";

const TODAY = "2026-12-28";

const meeting = (title: string, date: string, open: string[], done: string[] = [], account?: string): TrackerMeeting => ({
  path: `Meetings/${title}`,
  title,
  date,
  account,
  openItems: open.map(parseTaskMeta),
  doneItems: done.map(parseTaskMeta),
  decisions: [],
});

const meetings = [
  meeting("My To-Dos", "", ["Renew badge ➕ 2026-12-27"]),
  meeting("Weekly Sync", "2026-12-14", [
    "Send pricing 🔺 📅 2026-12-30",
    "Reply to John 📅 2026-12-26",
    "Update the deck ⏫ 📅 2027-01-02",
    "Book venue 📅 2027-02-01",
    "Plan offsite",
    "Look into vendors ⏬",
    "Old thing #parked",
    "Confirm budget @[[Bob Lee]] 📅 2026-12-29",
  ], ["Sent recap ✅ 2026-12-23", "Ancient ✅ 2026-11-01"], "ABC Corp"),
];

test("openItemsText lists each of the user's items once, with what others owe and what got done", () => {
  const text = openItemsText(meetings, ["Me Myself"], TODAY, "Monday, December 28 at 7:00 AM");
  const section = (title: string) => text.split(`## ${title}`)[1].split("\n## ")[0];

  assert.match(text, /^# Open Items\n/);
  assert.match(text, /- Mine, open: 6\n- ⭐ Key: 1\n- ▶️ In progress: 0\n- Overdue: 1\n- Due in the next 7 days: 2\n- No due date: 2\n- Waiting on others: 1\n- Someday \(not listed\): 1\n- Parked \(not listed\): 1\n- Done in the last 7 days: 1/);
  assert.match(section("⭐ Key"), /- Send pricing · due 2026-12-30 · from Weekly Sync \(2026-12-14\) · ABC Corp · 14 days old\n/);
  assert.match(section("Overdue"), /- Reply to John · due 2026-12-26 \(2 days late\) · from Weekly Sync/);
  assert.match(section("Due in the next 7 days"), /- Update the deck · due 2027-01-02 · High priority/);
  assert.match(section("Due later"), /Book venue/);
  assert.match(section("No due date (oldest first)"), /\(2\)\n\n- Plan offsite · from Weekly Sync \(2026-12-14\) · ABC Corp · 14 days old\n- Renew badge · from My To-Dos · 1 day old \(new\)\n/);
  assert.match(section("Waiting on others"), /### Bob Lee \(1\)\n\n- Confirm budget @\[\[Bob Lee\]\] · due 2026-12-29/);
  assert.match(section("Done in the last 7 days"), /- Sent recap · from Weekly Sync \(2026-12-14\) · ABC Corp · done 2026-12-23\n/);
  assert.doesNotMatch(text, /Look into vendors|Old thing|Ancient/);
});

test("openItemsText says None for empty sections, and only its stamp changes between runs", () => {
  const a = openItemsText([], [], TODAY, "8:00 AM");
  const b = openItemsText([], [], TODAY, "9:00 AM");
  assert.match(a, /## ⭐ Key \(0\)\n\nNone\./);
  assert.notEqual(a, b);
  assert.equal(withoutStamp(a), withoutStamp(b));
});

test("openItemsText lists In progress items right after Key, and marks them", () => {
  const text = openItemsText([
    meeting("Weekly Sync", "2026-12-14", ["Send pricing 🔺", "Call the lawyer 🔺 #in-progress", "Draft the plan ⏫ #in-progress/2026-12-18", "Plan offsite"]),
  ], [], TODAY, "now");
  assert.match(text, /- ⭐ Key: 2\n- ▶️ In progress: 1\n/);
  assert.match(text, /## ⭐ Key \(2\)\n\n- Call the lawyer · in progress · from .*\n- Send pricing · from/);
  assert.match(text, /## ▶️ In progress \(1\)\n\n- Draft the plan · High priority · in progress 10 days · from/);
  assert.ok(!text.includes("#in-progress"));
});
