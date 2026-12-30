/**
 * @file myItems.ts
 * @description The user's own open items, as the Today panel's "Your items"
 * box and the All my items view show them: Key items (the Tasks plugin's
 * highest priority, 🔺) first, then by when they're due. Also the quick-add
 * shorthand and the edits a task line can get from an item's ⋯ menu
 * (priority, due date, owner), which change only that line's own markers.
 */

import type { App, TFile } from "obsidian";
import {
  daysBetween,
  editTaskLine,
  IN_PROGRESS_TAGS_RE,
  isMine,
  parseTaskMeta,
  PRIORITY_LABEL,
  priorityRank,
  type MeetingTasks,
  type Priority,
  type TaskMeta,
} from "./actionItems";
import type { ActionItem } from "./assistant";
import type { OpenTask } from "./noteCreator";
import { addDays } from "./tracker";
import { nextMonday } from "./wrapUp";

export interface MyItem {
  meeting: MeetingTasks;
  task: OpenTask;
  meta: TaskMeta;
}

export type Whose = "mine" | "others";

export { daysBetween, PRIORITY_LABEL };

export const isKey = (meta: TaskMeta) => meta.priority === "highest";

/** The In progress flag: an item tagged `#in-progress`, listed right after the Key items. */
export const IN_PROGRESS_LABEL = "▶️ In progress";
export const isInProgress = (meta: TaskMeta) => !!meta.inProgress;

/** The item's age reference: its created date, or the meeting's date. */
export const itemDate = (item: MyItem) => item.meta.created ?? item.meeting.start.slice(0, 10);

/**
 * Open, unparked items: the user's own (`mine`), or everyone else's
 * (`others`). Without names every item is the user's.
 */
export function myItems(meetings: MeetingTasks[], myNames: string[], whose: Whose = "mine"): MyItem[] {
  return meetings
    .flatMap((meeting) => meeting.tasks.map((task) => ({ meeting, task, meta: parseTaskMeta(task.text) })))
    .filter((i) => !i.meta.parked && (myNames.length === 0 ? whose === "mine" : isMine(i.meta, myNames) === (whose === "mine")));
}

const byDue = (a: MyItem, b: MyItem) =>
  (a.meta.due ?? "9999").localeCompare(b.meta.due ?? "9999") || priorityRank(a.meta.priority) - priorityRank(b.meta.priority);
const startedFirst = (a: MyItem, b: MyItem) => Number(isInProgress(b.meta)) - Number(isInProgress(a.meta)) || byDue(a, b);
const byPriorityNewest = (a: MyItem, b: MyItem) =>
  priorityRank(a.meta.priority) - priorityRank(b.meta.priority) || itemDate(b).localeCompare(itemDate(a));

export interface ItemCounts {
  open: number;
  key: number;
  inProgress: number;
  overdue: number;
  dueToday: number;
}

export function itemCounts(items: MyItem[], today: string): ItemCounts {
  return {
    open: items.length,
    key: items.filter((i) => isKey(i.meta)).length,
    inProgress: items.filter((i) => isInProgress(i.meta)).length,
    overdue: items.filter((i) => !!i.meta.due && i.meta.due < today).length,
    dueToday: items.filter((i) => i.meta.due === today).length,
  };
}

/**
 * What needs attention now, for the Today panel: overdue items (longest
 * overdue first), then those due today, then the other Key items, then
 * the other items in progress. At most
 * `size`; `more` is how many urgent ones didn't fit.
 */
export function urgentItems(items: MyItem[], today: string, size = 5): { shown: MyItem[]; more: number } {
  const overdue = items.filter((i) => !!i.meta.due && i.meta.due < today).sort(byDue);
  const dueToday = items.filter((i) => i.meta.due === today).sort(byDue);
  const key = items.filter((i) => isKey(i.meta) && !(i.meta.due && i.meta.due <= today)).sort(startedFirst);
  const started = items.filter((i) => isInProgress(i.meta) && !isKey(i.meta) && !(i.meta.due && i.meta.due <= today)).sort(byDue);
  const all = [...overdue, ...dueToday, ...key, ...started];
  return { shown: all.slice(0, size), more: Math.max(0, all.length - size) };
}

/**
 * The Key items (started ones first, then soonest due), then the other
 * items in progress (soonest due first), for the Today panel's Key setting.
 * At most `size`; `more` is how many didn't fit.
 */
export function keyItems(items: MyItem[], size = 5): { shown: MyItem[]; more: number } {
  const key = items.filter((i) => isKey(i.meta)).sort(startedFirst);
  const started = items.filter((i) => isInProgress(i.meta) && !isKey(i.meta)).sort(byDue);
  const all = [...key, ...started];
  return { shown: all.slice(0, size), more: Math.max(0, all.length - size) };
}

export interface ItemSection {
  label: string;
  items: MyItem[];
}

/**
 * The full list in sections, each item in one: Key, In progress, Overdue, Today, Next 7
 * days, Later, No date (by priority, newest first), then Someday. Empty
 * sections are left out.
 */
export function itemSections(items: MyItem[], today: string): ItemSection[] {
  const weekAhead = addDays(today, 7);
  const left = new Set(items);
  const take = (label: string, test: (i: MyItem) => boolean, sort: (a: MyItem, b: MyItem) => number): ItemSection => {
    const picked = [...left].filter(test).sort(sort);
    for (const i of picked) left.delete(i);
    return { label, items: picked };
  };
  return [
    take("⭐ Key", (i) => isKey(i.meta), startedFirst),
    take(IN_PROGRESS_LABEL, (i) => isInProgress(i.meta), byDue),
    take("Overdue", (i) => !!i.meta.due && i.meta.due < today, byDue),
    take("Today", (i) => i.meta.due === today, byDue),
    take("Next 7 days", (i) => !!i.meta.due && i.meta.due <= weekAhead, byDue),
    take("Later", (i) => !!i.meta.due && i.meta.priority !== "lowest", byDue),
    take("No date", (i) => i.meta.priority !== "lowest", byPriorityNewest),
    take("Someday", () => true, byPriorityNewest),
  ].filter((s) => s.items.length > 0);
}

/** Other people's items grouped by owner, alphabetically, soonest due first. */
export function ownerSections(items: MyItem[]): ItemSection[] {
  const groups = new Map<string, MyItem[]>();
  for (const item of items) {
    const owner = item.meta.owner ?? "No owner";
    groups.set(owner, [...(groups.get(owner) ?? []), item]);
  }
  return [...groups.keys()]
    .sort((a, b) => a.localeCompare(b))
    .map((label) => ({ label, items: groups.get(label)!.sort(byDue) }));
}

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const dayOfWeek = (date: string) => new Date(`${date}T12:00:00`).getDay();

/** A due date as a short phrase: "3 days late", "Today", "Tomorrow", "Wed" this week, else "Jan 15". */
export function dueLabel(due: string, today: string): string {
  const days = daysBetween(today, due);
  if (days < 0) return `${-days} day${days === -1 ? "" : "s"} late`;
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  const date = new Date(`${due}T12:00:00`);
  if (days < 7) return date.toLocaleDateString("en-US", { weekday: "short" });
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(due.slice(0, 4) !== today.slice(0, 4) ? { year: "numeric" } : {}) });
}

export interface ItemAge {
  /** Whole days since it was added (0 = today). */
  days: number;
  /** When it was added, YYYY-MM-DD. */
  added: string;
  /** "🆕 Added today", "🆕 Added yesterday", "🆕 Added Mon", then "Added Dec 12 · 18 days". */
  label: string;
}

/** Items added in the last this many days (today, yesterday, the day before) are flagged new. */
export const NEW_DAYS = 3;

/**
 * How long ago an item was added: its created date (`➕`), which AI replies
 * and the to-do box write, else its meeting's date. Undefined without either.
 */
export function itemAge(item: MyItem, today: string): ItemAge | undefined {
  const added = itemDate(item);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(added)) return undefined;
  const days = Math.max(0, daysBetween(added, today));
  const date = new Date(`${added}T12:00:00`);
  let label: string;
  if (days === 0) label = "🆕 Added today";
  else if (days === 1) label = "🆕 Added yesterday";
  else if (days < NEW_DAYS) label = `🆕 Added ${date.toLocaleDateString("en-US", { weekday: "short" })}`;
  else {
    const when = date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(added.slice(0, 4) !== today.slice(0, 4) ? { year: "numeric" } : {}) });
    const ago = days < 14 ? `${days} days` : days < 60 ? `${Math.floor(days / 7)} wks` : `${Math.floor(days / 30)} mo`;
    label = `Added ${when} · ${ago}`;
  }
  return { days, added, label };
}

/** How many items were added in the last {@link NEW_DAYS} days. */
export const newItemCount = (items: MyItem[], today: string) =>
  items.filter((i) => (itemAge(i, today)?.days ?? NEW_DAYS) < NEW_DAYS).length;

const PRIORITY_EMOJI: Record<Priority, string> = { highest: "🔺", high: "⏫", medium: "🔼", low: "🔽", lowest: "⏬" };

/** A quick-add priority as the to-do box writes it. */
export const TODO_PRIORITY: Record<Priority, NonNullable<ActionItem["priority"]>> = {
  highest: "Key",
  high: "High",
  medium: "Medium",
  low: "Low",
  lowest: "Someday",
};

const PRIORITY_WORDS: Record<string, Priority> = {
  key: "highest", k: "highest",
  high: "high", h: "high",
  medium: "medium", med: "medium", m: "medium",
  low: "low", l: "low",
  someday: "lowest",
};

function validDate(y: number, m: number, d: number): string | undefined {
  const date = new Date(y, m - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return undefined;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** A date word or number at the end of quick-add text, as YYYY-MM-DD. */
function dateWord(word: string, today: string): string | undefined {
  const w = word.toLowerCase();
  if (w === "today") return today;
  if (w === "tomorrow" || w === "tmrw") return addDays(today, 1);
  // "sun" and "sat" are also ordinary words, so only their full names count.
  const weekday = WEEKDAYS.findIndex((d) => w.length >= 3 && fullDay(d).startsWith(w) && (w.length > 3 || (d !== "sun" && d !== "sat")));
  if (weekday !== -1) return addDays(today, (weekday - dayOfWeek(today) + 7) % 7);
  let m = w.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  m = w.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/);
  if (m) {
    const year = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : +today.slice(0, 4);
    const date = validDate(year, +m[1], +m[2]);
    if (!date || m[3]) return date;
    return date < today ? validDate(year + 1, +m[1], +m[2]) : date;
  }
  return undefined;
}

function fullDay(abbr: string): string {
  return { sun: "sunday", mon: "monday", tue: "tuesday", wed: "wednesday", thu: "thursday", fri: "friday", sat: "saturday" }[abbr]!;
}

export interface QuickAdd {
  text: string;
  due?: string;
  priority?: Priority;
}

/**
 * Quick-add text: the to-do, then optionally at the very end a due date
 * (`today`, `tomorrow`, a weekday, `next week`, `1/15`, `2027-01-15`,
 * optionally after "by" or "due") and a priority (`!key`, `!high`,
 * `!medium`, `!low`, `!someday`), in either order. Only words at the end are
 * read, so "Plan Monday's offsite" keeps its Monday. Undefined for empty text.
 */
export function parseQuickAdd(input: string, today: string): QuickAdd | undefined {
  const words = input.trim().split(/\s+/).filter(Boolean);
  let due: string | undefined;
  let priority: Priority | undefined;
  while (words.length > 1) {
    const last = words[words.length - 1];
    const level = last.startsWith("!") ? PRIORITY_WORDS[last.slice(1).toLowerCase()] : last === "⭐" ? "highest" : undefined;
    if (level && !priority) {
      priority = level;
      words.pop();
      continue;
    }
    if (!due && last.toLowerCase() === "week" && words[words.length - 2].toLowerCase() === "next" && words.length > 2) {
      due = nextMonday(today);
      words.splice(-2);
    } else {
      const date = due ? undefined : dateWord(last, today);
      if (!date) break;
      due = date;
      words.pop();
    }
    if (words.length > 1 && /^(by|due)$/i.test(words[words.length - 1])) words.pop();
  }
  const text = words.join(" ");
  if (!text) return undefined;
  return { text, ...(due ? { due } : {}), ...(priority ? { priority } : {}) };
}

const PRIORITY_MARKS_RE = /\s*(?:[🔺⏫🔼🔽⏬]\uFE0F?|\(priority:\s*\w+\))/giu;
const FIELD_RE = /\s(?=➕|📅|⏳|🛫|\[due::)/u;
const TRAILING_TAGS_RE = /(?:\s+#(?!\d+\b)[\w/-]+)+\s*$/u;

/** Put `mark` before the line's Tasks fields (created, due, …), or before trailing tags, or at the end. */
function insertBeforeFields(line: string, mark: string, fieldRe: RegExp = FIELD_RE): string {
  const field = line.search(fieldRe);
  if (field !== -1) return `${line.slice(0, field)} ${mark}${line.slice(field)}`;
  const tags = line.match(TRAILING_TAGS_RE);
  if (tags && tags.index !== undefined && line.slice(0, tags.index).trim().replace(/^\s*[-*+] \[.\]/, "").trim()) {
    return `${line.slice(0, tags.index)} ${mark}${line.slice(tags.index)}`;
  }
  return `${line.replace(/\s+$/, "")} ${mark}`;
}

/** A task line with its priority set to `priority`, or none. */
export function withPriority(line: string, priority?: Priority): string {
  const bare = line.replace(PRIORITY_MARKS_RE, "");
  return priority ? insertBeforeFields(bare, PRIORITY_EMOJI[priority]) : bare;
}

/**
 * A task line flagged In progress since `today` (tagged
 * `#in-progress/YYYY-MM-DD` at its end, to count the days), or not. A line
 * already in progress keeps its date.
 */
export function withInProgress(line: string, on: boolean, today: string): string {
  if (on && parseTaskMeta(line).inProgress) return line;
  const bare = line.replace(IN_PROGRESS_TAGS_RE, "").replace(/\s+$/, "");
  return on ? `${bare} #in-progress/${today}` : bare;
}

/** A task line without its due date. */
export function withoutDueDate(line: string): string {
  return line.replace(/\s*(?:📅\s*\d{4}-\d{2}-\d{2}|\[due::\s*\d{4}-\d{2}-\d{2}\s*\])/u, "");
}

const OWNER_TOKEN = String.raw`(?:@\[\[[^\]]+\]\]|@[\p{L}\p{N}_.-]+|\(owner:\s*[^)]*\))`;
/** The owners written at the end of a task's wording, as the plugin and AI replies put them. */
const TRAILING_OWNERS_RE = new RegExp(String.raw`(?:\s+${OWNER_TOKEN})+$`, "u");
const FIELDS_START_RE = /\s(?=[🔺⏫🔼🔽⏬]|\(priority:|➕|📅|⏳|🛫|✅|\[due::)/u;

/**
 * A task line owned by `owner` (written `@[[owner]]`), or by no one. Only
 * the owners right after the wording are replaced; @mentions inside the
 * sentence, links and the line's indentation are left as they are.
 */
export function withOwner(line: string, owner?: string): string {
  const fields = line.search(FIELDS_START_RE);
  let end = fields === -1 ? line.length : fields;
  if (fields === -1) {
    const tags = line.match(TRAILING_TAGS_RE);
    if (tags?.index !== undefined) end = tags.index;
  }
  const head = line.slice(0, end).replace(/\s+$/, "");
  const tail = line.slice(end).replace(/^\s+/, "");
  const wording = head.replace(TRAILING_OWNERS_RE, "");
  const mark = owner?.trim() ? ` @[[${owner.trim()}]]` : "";
  return `${wording}${mark}${tail ? ` ${tail}` : ""}`;
}

/**
 * Change an open task's line with `edit`. The task is looked up by text if
 * its line moved since it was listed. Returns false if it is no longer open.
 */
export function editTask(app: App, file: TFile, task: OpenTask, edit: (line: string) => string): Promise<boolean> {
  return editTaskLine(app, file, task, edit);
}
