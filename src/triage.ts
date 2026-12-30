/**
 * @file triage.ts
 * @description Getting through the list: "To sort" holds the user's new
 * items until they're given a priority, flagged In progress or assigned to
 * someone else; the weekly sweep, from Friday at 3 PM, asks about up to 15
 * items gone stale (overdue two weeks or more, or in progress two weeks or
 * more), oldest first. Keeping one tags it `#reviewed/YYYY-MM-DD`, which
 * keeps it out of sweeps for two weeks.
 */

import { addDays } from "./tracker";
import { isInProgress, itemDate, type MyItem } from "./myItems";
import { REVIEWED_TAGS_RE } from "./actionItems";

/** Items stale this many days or more are swept, and a kept one is skipped for as long. */
export const STALE_DAYS = 14;
export const SWEEP_SIZE = 15;
/** The sweep starts at this hour on Fridays. */
export const SWEEP_HOUR = 15;

/** The weekly sweep: the Friday it started and the items it asked about, by note path and task text. */
export interface SweepState {
  friday: string;
  items: Array<{ path: string; text: string }>;
}

/**
 * Whether one of the user's items still needs sorting: added on or after
 * `since`, with no priority, not in progress. (Assigning it to someone else
 * takes it off the user's list, so that sorts it too.)
 */
export function needsSorting(item: MyItem, since: string): boolean {
  return !item.meta.priority && !isInProgress(item.meta) && itemDate(item) >= since;
}

/** The user's items still to sort, newest first. */
export function toSort(items: MyItem[], since: string): MyItem[] {
  return items.filter((i) => needsSorting(i, since)).sort((a, b) => itemDate(b).localeCompare(itemDate(a)));
}

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The Friday of the latest sweep that has started by `now` (Fridays at {@link SWEEP_HOUR}:00), as YYYY-MM-DD. */
export function sweepFriday(now: Date): string {
  const back = (now.getDay() - 5 + 7) % 7;
  const friday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, SWEEP_HOUR);
  if (friday > now) friday.setDate(friday.getDate() - 7);
  return ymd(friday);
}

/** Since when an item has been stale: its due date if overdue two weeks or more, or its In progress date if started two weeks or more ago. */
function staleSince(item: MyItem, today: string): string | undefined {
  const cutoff = addDays(today, -STALE_DAYS);
  const dates = [
    item.meta.due && item.meta.due <= cutoff ? item.meta.due : undefined,
    item.meta.startedOn && item.meta.startedOn <= cutoff ? item.meta.startedOn : undefined,
  ].filter((d): d is string => !!d);
  return dates.sort()[0];
}

/** Up to {@link SWEEP_SIZE} stale items of the user's not kept in the last two weeks, stale longest first. */
export function sweepCandidates(items: MyItem[], today: string): MyItem[] {
  const keptSince = addDays(today, -STALE_DAYS);
  return items
    .map((item) => ({ item, since: staleSince(item, today) }))
    .filter((c): c is { item: MyItem; since: string } => !!c.since && !(c.item.meta.reviewedOn && c.item.meta.reviewedOn > keptSince))
    .sort((a, b) => a.since.localeCompare(b.since) || itemDate(a.item).localeCompare(itemDate(b.item)))
    .slice(0, SWEEP_SIZE)
    .map((c) => c.item);
}

/**
 * The sweep for `now`: the stored one if it's this week's, else a new one
 * from the user's items. `changed` says whether it needs saving.
 */
export function currentSweep(stored: SweepState | null, items: MyItem[], now: Date): { sweep: SweepState; changed: boolean } {
  const friday = sweepFriday(now);
  if (stored?.friday === friday) return { sweep: stored, changed: false };
  const picked = sweepCandidates(items, ymd(now));
  return { sweep: { friday, items: picked.map((i) => ({ path: i.meeting.file.path, text: i.task.text })) }, changed: true };
}

/**
 * The sweep's items still to review: those still open and unchanged. Any
 * change to an item (kept, re-dated, parked, done) takes it off.
 */
export function sweepLeft(sweep: SweepState | null, items: MyItem[]): MyItem[] {
  if (!sweep) return [];
  return sweep.items
    .map((s) => items.find((i) => i.meeting.file.path === s.path && i.task.text === s.text))
    .filter((i): i is MyItem => !!i);
}

/** A task line kept in a weekly sweep on `today` (tagged `#reviewed/YYYY-MM-DD` at its end, replacing an older one). */
export function withReviewed(line: string, today: string): string {
  return `${line.replace(REVIEWED_TAGS_RE, "").replace(/\s+$/, "")} #reviewed/${today}`;
}
