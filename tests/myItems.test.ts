import test from "node:test";
import assert from "node:assert/strict";
import { cancelTask, completeTask, inProgressNote, parkTask, parseTaskMeta, rescheduleTask, type MeetingTasks } from "../src/actionItems";
import {
  dueLabel,
  editTask,
  itemCounts,
  itemAge,
  itemSections,
  keyItems,
  newItemCount,
  myItems,
  ownerSections,
  parseQuickAdd,
  urgentItems,
  withInProgress,
  withOwner,
  withoutDueDate,
  withPriority,
} from "../src/myItems";
import { todoLine } from "../src/todos";
import { TFile } from "./support/obsidianStub";
import { createMemoryApp } from "./support/testHelpers";

// 2026-12-28 is a Monday.
const TODAY = "2026-12-28";

const meeting = (title: string, start: string, tasks: string[]): MeetingTasks => ({
  file: new TFile(`Meetings/${title}.md`) as never,
  title,
  start,
  tasks: tasks.map((text, line) => ({ line, text })),
});

const meetings = [
  meeting("Weekly Sync", "2026-12-21T09:00", [
    "Send pricing 🔺 📅 2026-12-30",
    "Reply to John on contract 📅 2026-12-26",
    "Update the deck 📅 2026-12-28",
    "Look into vendors ⏬",
    "Plan offsite ⏫ ➕ 2026-12-01",
    "Write notes 🔼 ➕ 2026-12-20",
    "Book venue 📅 2027-02-01",
    "Old parked thing #parked",
    "Confirm budget @[[Bob Lee]] 📅 2026-12-29",
    "Order laptops @[[Ann Kim]]",
  ]),
];
const texts = (items: { meta: { text: string } }[]) => items.map((i) => i.meta.text);

test("myItems keeps the user's unparked items, or other people's", () => {
  assert.deepEqual(texts(myItems(meetings, ["Me Myself"], "others")), ["Confirm budget @[[Bob Lee]]", "Order laptops @[[Ann Kim]]"]);
  const mine = myItems(meetings, ["Me Myself"]);
  assert.equal(mine.length, 7);
  assert.ok(!texts(mine).some((t) => t.includes("parked")));
  assert.equal(myItems(meetings, [], "mine").length, 9, "without names every unparked item is the user's");
  assert.deepEqual(myItems(meetings, [], "others"), []);
});

test("urgentItems puts overdue first, then due today, then Key; itemCounts counts them", () => {
  const mine = myItems(meetings, ["Me Myself"]);
  const { shown, more } = urgentItems(mine, TODAY);
  assert.deepEqual(texts(shown), ["Reply to John on contract", "Update the deck", "Send pricing"]);
  assert.equal(more, 0);
  assert.deepEqual(urgentItems(mine, TODAY, 2).more, 1);
  assert.deepEqual(itemCounts(mine, TODAY), { open: 7, key: 1, inProgress: 0, overdue: 1, dueToday: 1 });
});

test("itemSections lists each item once: Key, Overdue, Today, Next 7 days, Later, No date, Someday", () => {
  const sections = itemSections(myItems(meetings, ["Me Myself"]), TODAY);
  assert.deepEqual(sections.map((s) => [s.label, texts(s.items)]), [
    ["⭐ Key", ["Send pricing"]],
    ["Overdue", ["Reply to John on contract"]],
    ["Today", ["Update the deck"]],
    ["Later", ["Book venue"]],
    ["No date", ["Plan offsite", "Write notes"]],
    ["Someday", ["Look into vendors"]],
  ]);
});

test("In progress items come right after Key: their own section, the Today box and the count", () => {
  const started = [
    meeting("Weekly Sync", "2026-12-21T09:00", [
      "Send pricing 🔺 📅 2026-12-30",
      "Call the lawyer 🔺 📅 2027-01-05 #in-progress/2026-12-20",
      "Draft the plan ⏫ #in-progress",
      "Review contract 📅 2026-12-26 #in-progress",
      "Book venue 📅 2027-02-01",
    ]),
  ];
  const mine = myItems(started, []);
  assert.deepEqual(itemSections(mine, TODAY).map((s) => [s.label, texts(s.items)]), [
    ["⭐ Key", ["Call the lawyer", "Send pricing"]],
    ["▶️ In progress", ["Review contract", "Draft the plan"]],
    ["Later", ["Book venue"]],
  ]);
  assert.deepEqual(texts(urgentItems(mine, TODAY).shown), ["Review contract", "Call the lawyer", "Send pricing", "Draft the plan"]);
  assert.equal(itemCounts(mine, TODAY).inProgress, 3);
  assert.equal(parseTaskMeta("Draft the plan #in-progress #from-email").text, "Draft the plan #from-email");
});

test("keyItems lists Key items (started first), then the other items in progress, and nothing else", () => {
  const list = myItems([
    meeting("Weekly Sync", "2026-12-21T09:00", [
      "Reply to John 📅 2026-12-26",
      "Send pricing 🔺 📅 2026-12-30",
      "Call the lawyer 🔺 📅 2027-01-05 #in-progress/2026-12-20",
      "Draft the plan ⏫ #in-progress",
      "Review contract 📅 2027-01-02 #in-progress",
    ]),
  ], []);
  assert.deepEqual(texts(keyItems(list).shown), ["Call the lawyer", "Send pricing", "Review contract", "Draft the plan"]);
  assert.deepEqual(keyItems(list, 3).more, 1);
  assert.deepEqual(keyItems(myItems(meetings, ["Me Myself"])).shown.map((i) => i.meta.text), ["Send pricing"]);
});

test("itemAge says when an item was added, flagging the last three days as new", () => {
  const ages = myItems([
    meeting("Weekly Sync", "2026-12-14T09:00", [
      "Today's ➕ 2026-12-28",
      "Yesterday's ➕ 2026-12-27",
      "Saturday's ➕ 2026-12-26",
      "Last week's ➕ 2026-12-21",
      "From the meeting",
      "Old ➕ 2026-11-20",
      "Older ➕ 2026-09-01",
      "Last year's ➕ 2025-12-01",
    ]),
  ], []).map((i) => itemAge(i, TODAY)?.label);
  assert.deepEqual(ages, [
    "🆕 Added today",
    "🆕 Added yesterday",
    "🆕 Added Sat",
    "Added Dec 21 · 7 days",
    "Added Dec 14 · 2 wks",
    "Added Nov 20 · 5 wks",
    "Added Sep 1 · 3 mo",
    "Added Dec 1, 2025 · 13 mo",
  ]);
  const todo = { meeting: meeting("My To-Dos", "", []), task: { line: 0, text: "No date" }, meta: parseTaskMeta("No date") };
  assert.equal(itemAge(todo, TODAY), undefined, "a to-do with no created date has no age");
  assert.equal(newItemCount(myItems([meeting("A", "2026-12-01T09:00", ["One ➕ 2026-12-28", "Two ➕ 2026-12-26", "Three ➕ 2026-12-25"])], []), TODAY), 2);
});

test("an In progress tag can carry its start date, and the days are counted from it", () => {
  const meta = parseTaskMeta("Draft the plan 📅 2027-01-05 #in-progress/2026-12-16");
  assert.deepEqual([meta.text, meta.inProgress, meta.startedOn, meta.due], ["Draft the plan", true, "2026-12-16", "2027-01-05"]);
  assert.equal(inProgressNote(meta, TODAY), "in progress 12 days");
  assert.equal(inProgressNote(parseTaskMeta("A #in-progress/2026-12-27"), TODAY), "in progress 1 day");
  assert.equal(inProgressNote(parseTaskMeta("A #in-progress/2026-12-28"), TODAY), "in progress since today");
  assert.equal(inProgressNote(parseTaskMeta("A #in-progress"), TODAY), "in progress");
  assert.equal(parseTaskMeta("A #in-progress/later").inProgress, undefined, "only a date can follow the tag");
});

test("withInProgress tags the line at its end with today's date, or removes the tag, keeping the rest", () => {
  assert.equal(withInProgress("- [ ] Draft ⏫ 📅 2026-12-30", true, TODAY), "- [ ] Draft ⏫ 📅 2026-12-30 #in-progress/2026-12-28");
  assert.equal(withInProgress("  - [ ] Draft #in-progress/2026-12-01 #parked", false, TODAY), "  - [ ] Draft #parked");
  assert.equal(withInProgress("- [ ] Draft #in-progress", false, TODAY), "- [ ] Draft");
  assert.equal(withInProgress("- [ ] Draft #in-progress/2026-12-01", true, TODAY), "- [ ] Draft #in-progress/2026-12-01", "keeps its start date");
  assert.equal(withInProgress("- [ ] Draft #in-progress-ish", false, TODAY), "- [ ] Draft #in-progress-ish");
});

test("ticking off or dropping an item removes its In progress tag", async () => {
  const app = createMemoryApp([{ path: "A.md", content: "- [ ] Draft 📅 2026-12-30 #in-progress/2026-12-20\n- [ ] Call #in-progress #parked\n" }]);
  const file = app.files.get("A.md") as TFile;
  await completeTask(app as never, file as never, { line: 0, text: "Draft 📅 2026-12-30 #in-progress/2026-12-20" }, TODAY);
  await cancelTask(app as never, file as never, { line: 1, text: "Call #in-progress #parked" }, TODAY);
  assert.equal(file.content, "- [x] Draft 📅 2026-12-30 ✅ 2026-12-28\n- [-] Call #parked ❌ 2026-12-28\n");
});

test("ticking off, dropping, parking and rescheduling keep a Windows line ending", async () => {
  const app = createMemoryApp([{ path: "B.md", content: "- [ ] One\r\n- [ ] Two\r\n- [ ] Three\r\n- [ ] Four\r\n" }]);
  const file = app.files.get("B.md") as TFile;
  await completeTask(app as never, file as never, { line: 0, text: "One" }, TODAY);
  await cancelTask(app as never, file as never, { line: 1, text: "Two" }, TODAY);
  await parkTask(app as never, file as never, { line: 2, text: "Three" }, true);
  await rescheduleTask(app as never, file as never, { line: 3, text: "Four" }, "2027-01-04");
  assert.equal(file.content, "- [x] One ✅ 2026-12-28\r\n- [-] Two ❌ 2026-12-28\r\n- [ ] Three #parked\r\n- [ ] Four 📅 2027-01-04\r\n");
});

test("ownerSections groups other people's items by owner", () => {
  const sections = ownerSections(myItems(meetings, ["Me Myself"], "others"));
  assert.deepEqual(sections.map((s) => s.label), ["Ann Kim", "Bob Lee"]);
});

test("dueLabel says how late, today, tomorrow, the weekday this week, else the date", () => {
  assert.equal(dueLabel("2026-12-27", TODAY), "1 day late");
  assert.equal(dueLabel("2026-12-20", TODAY), "8 days late");
  assert.equal(dueLabel(TODAY, TODAY), "Today");
  assert.equal(dueLabel("2026-12-29", TODAY), "Tomorrow");
  assert.equal(dueLabel("2026-12-31", TODAY), "Thu");
  assert.equal(dueLabel("2027-01-15", TODAY), "Jan 15, 2027");
  assert.equal(dueLabel("2026-12-30", "2026-12-01"), "Dec 30");
});

test("parseQuickAdd reads a date and a priority from the end of the text", () => {
  assert.deepEqual(parseQuickAdd("Call Bob re contract fri !key", TODAY), { text: "Call Bob re contract", due: "2027-01-01", priority: "highest" });
  assert.deepEqual(parseQuickAdd("Call Bob !high tomorrow", TODAY), { text: "Call Bob", due: "2026-12-29", priority: "high" });
  assert.deepEqual(parseQuickAdd("Send deck by wednesday", TODAY), { text: "Send deck", due: "2026-12-30" });
  assert.deepEqual(parseQuickAdd("Send deck mon", TODAY), { text: "Send deck", due: TODAY }, "a weekday is its next one, today included");
  assert.deepEqual(parseQuickAdd("Renew badge next week", TODAY), { text: "Renew badge", due: "2027-01-04" });
  assert.deepEqual(parseQuickAdd("Taxes 1/15", TODAY), { text: "Taxes", due: "2027-01-15" }, "a past month/day is next year's");
  assert.deepEqual(parseQuickAdd("Taxes 12/30", TODAY), { text: "Taxes", due: "2026-12-30" });
  assert.deepEqual(parseQuickAdd("Taxes due 2027-04-15 !low", TODAY), { text: "Taxes", due: "2027-04-15", priority: "low" });
});

test("parseQuickAdd leaves words that aren't at the end, and text that is only a date", () => {
  assert.deepEqual(parseQuickAdd("Plan Monday offsite", TODAY), { text: "Plan Monday offsite" });
  assert.deepEqual(parseQuickAdd("Order fries", TODAY), { text: "Order fries" });
  assert.deepEqual(parseQuickAdd("tomorrow", TODAY), { text: "tomorrow" });
  assert.deepEqual(parseQuickAdd("Taxes 2/30", TODAY), { text: "Taxes 2/30" }, "an impossible date stays text");
  assert.deepEqual(parseQuickAdd("Call Tom", TODAY), { text: "Call Tom" });
  assert.deepEqual(parseQuickAdd("Ping Tod", TODAY), { text: "Ping Tod" });
  assert.deepEqual(parseQuickAdd("Read the Sun", TODAY), { text: "Read the Sun" });
  assert.deepEqual(parseQuickAdd("Weekend chores sat", TODAY), { text: "Weekend chores sat" });
  assert.deepEqual(parseQuickAdd("Weekend chores saturday", TODAY), { text: "Weekend chores", due: "2027-01-02" });
  assert.deepEqual(parseQuickAdd("Turn the lights on today", TODAY), { text: "Turn the lights on", due: TODAY });
  assert.deepEqual(parseQuickAdd("Meet tomorrow fri", TODAY), { text: "Meet tomorrow", due: "2027-01-01" }, "only one date is read");
  assert.equal(parseQuickAdd("   ", TODAY), undefined);
});

test("a quick-add Key to-do is written with the highest priority and reads back as Key", () => {
  const line = todoLine({ text: "Call Bob", priority: "Key", due: "2027-01-01" }, TODAY);
  assert.equal(line, "- [ ] Call Bob 🔺 ➕ 2026-12-28 📅 2027-01-01");
  assert.equal(parseTaskMeta(line.slice(6)).priority, "highest");
});

test("withPriority swaps the priority mark, before the Tasks fields and trailing tags", () => {
  assert.equal(withPriority("- [ ] Send pricing ⏫ ➕ 2026-12-01 📅 2026-12-30", "highest"), "- [ ] Send pricing 🔺 ➕ 2026-12-01 📅 2026-12-30");
  assert.equal(withPriority("- [ ] Send pricing 📅 2026-12-30", "low"), "- [ ] Send pricing 🔽 📅 2026-12-30");
  assert.equal(withPriority("- [ ] Send pricing #from-email", "high"), "- [ ] Send pricing ⏫ #from-email");
  assert.equal(withPriority("- [ ] Send pricing", "medium"), "- [ ] Send pricing 🔼");
  assert.equal(withPriority("- [ ] Send pricing (priority: high) 📅 2026-12-30", undefined), "- [ ] Send pricing 📅 2026-12-30");
  assert.equal(withPriority("  - [ ] #tag-only task", "high"), "  - [ ] #tag-only task ⏫");
  assert.equal(withPriority("- [ ] Fix issue #123", "highest"), "- [ ] Fix issue #123 🔺", "an issue number isn't a tag");
});

test("withoutDueDate removes either date format", () => {
  assert.equal(withoutDueDate("- [ ] Send ⏫ 📅 2026-12-30 #parked"), "- [ ] Send ⏫ #parked");
  assert.equal(withoutDueDate("- [ ] Send [due:: 2026-12-30]"), "- [ ] Send");
});

test("withOwner replaces the owners after the wording, or removes them, leaving the rest of the line alone", () => {
  assert.equal(withOwner("- [ ] Confirm budget @[[Bob Lee]] ⏫ 📅 2026-12-29", "Ann Kim"), "- [ ] Confirm budget @[[Ann Kim]] ⏫ 📅 2026-12-29");
  assert.equal(withOwner("- [ ] Confirm budget @Bob (owner: Finance) 📅 2026-12-29", "Me Myself"), "- [ ] Confirm budget @[[Me Myself]] 📅 2026-12-29");
  assert.equal(withOwner("- [ ] Email bob@example.com the deck", "Ann Kim"), "- [ ] Email bob@example.com the deck @[[Ann Kim]]");
  assert.equal(withOwner("- [ ] Confirm budget @[[Bob Lee]]"), "- [ ] Confirm budget");
  assert.equal(withOwner("- [ ] Send deck @[[Bob Lee]] #from-email", "Ann Kim"), "- [ ] Send deck @[[Ann Kim]] #from-email");
  assert.equal(parseTaskMeta(withOwner("- [ ] Plan @Bob 📅 2026-12-29", "Ann Kim").slice(6)).owners.join(), "Ann Kim");
});

test("withOwner keeps indentation, mentions in the sentence, links and code as they were", () => {
  assert.equal(withOwner("    - [ ] Nested child task @Bob", "Jane Roe"), "    - [ ] Nested child task @[[Jane Roe]]");
  assert.equal(withOwner("- [ ] Ask @Bob about the @Alice proposal", "Jane Roe"), "- [ ] Ask @Bob about the @Alice proposal @[[Jane Roe]]");
  assert.equal(withOwner("- [ ] Review [[Meeting with @Bob]] notes", "Jane Roe"), "- [ ] Review [[Meeting with @Bob]] notes @[[Jane Roe]]");
  assert.equal(withOwner("- [ ] Read [ping @team](https://x.com/@team) doc", "Jane Roe"), "- [ ] Read [ping @team](https://x.com/@team) doc @[[Jane Roe]]");
  assert.equal(withOwner("- [ ] Run `a  b` now", "Jane Roe"), "- [ ] Run `a  b` now @[[Jane Roe]]");
});

test("editTask changes the task's own line, finding it by text if it moved, and nothing else", async () => {
  const content = "# Notes\n\n- [ ] Send pricing 📅 2026-12-30\n- [ ] Other ⏫\n";
  const app = createMemoryApp([{ path: "Meetings/A.md", content }]);
  const file = app.files.get("Meetings/A.md") as TFile;
  const moved = { line: 0, text: "Send pricing 📅 2026-12-30" };
  assert.equal(await editTask(app as never, file as never, moved, (l) => withPriority(l, "highest")), true);
  assert.equal(file.content, "# Notes\n\n- [ ] Send pricing 🔺 📅 2026-12-30\n- [ ] Other ⏫\n");
  assert.equal(await editTask(app as never, file as never, { line: 2, text: "Gone" }, (l) => l + "!"), false);
  const crlf = createMemoryApp([{ path: "B.md", content: "- [ ] Task\r\n- [ ] Next\r\n" }]);
  const b = crlf.files.get("B.md") as TFile;
  await editTask(crlf as never, b as never, { line: 0, text: "Task" }, (l) => withPriority(l, "high"));
  assert.equal(b.content, "- [ ] Task ⏫\r\n- [ ] Next\r\n", "a Windows line ending is kept");
  assert.equal(file.content, "# Notes\n\n- [ ] Send pricing 🔺 📅 2026-12-30\n- [ ] Other ⏫\n");
});
