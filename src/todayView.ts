/**
 * @file todayView.ts
 * @description The "Today's meetings" sidebar view: every timed meeting on
 * one day's calendar (today by default; arrows step a day back or ahead),
 * with a link to its note (or why it has none) and buttons to open (or
 * create) its note and to join. Above the meetings, the "Your items" box
 * shows what needs attention (overdue, due today, Key), a quick-add box and
 * a button to the full list; each meeting says how many items are open with
 * its people.
 */

import { App, debounce, ItemView, Modal, Setting, setIcon, TFile, WorkspaceLeaf } from "obsidian";
import type { CalendarEvent } from "./calendarApi";
import { joinUrl } from "./noteCreator";
import { itemCounts, keyItems, myItems, urgentItems, type MyItem } from "./myItems";
import { toSort } from "./triage";
import { renderItemRow, renderQuickAdd, type ItemsHost, type QuickAddState } from "./myItemsView";

export const TODAY_VIEW = "calendar-notes-today";

const RELOAD_MS = 5 * 60_000;
const TICK_MS = 60_000;

export type MeetingState = "done" | "now" | "upcoming";

export interface TodayRow {
  event: CalendarEvent;
  start: Date;
  end: Date;
  state: MeetingState;
}

/** Midnight at the start of the day `offset` days from `now`'s day. */
export function dayStart(now: Date, offset = 0): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
}

/** The day's timed, non-cancelled meetings in start order, marked done / now / upcoming. */
export function dayRows(events: CalendarEvent[], day: Date, now: Date): TodayRow[] {
  const dayEnd = dayStart(day, 1);
  const rows: TodayRow[] = [];
  for (const event of events) {
    if (event.cancelled || !event.start.dateTime) continue;
    const start = new Date(event.start.dateTime);
    const end = new Date(event.end.dateTime ?? event.start.dateTime);
    if (isNaN(start.getTime()) || start >= dayEnd || end <= day) continue;
    const state: MeetingState = end <= now ? "done" : start <= now ? "now" : "upcoming";
    rows.push({ event, start, end, state });
  }
  return rows.sort((a, b) => a.start.getTime() - b.start.getTime());
}

export type NoteStatus = "note" | "deleted" | "missing" | "pending";

/**
 * Whether the meeting has a note and, if not, why: its note was deleted (the
 * plugin made one before), it ended without one, or it hasn't started yet.
 */
export function noteStatus(row: TodayRow, hasNote: boolean, processed: boolean): NoteStatus {
  if (hasNote) return "note";
  if (processed) return "deleted";
  return row.state === "done" ? "missing" : "pending";
}

const STATUS_TEXT: Record<Exclude<NoteStatus, "note">, string> = {
  deleted: "Note deleted",
  missing: "No note was created",
  pending: "Note not created yet",
};

/**
 * A meeting that isn't on the calendar, for a note made with the "New note"
 * button: 30 minutes on `day`, starting at the current time of day rounded
 * down to the quarter hour.
 */
export function adHocEvent(title: string, day: Date, now: Date): CalendarEvent {
  const start = new Date(day);
  start.setHours(now.getHours(), now.getMinutes() - (now.getMinutes() % 15), 0, 0);
  const end = new Date(start.getTime() + 30 * 60_000);
  return {
    id: `adhoc-${now.getTime()}`,
    summary: title,
    start: { dateTime: start.toISOString() },
    end: { dateTime: end.toISOString() },
    attendees: [],
  };
}

/** What the view needs from the plugin. */
export interface TodayHost {
  /** The meetings on the day starting at `day`, or null if the calendar couldn't be read. */
  loadDay(day: Date): Promise<CalendarEvent[] | null>;
  /** Each event's note, by event ID. */
  eventNotes(): Map<string, TFile>;
  /** IDs of events the plugin has made (or adopted) a note for, even if it was since deleted. */
  processedEventIds(): Set<string>;
  openNote(event: CalendarEvent): Promise<void>;
  /** Run a follow-up step on the meeting's note. */
  noteAction(event: CalendarEvent, action: NoteAction): Promise<void>;
  /** Open (or create) the recurring meeting's series note. */
  openSeries(event: CalendarEvent): Promise<void>;
  items: ItemsHost;
  /** Pages the "More" line at the bottom links to: label and what it opens. */
  more: Array<[string, () => unknown]>;
  /** What the Your items box lists: Key and In progress items, or overdue and due today first. */
  itemsFocus(): "key" | "due";
  /** How many items are open with each meeting's people (and how many of those are overdue), by event ID. */
  meetingItems(events: CalendarEvent[]): Promise<Map<string, MeetingItems>>;
}

export interface MeetingItems {
  open: number;
  overdue: number;
}

export type NoteAction = "transcript" | "copy" | "reply";

/** Follow-up buttons on a meeting that has started: icon, label, action. */
const FOLLOW_UPS: Array<[string, string, NoteAction]> = [
  ["file-audio", "Import transcript", "transcript"],
  ["clipboard-copy", "Copy meeting for AI assistant", "copy"],
  ["clipboard-paste", "Add AI reply", "reply"],
];

class TitleModal extends Modal {
  constructor(app: App, private readonly onSubmit: (title: string) => void) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText("New meeting note");
    let title = "";
    const submit = () => {
      if (!title.trim()) return;
      this.close();
      this.onSubmit(title.trim());
    };
    new Setting(this.contentEl).setName("Title").addText((text) => {
      text.setPlaceholder("Meeting title").onChange((value) => (title = value));
      text.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") submit();
      });
      window.setTimeout(() => text.inputEl.focus());
    });
    new Setting(this.contentEl).addButton((button) => button.setButtonText("Create").setCta().onClick(submit));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

const clock = (date: Date) =>
  date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });

export class TodayView extends ItemView {
  private events: CalendarEvent[] | null = [];
  /** Days from today of the day shown. */
  private offset = 0;
  private loadedDay = dayStart(new Date());
  /** The user's open items; null until first loaded. */
  private mine: MyItem[] | null = null;
  private meetingCounts = new Map<string, MeetingItems>();
  private readonly quickAdd: QuickAddState = { value: "", focused: false };
  private triage = { toSort: 0, sweep: 0 };
  private readonly refreshItems = debounce(() => void this.loadItems(), 3_000, true);

  constructor(leaf: WorkspaceLeaf, private readonly host: TodayHost) {
    super(leaf);
  }

  getViewType(): string {
    return TODAY_VIEW;
  }

  getDisplayText(): string {
    return "Today's meetings";
  }

  getIcon(): string {
    return "calendar-clock";
  }

  async onOpen(): Promise<void> {
    this.registerInterval(window.setInterval(() => this.reload(), RELOAD_MS));
    this.registerInterval(window.setInterval(() => this.tick(), TICK_MS));
    this.registerEvent(this.app.vault.on("create", () => this.render()));
    this.registerEvent(this.app.vault.on("delete", () => this.render()));
    this.registerEvent(this.app.vault.on("rename", () => this.render()));
    this.registerEvent(this.app.metadataCache.on("changed", () => this.refreshItems()));
    this.registerEvent(this.app.vault.on("delete", () => this.refreshItems()));
    await this.reload();
  }

  /** Reload the user's items and each meeting's count, then re-render. */
  async loadItems(): Promise<void> {
    const meetings = await this.host.items.meetings();
    const mine = myItems(meetings, this.host.items.myNames());
    const sorting = toSort(mine, this.host.items.sortSince());
    this.triage = { toSort: sorting.length, sweep: (await this.host.items.sweep(mine)).filter((i) => !sorting.includes(i)).length };
    this.mine = mine;
    this.meetingCounts = await this.host.meetingItems(this.events ?? []);
    this.render();
  }

  async reload(): Promise<void> {
    const day = dayStart(new Date(), this.offset);
    const events = await this.host.loadDay(day);
    if (day.getTime() !== dayStart(new Date(), this.offset).getTime()) return;
    this.loadedDay = day;
    this.events = events;
    this.render();
    await this.loadItems();
  }

  /** Re-render each minute; reload when the shown day rolls over at midnight. */
  private tick(): void {
    if (dayStart(new Date(), this.offset).getTime() !== this.loadedDay.getTime()) void this.reload();
    else this.render();
  }

  private go(offset: number): void {
    this.offset = offset;
    void this.reload();
  }

  private newNote(): void {
    const day = this.loadedDay;
    new TitleModal(this.app, (title) => this.host.openNote(adHocEvent(title, day, new Date()))).open();
  }

  render(): void {
    const now = new Date();
    const day = this.loadedDay;
    const el = this.contentEl;
    el.empty();
    el.addClass("cal-notes-today");

    const header = el.createDiv({ cls: "cal-notes-header" });
    const nav = header.createDiv({ cls: "cal-notes-day-nav" });
    const back = nav.createEl("button", { text: "‹", attr: { "aria-label": "Previous day" } });
    back.addEventListener("click", () => this.go(this.offset - 1));
    nav.createEl("h4", {
      text: day.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }),
    });
    const ahead = nav.createEl("button", { text: "›", attr: { "aria-label": "Next day" } });
    ahead.addEventListener("click", () => this.go(this.offset + 1));

    const buttons = header.createDiv({ cls: "cal-notes-actions" });
    if (this.offset !== 0) {
      const today = buttons.createEl("button", { text: "Today" });
      today.addEventListener("click", () => this.go(0));
    }
    const create = buttons.createEl("button", { text: "New note", attr: { "aria-label": "New meeting note for this day" } });
    create.addEventListener("click", () => this.newNote());
    const refresh = buttons.createEl("button", { text: "Refresh" });
    refresh.addEventListener("click", () => this.reload());

    this.renderItems(el);
    this.renderMeetings(el, day, now);

    const more = el.createDiv({ cls: "cal-notes-more" });
    more.createSpan({ text: "More: " });
    this.host.more.forEach(([label, open], i) => {
      if (i > 0) more.createSpan({ text: " · " });
      more.createEl("a", { text: label }).addEventListener("click", () => void open());
    });
  }

  private renderMeetings(el: HTMLElement, day: Date, now: Date): void {
    if (this.events === null) {
      el.createDiv({ cls: "cal-notes-empty", text: "Couldn't read your calendar. Check the plugin's settings." });
      return;
    }
    const rows = dayRows(this.events, day, now);
    if (rows.length === 0) {
      el.createDiv({ cls: "cal-notes-empty", text: this.offset === 0 ? "No meetings today." : "No meetings this day." });
      return;
    }

    const notes = this.host.eventNotes();
    const processed = this.host.processedEventIds();
    for (const row of rows) {
      const item = el.createDiv({ cls: `cal-notes-today-item is-${row.state}` });
      const when = item.createDiv({ cls: "cal-notes-meeting-date" });
      when.setText(`${clock(row.start)} – ${clock(row.end)}`);
      if (row.state === "now") when.createSpan({ cls: "cal-notes-badge", text: "Now" });

      const title = item.createEl("a", { cls: "cal-notes-meeting-title", text: row.event.summary?.trim() || "Untitled Event" });
      title.addEventListener("click", () => this.host.openNote(row.event));

      const file = notes.get(row.event.id);
      const status = noteStatus(row, !!file, processed.has(row.event.id));
      const noteLine = item.createDiv({ cls: `cal-notes-note-status is-${status}` });
      setIcon(noteLine.createSpan({ cls: "cal-notes-note-status-icon" }), status === "note" ? "file-text" : "file-x");
      if (file) {
        const link = noteLine.createEl("a", { text: file.basename, attr: { "aria-label": file.path } });
        link.addEventListener("click", () => this.app.workspace.getLeaf(false).openFile(file));
      } else {
        noteLine.createSpan({ text: STATUS_TEXT[status as Exclude<NoteStatus, "note">] });
      }

      const counts = this.meetingCounts.get(row.event.id);
      if (counts && counts.open > 0) {
        item.createDiv({
          cls: `cal-notes-meeting-items${counts.overdue > 0 ? " is-overdue" : ""}`,
          text: `${counts.open} open with these people${counts.overdue > 0 ? ` · ${counts.overdue} overdue` : ""}`,
        });
      }

      const actions = item.createDiv({ cls: "cal-notes-actions" });
      const hasNote = !!file;
      const noteButton = actions.createEl("button", { text: hasNote ? "Open note" : status === "deleted" ? "Recreate note" : "Create note" });
      noteButton.addEventListener("click", () => this.host.openNote(row.event));
      const url = joinUrl(row.event);
      if (url && row.state !== "done") {
        const join = actions.createEl("button", { cls: "mod-cta", text: "Join" });
        join.addEventListener("click", () => window.open(url));
      }
      if (row.event.id.includes("::")) {
        const series = actions.createEl("button", { cls: "clickable-icon cal-notes-icon-button", attr: { "aria-label": "Open series note" } });
        setIcon(series, "repeat");
        series.addEventListener("click", () => this.host.openSeries(row.event));
      }
      if (hasNote && row.state !== "upcoming") {
        for (const [icon, label, action] of FOLLOW_UPS) {
          const button = actions.createEl("button", { cls: "clickable-icon cal-notes-icon-button", attr: { "aria-label": label } });
          setIcon(button, icon);
          button.addEventListener("click", () => this.host.noteAction(row.event, action));
        }
      }
    }
  }

  /** The "Your items" box: counts, what needs attention now, quick add and the full list. */
  private renderItems(el: HTMLElement): void {
    const items = this.host.items;
    const box = el.createDiv({ cls: "cal-notes-your-items" });
    const head = box.createDiv({ cls: "cal-notes-your-items-head" });
    head.createEl("h4", { text: "Your items" });
    if (this.mine === null) {
      box.createDiv({ cls: "cal-notes-item-meta", text: "Loading…" });
      return;
    }
    const today = items.today();
    const counts = itemCounts(this.mine, today);
    const keyFirst = this.host.itemsFocus() === "key";
    const chips = head.createDiv({ cls: "cal-notes-your-items-counts" });
    const keyChips = () => {
      if (counts.key > 0) chips.createSpan({ cls: "cal-notes-chip is-key", text: `⭐ ${counts.key} key` });
      if (counts.inProgress > 0) chips.createSpan({ cls: "cal-notes-chip is-in-progress", text: `▶️ ${counts.inProgress} in progress` });
    };
    if (keyFirst) keyChips();
    if (counts.overdue > 0) chips.createSpan({ cls: "cal-notes-chip is-overdue", text: `${counts.overdue} overdue` });
    if (counts.dueToday > 0) chips.createSpan({ cls: "cal-notes-chip is-today", text: `${counts.dueToday} due today` });
    if (!keyFirst) keyChips();

    const triage = (text: string, label: string) => {
      const link = box.createEl("a", { cls: "cal-notes-triage-link", text, attr: { "aria-label": label } });
      link.addEventListener("click", () => items.openAllItems());
    };
    if (this.triage.toSort > 0) triage(`🗂 ${this.triage.toSort} new to sort`, "New items with no priority: open My items to sort them");
    if (this.triage.sweep > 0) triage(`🧹 Weekly sweep: ${this.triage.sweep} to review`, "Items overdue or in progress two weeks or more: open My items to keep, re-date, park or drop them");

    const { shown, more } = keyFirst ? keyItems(this.mine) : urgentItems(this.mine, today);
    const changed = () => void this.loadItems();
    if (shown.length === 0) {
      box.createDiv({
        cls: "cal-notes-all-clear",
        text: keyFirst ? "No ⭐ Key or ▶️ in-progress items. Mark one from its ⋯ menu in All my items." : "✓ Nothing overdue, due today, Key or in progress.",
      });
    }
    for (const item of shown) renderItemRow(box, this.app, items, item, changed, false);
    if (more > 0) {
      const link = box.createEl("a", { cls: "cal-notes-more-items", text: keyFirst ? `+ ${more} more Key and in progress` : `+ ${more} more needing attention` });
      link.addEventListener("click", () => items.openAllItems());
    }
    renderQuickAdd(box, items, changed, this.quickAdd);
    const all = box.createEl("button", { cls: "cal-notes-all-items", text: `All my items (${counts.open})` });
    all.addEventListener("click", () => items.openAllItems());
  }
}
