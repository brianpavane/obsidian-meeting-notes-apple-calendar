/**
 * @file openItems.ts
 * @description Open Items.md: every open action item as plain text, for an
 * assistant such as Gemini to read on a schedule and email a summary. It is
 * written next to the Daily Briefing, always under the same name, and
 * rewritten whenever the items change.
 */

import { inProgressNote, isMine, priorityRank } from "./actionItems";
import { daysBetween, dueLabel, PRIORITY_LABEL } from "./myItems";
import { addDays, type Item, type TrackerMeeting } from "./tracker";

export const OPEN_ITEMS_FILENAME = "Open Items.md";

const STAMP_RE = /^\*Written by Obsidian[^\n]*\*$/m;

/** The file's text without its time stamp, to tell whether anything else changed. */
export const withoutStamp = (text: string) => text.replace(STAMP_RE, "");

const age = (i: Item, today: string) => {
  const from = i.meta.created ?? i.meeting.date;
  return from ? daysBetween(from, today) : undefined;
};

function line(i: Item, today: string, owner: boolean, done = false): string {
  const days = age(i, today);
  const from = i.meeting.date ? `${i.meeting.title} (${i.meeting.date})` : i.meeting.title;
  return `- ${[
    i.meta.text,
    owner && i.meta.owners.length > 0 ? `owner: ${i.meta.owners.join(", ")}` : "",
    i.meta.due && !done ? `due ${i.meta.due}${i.meta.due < today ? ` (${dueLabel(i.meta.due, today)})` : ""}` : "",
    i.meta.priority && i.meta.priority !== "highest" ? `${PRIORITY_LABEL[i.meta.priority]} priority` : "",
    i.meta.inProgress && !done ? inProgressNote(i.meta, today) : "",
    `from ${from}`,
    i.meeting.account ?? "",
    done ? `done ${i.meta.doneOn}` : days !== undefined && days >= 0 ? `${days} day${days === 1 ? "" : "s"} old${days <= 7 ? " (new)" : ""}` : "",
  ].filter(Boolean).join(" · ")}`;
}

const byDue = (a: Item, b: Item) =>
  (a.meta.due ?? "9999").localeCompare(b.meta.due ?? "9999") || priorityRank(a.meta.priority) - priorityRank(b.meta.priority);

/**
 * The file's text. `meetings` includes My To-Dos (shaped like a meeting).
 * Each of the user's items is listed once: Key, In progress, Overdue, Due in the next 7
 * days, Due later, No due date (oldest first); then what others owe, by
 * person, and what was done in the last 7 days. Parked and Someday items
 * are only counted.
 */
export function openItemsText(meetings: TrackerMeeting[], myNames: string[], today: string, updated: string): string {
  const open: Item[] = meetings.flatMap((meeting) => meeting.openItems.map((meta) => ({ meta, meeting })));
  const active = open.filter((i) => !i.meta.parked);
  const mineAll = active.filter((i) => myNames.length === 0 || isMine(i.meta, myNames));
  const mine = mineAll.filter((i) => i.meta.priority !== "lowest");
  const others = myNames.length === 0 ? [] : active.filter((i) => !isMine(i.meta, myNames));
  const weekAgo = addDays(today, -7);
  const weekAhead = addDays(today, 7);
  const done = meetings.flatMap((meeting) => meeting.doneItems.filter((meta) => meta.doneOn && meta.doneOn >= weekAgo).map((meta) => ({ meta, meeting })));

  const left = new Set(mine);
  const take = (test: (i: Item) => boolean, sort: (a: Item, b: Item) => number = byDue) => {
    const picked = [...left].filter(test).sort(sort);
    for (const i of picked) left.delete(i);
    return picked;
  };
  const key = take((i) => i.meta.priority === "highest", (a, b) => Number(!!b.meta.inProgress) - Number(!!a.meta.inProgress) || byDue(a, b));
  const started = take((i) => !!i.meta.inProgress);
  const overdue = take((i) => !!i.meta.due && i.meta.due < today);
  const soon = take((i) => !!i.meta.due && i.meta.due <= weekAhead);
  const later = take((i) => !!i.meta.due);
  const undated = take(() => true, (a, b) => (a.meta.created ?? a.meeting.date).localeCompare(b.meta.created ?? b.meeting.date));

  const section = (title: string, items: Item[], done = false) =>
    [`## ${title} (${items.length})`, "", ...(items.length > 0 ? items.map((i) => line(i, today, false, done)) : ["None."]), ""];

  const byOwner = new Map<string, Item[]>();
  for (const i of others) {
    const who = i.meta.owners.join(", ") || "No owner";
    byOwner.set(who, [...(byOwner.get(who) ?? []), i]);
  }
  const waiting = [...byOwner.keys()].sort((a, b) => a.localeCompare(b)).flatMap((who) => [
    `### ${who} (${byOwner.get(who)!.length})`,
    "",
    ...byOwner.get(who)!.sort(byDue).map((i) => line(i, today, false)),
    "",
  ]);

  return [
    "# Open Items",
    "",
    `*Written by Obsidian (Meeting Notes for Apple Calendar) on ${updated}. Rewritten whenever action items change.*`,
    "",
    "Every open action item from my meeting notes and to-do list. Items are mine unless listed under Waiting on others. ⭐ Key items are the ones I've marked most important; ▶️ In progress items are ones I've started.",
    "",
    "## At a glance",
    "",
    `- Mine, open: ${mine.length}`,
    `- ⭐ Key: ${key.length}`,
    `- ▶️ In progress: ${started.length}`,
    `- Overdue: ${mine.filter((i) => i.meta.due && i.meta.due < today).length}`,
    `- Due in the next 7 days: ${mine.filter((i) => i.meta.due && i.meta.due >= today && i.meta.due <= weekAhead).length}`,
    `- No due date: ${undated.length}`,
    `- Waiting on others: ${others.length}`,
    `- Someday (not listed): ${mineAll.length - mine.length}`,
    `- Parked (not listed): ${open.length - active.length}`,
    `- Done in the last 7 days: ${done.length}`,
    "",
    ...section("⭐ Key", key),
    ...section("▶️ In progress", started),
    ...section("Overdue", overdue),
    ...section("Due in the next 7 days", soon),
    ...section("Due later", later),
    ...section("No due date (oldest first)", undated),
    `## Waiting on others (${others.length})`,
    "",
    ...(waiting.length > 0 ? waiting : ["None.", ""]),
    ...section("Done in the last 7 days", done.sort((a, b) => (b.meta.doneOn ?? "").localeCompare(a.meta.doneOn ?? "")), true),
  ].join("\n").replace(/\n+$/, "\n");
}
