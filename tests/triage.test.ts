import test from "node:test";
import assert from "node:assert/strict";
import { parseTaskMeta, withDueDate, type MeetingTasks } from "../src/actionItems";
import { myItems } from "../src/myItems";
import { currentSweep, sweepCandidates, sweepFriday, sweepLeft, toSort, withReviewed } from "../src/triage";
import { TFile } from "./support/obsidianStub";

// 2026-12-30 is a Wednesday.
const TODAY = "2026-12-30";

const meeting = (title: string, start: string, tasks: string[]): MeetingTasks => ({
  file: new TFile(`Meetings/${title}.md`) as never,
  title,
  start,
  tasks: tasks.map((text, line) => ({ line, text })),
});
const texts = (items: { meta: { text: string } }[]) => items.map((i) => i.meta.text);

test("To sort holds new items with no priority, not in progress and still the user's, newest first", () => {
  const items = myItems([
    meeting("Sync", "2026-12-01T09:00", [
      "Unsorted new ➕ 2026-12-29",
      "Newest, with a date only 📅 2027-01-04 ➕ 2026-12-30",
      "Given a priority ⏫ ➕ 2026-12-30",
      "Someday counts as sorted ⏬ ➕ 2026-12-30",
      "Started #in-progress/2026-12-30 ➕ 2026-12-30",
      "Someone else's @[[Ann Kim]] ➕ 2026-12-30",
      "Old unsorted ➕ 2026-12-10",
      "Parked #parked ➕ 2026-12-30",
      "Typed into an old meeting",
    ]),
  ], ["Me Myself"]);
  assert.deepEqual(texts(toSort(items, "2026-12-28")), ["Newest, with a date only", "Unsorted new"]);
});

test("the sweep starts Fridays at 3 PM: before then it's still last week's", () => {
  assert.equal(sweepFriday(new Date(2027, 0, 1, 14, 59)), "2026-12-25");
  assert.equal(sweepFriday(new Date(2027, 0, 1, 15, 0)), "2027-01-01");
  assert.equal(sweepFriday(new Date(2027, 0, 4, 9, 0)), "2027-01-01", "Monday keeps Friday's sweep");
  assert.equal(sweepFriday(new Date(2027, 0, 7, 23, 0)), "2027-01-01");
});

test("the sweep picks items overdue or in progress two weeks or more, stale longest first, skipping ones kept in the last two weeks", () => {
  const items = myItems([
    meeting("Sync", "2026-11-01T09:00", [
      "Overdue 3 weeks 📅 2026-12-09",
      "Overdue 1 week 📅 2026-12-23",
      "Started a month ago #in-progress/2026-11-30",
      "Started last week #in-progress/2026-12-23",
      "Kept last week 📅 2026-11-20 #reviewed/2026-12-25",
      "Kept 3 weeks ago 📅 2026-11-25 #reviewed/2026-12-09",
      "Exactly two weeks overdue 📅 2026-12-16",
      "Someone else's @[[Ann Kim]] 📅 2026-11-01",
      "Parked 📅 2026-11-01 #parked",
    ]),
  ], ["Me Myself"]);
  assert.deepEqual(texts(sweepCandidates(items, TODAY)), [
    "Kept 3 weeks ago",
    "Started a month ago",
    "Overdue 3 weeks",
    "Exactly two weeks overdue",
  ]);
  const many = myItems([meeting("Big", "2026-11-01T09:00", Array.from({ length: 20 }, (_, i) => `Item ${i} 📅 2026-11-${String(i + 1).padStart(2, "0")}`))], []);
  assert.equal(sweepCandidates(many, TODAY).length, 15);
});

test("a sweep is kept for its week, replaced on the next Friday, and items leave it once changed", () => {
  const before = myItems([meeting("Sync", "2026-11-01T09:00", ["Stale 📅 2026-12-01", "Also stale 📅 2026-12-02", "Fresh"])], []);
  const friday = new Date(2027, 0, 1, 16, 0);
  const { sweep, changed } = currentSweep(null, before, friday);
  assert.equal(changed, true);
  assert.deepEqual(sweep, { friday: "2027-01-01", items: [{ path: "Meetings/Sync.md", text: "Stale 📅 2026-12-01" }, { path: "Meetings/Sync.md", text: "Also stale 📅 2026-12-02" }] });
  assert.equal(currentSweep(sweep, before, new Date(2027, 0, 5, 9, 0)).changed, false, "the same sweep until next Friday");
  assert.equal(currentSweep(sweep, before, new Date(2027, 0, 8, 15, 30)).changed, true);

  const after = myItems([meeting("Sync", "2026-11-01T09:00", ["Stale 📅 2026-12-01 #reviewed/2027-01-01", "Also stale 📅 2026-12-02", "Fresh"])], []);
  assert.deepEqual(texts(sweepLeft(sweep, after)), ["Also stale"]);
  assert.deepEqual(sweepLeft(null, after), []);
});

test("Keep tags the line #reviewed with today's date, replacing an older one, and the tag stays out of the item's wording", () => {
  assert.equal(withReviewed("- [ ] Send 📅 2026-12-01", TODAY), "- [ ] Send 📅 2026-12-01 #reviewed/2026-12-30");
  assert.equal(withReviewed("- [ ] Send #reviewed/2026-11-01 #parked", TODAY), "- [ ] Send #parked #reviewed/2026-12-30");
  const meta = parseTaskMeta("Send 📅 2026-12-01 #reviewed/2026-12-30");
  assert.deepEqual([meta.text, meta.reviewedOn], ["Send", "2026-12-30"]);
  assert.equal(withDueDate("- [ ] Send #reviewed/2026-12-30", "2027-01-08"), "- [ ] Send 📅 2027-01-08 #reviewed/2026-12-30");
});
