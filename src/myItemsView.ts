/**
 * @file myItemsView.ts
 * @description All my items: the user's whole open list in the main pane,
 * opened like a note from the Today panel's "Your items" box. Also the
 * pieces both share: an item's row, its ⋯ menu (priority, due date, owner,
 * park, won't do, open in note) and the quick-add box.
 */

import { App, debounce, ItemView, MarkdownView, Menu, Modal, Notice, Setting, setIcon, TFile, ViewStateResult, WorkspaceLeaf } from "obsidian";
import { cancelTask, completeTask, inProgressNote, isMine, parkTask, type MeetingTasks, type Priority } from "./actionItems";
import {
  dueLabel,
  editTask,
  IN_PROGRESS_LABEL,
  isInProgress,
  isKey,
  itemAge,
  itemSections,
  NEW_DAYS,
  newItemCount,
  myItems,
  ownerSections,
  PRIORITY_LABEL,
  withInProgress,
  withOwner,
  withoutDueDate,
  withPriority,
  type MyItem,
  type Whose,
} from "./myItems";
import { withDueDate } from "./actionItems";
import { SWEEP_SIZE, toSort, withReviewed } from "./triage";
import { nextMonday } from "./wrapUp";
import { addDays } from "./tracker";

export const MY_ITEMS_VIEW = "calendar-notes-my-items";

/** What the item views need from the plugin. */
export interface ItemsHost {
  myNames(): string[];
  /** Today as YYYY-MM-DD. */
  today(): string;
  /** Open items from meeting notes and My To-Dos. */
  meetings(): Promise<MeetingTasks[]>;
  /** Add a to-do from quick-add text; false if there was nothing to add. */
  addQuick(text: string): Promise<boolean>;
  /** The Add a to-do form, for priority, source and link. */
  openAddForm(): void;
  openAllItems(): void;
  /** People in the item's meeting, for Assign to. */
  people(file: TFile): string[];
  /** Items added on or after this date go to To sort until sorted. */
  sortSince(): string;
  /** This week's sweep items still to review, of the user's items `mine`. */
  sweep(mine: MyItem[]): Promise<MyItem[]>;
}

/** A one-click button on an item's row, as To sort and the weekly sweep show. */
export interface ItemAction {
  label: string;
  title: string;
  /** Saves the change; false if the item changed in its note. Undefined when it opens a dialog instead. */
  run: () => Promise<boolean> | undefined;
}

class DateModal extends Modal {
  constructor(app: App, private readonly current: string | undefined, private readonly onPick: (date: string) => void) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText("Due date");
    let value = this.current ?? "";
    const save = () => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
      this.close();
      this.onPick(value);
    };
    new Setting(this.contentEl).setName("Due").addText((text) => {
      text.inputEl.type = "date";
      text.setValue(value).onChange((v) => (value = v));
      text.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") save();
      });
    });
    new Setting(this.contentEl).addButton((button) => button.setButtonText("Save").setCta().onClick(save));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

class AssignModal extends Modal {
  constructor(app: App, private readonly people: string[], private readonly onPick: (owner: string) => void) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText("Who owns this?");
    const pick = (owner: string) => {
      if (!owner.trim()) return;
      this.close();
      this.onPick(owner.trim());
    };
    if (this.people.length > 0) {
      const list = new Setting(this.contentEl).setName("From this meeting");
      for (const person of this.people) list.addButton((button) => button.setButtonText(person).onClick(() => pick(person)));
    }
    let name = "";
    new Setting(this.contentEl).setName("Someone else").addText((text) => {
      text.setPlaceholder("Full name").onChange((v) => (name = v));
      text.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") pick(name);
      });
      window.setTimeout(() => text.inputEl.focus());
    });
    new Setting(this.contentEl).addButton((button) => button.setButtonText("Assign").setCta().onClick(() => pick(name)));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** Open the item's note at its line, in the note tab last used (not the My items tab), or a new tab. */
export function openItem(app: App, item: MyItem): void {
  const recent = app.workspace.getMostRecentLeaf();
  const leaf = recent?.view instanceof MarkdownView
    ? recent
    : app.workspace.getLeavesOfType("markdown").find((l) => l.getRoot() === app.workspace.rootSplit) ?? app.workspace.getLeaf("tab");
  void leaf.openFile(item.meeting.file, { eState: { line: item.task.line } });
}

const staleNotice = () => new Notice("Calendar Notes: That item has changed in its note since the list was shown. The list has been refreshed; try again.");

/** To sort's buttons: a priority, Started, Assign…, Park or Won't do, each sorting the item. */
export function sortActions(app: App, host: ItemsHost, item: MyItem, changed: () => void): ItemAction[] {
  const { file } = item.meeting;
  const today = host.today();
  const edit = (fn: (line: string) => string) => () => editTask(app, file, item.task, fn);
  const levels: Array<[Priority, string]> = [["highest", "⭐ Key"], ["high", "High"], ["medium", "Medium"], ["low", "Low"], ["lowest", "Someday"]];
  return [
    ...levels.map(([level, label]): ItemAction => ({ label, title: `Priority: ${PRIORITY_LABEL[level]}`, run: edit((line) => withPriority(line, level)) })),
    { label: "▶️ Started", title: "Flag it In progress", run: edit((line) => withInProgress(line, true, today)) },
    {
      label: "Assign…",
      title: "Someone else owns it: it moves to Waiting on others",
      run: () => {
        new AssignModal(app, host.people(file), (owner) => void editTask(app, file, item.task, (line) => withOwner(line, owner)).then((ok) => {
          if (!ok) staleNotice();
          changed();
        })).open();
        return undefined;
      },
    },
    { label: "Park", title: "Keep it for its account or series, off your lists", run: () => parkTask(app, file, item.task, true) },
    { label: "Won't do", title: "Drop it", run: () => cancelTask(app, file, item.task, today) },
  ];
}

/** The weekly sweep's buttons: Keep (not asked again for two weeks), New date…, Park or Won't do. */
export function sweepActions(app: App, host: ItemsHost, item: MyItem, changed: () => void): ItemAction[] {
  const { file } = item.meeting;
  const today = host.today();
  return [
    { label: "Keep", title: "Still real: don't ask about it for two weeks", run: () => editTask(app, file, item.task, (line) => withReviewed(line, today)) },
    {
      label: "New date…",
      title: "Give it a new due date",
      run: () => {
        new DateModal(app, item.meta.due, (date) => void editTask(app, file, item.task, (line) => withDueDate(line, date)).then((ok) => {
          if (!ok) staleNotice();
          changed();
        })).open();
        return undefined;
      },
    },
    { label: "Park", title: "Keep it for its account or series, off your lists", run: () => parkTask(app, file, item.task, true) },
    { label: "Won't do", title: "Drop it", run: () => cancelTask(app, file, item.task, today) },
  ];
}

/** The ⋯ menu of an item. `changed` runs after a change is saved. */
export function itemMenu(app: App, host: ItemsHost, item: MyItem, changed: () => void): Menu {
  const today = host.today();
  const { file } = item.meeting;
  const run = (action: () => Promise<boolean>) => async () => {
    if (!(await action())) staleNotice();
    changed();
  };
  const edit = (fn: (line: string) => string) => run(() => editTask(app, file, item.task, fn));
  const menu = new Menu();
  menu.addItem((i) => i
    .setTitle(IN_PROGRESS_LABEL)
    .setChecked(isInProgress(item.meta))
    .onClick(edit((line) => withInProgress(line, !isInProgress(item.meta), today))));
  menu.addSeparator();
  const levels: Array<Priority | undefined> = ["highest", "high", "medium", "low", "lowest", undefined];
  for (const level of levels) {
    menu.addItem((i) => i
      .setTitle(level ? PRIORITY_LABEL[level] : "No priority")
      .setChecked(item.meta.priority === level)
      .onClick(edit((line) => withPriority(line, level))));
  }
  menu.addSeparator();
  const dates: Array<[string, string]> = [
    ["Due today", today],
    ["Due tomorrow", addDays(today, 1)],
    ["Due next week (Monday)", nextMonday(today)],
  ];
  for (const [title, date] of dates) {
    menu.addItem((i) => i.setTitle(title).setIcon("calendar").onClick(edit((line) => withDueDate(line, date))));
  }
  menu.addItem((i) => i.setTitle("Pick a date…").setIcon("calendar-search").onClick(() =>
    new DateModal(app, item.meta.due, (date) => void edit((line) => withDueDate(line, date))()).open()));
  if (item.meta.due) menu.addItem((i) => i.setTitle("No due date").setIcon("calendar-x").onClick(edit(withoutDueDate)));
  menu.addSeparator();
  const myNames = host.myNames();
  if (myNames.length > 0 && !isMine(item.meta, myNames)) {
    menu.addItem((i) => i.setTitle("Assign to me").setIcon("user").onClick(edit((line) => withOwner(line, myNames[0]))));
  }
  menu.addItem((i) => i.setTitle("Assign to someone…").setIcon("user-plus").onClick(() =>
    new AssignModal(app, host.people(file), (owner) => void edit((line) => withOwner(line, owner))()).open()));
  menu.addSeparator();
  menu.addItem((i) => i.setTitle("Park: off my lists").setIcon("pause").onClick(run(() => parkTask(app, file, item.task, true))));
  menu.addItem((i) => i.setTitle("Won't do").setIcon("x").onClick(run(() => cancelTask(app, file, item.task, today))));
  menu.addItem((i) => i.setTitle("Open in its note").setIcon("file-text").onClick(() => openItem(app, item)));
  return menu;
}

/**
 * One item: a checkbox that ticks it off in its note, its text (opens the
 * note at the line), its Key and In progress marks, priority, due date,
 * owner and when it was added (flagged 🆕 for the last three days), and the
 * ⋯ menu. `showMeeting` adds the meeting it came from and the age of every
 * item, not only the new ones. `actions` adds one-click buttons under it.
 */
export function renderItemRow(
  parent: HTMLElement,
  app: App,
  host: ItemsHost,
  item: MyItem,
  changed: () => void,
  showMeeting: boolean,
  actions: ItemAction[] = []
): void {
  const today = host.today();
  const row = parent.createDiv({ cls: `cal-notes-item-row${isKey(item.meta) ? " is-key" : ""}${isInProgress(item.meta) ? " is-in-progress" : ""}` });
  const box = row.createEl("input", { type: "checkbox", cls: "task-list-item-checkbox", attr: { "aria-label": "Done" } });
  box.addEventListener("change", async () => {
    box.disabled = true;
    await completeTask(app, item.meeting.file, item.task, today);
    changed();
  });
  const body = row.createDiv({ cls: "cal-notes-item" });
  const text = body.createEl("a", { cls: "cal-notes-item-text", text: `${isKey(item.meta) ? "⭐ " : ""}${isInProgress(item.meta) ? "▶️ " : ""}${item.meta.text}` });
  text.addEventListener("click", () => openItem(app, item));
  const details = body.createDiv({ cls: "cal-notes-item-meta" });
  if (isInProgress(item.meta)) details.createSpan({ cls: "cal-notes-in-progress", text: inProgressNote(item.meta, today) });
  if (item.meta.due) {
    const late = item.meta.due < today;
    details.createSpan({ cls: `cal-notes-due${late ? " is-overdue" : item.meta.due === today ? " is-today" : ""}`, text: dueLabel(item.meta.due, today) });
  }
  const age = itemAge(item, today);
  if (age && (showMeeting || age.days < NEW_DAYS)) {
    details.createSpan({ cls: `cal-notes-age${age.days < NEW_DAYS ? ` is-new-${age.days}` : ""}`, text: age.label, attr: { title: `Added ${age.added}` } });
  }
  if (item.meta.priority && item.meta.priority !== "highest") {
    details.createSpan({ cls: `cal-notes-priority is-${item.meta.priority}`, text: PRIORITY_LABEL[item.meta.priority] });
  }
  const myNames = host.myNames();
  if (item.meta.owners.length > 0 && (myNames.length === 0 || !isMine(item.meta, myNames))) {
    details.createSpan({ cls: "cal-notes-owner", text: item.meta.owners.join(", ") });
  }
  if (showMeeting) details.createSpan({ cls: "cal-notes-item-source", text: item.meeting.title });
  if (actions.length > 0) {
    const bar = body.createDiv({ cls: "cal-notes-item-actions" });
    for (const action of actions) {
      const button = bar.createEl("button", { text: action.label, attr: { "aria-label": action.title } });
      button.addEventListener("click", async () => {
        const saving = action.run();
        if (!saving) return;
        bar.querySelectorAll("button").forEach((b) => (b.disabled = true));
        if (!(await saving)) staleNotice();
        changed();
      });
    }
  }
  const more = row.createEl("a", { cls: "clickable-icon cal-notes-item-more", attr: { "aria-label": "In progress, priority, due date, owner…" } });
  setIcon(more, "more-horizontal");
  more.addEventListener("click", (e) => itemMenu(app, host, item, changed).showAtMouseEvent(e));
}

/** What's typed in a quick-add box, kept across re-renders of its view. */
export interface QuickAddState {
  value: string;
  focused: boolean;
}

/** The quick-add box: type a to-do and press Enter; ⋯ opens the full form. */
export function renderQuickAdd(parent: HTMLElement, host: ItemsHost, added: () => void, state: QuickAddState): void {
  const wrap = parent.createDiv({ cls: "cal-notes-quick-add" });
  const input = wrap.createEl("input", {
    type: "text",
    attr: { placeholder: "+ Add a to-do… (e.g. Call Bob fri !key)", "aria-label": "Add a to-do: end with a date like fri or 1/15, and !key or !high" },
  });
  input.value = state.value;
  input.addEventListener("input", () => (state.value = input.value));
  input.addEventListener("focus", () => (state.focused = true));
  // Re-rendering removes the box, which also blurs it: only a blur while it's still shown means the user left it.
  input.addEventListener("blur", () => window.setTimeout(() => {
    if (input.isConnected) state.focused = false;
  }));
  if (state.focused) window.setTimeout(() => {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  });
  input.addEventListener("keydown", async (e) => {
    if (e.key !== "Enter" || !input.value.trim()) return;
    input.disabled = true;
    const ok = await host.addQuick(input.value);
    input.disabled = false;
    if (ok) {
      input.value = "";
      state.value = "";
      added();
    }
    input.focus();
  });
  const form = wrap.createEl("a", { cls: "clickable-icon", attr: { "aria-label": "Add with priority, source and link" } });
  setIcon(form, "more-horizontal");
  form.addEventListener("click", () => host.openAddForm());
}

export class MyItemsView extends ItemView {
  private readonly refresh = debounce(() => void this.render(), 2_000, true);
  private whose: Whose = "mine";
  private readonly quickAdd: QuickAddState = { value: "", focused: false };

  constructor(leaf: WorkspaceLeaf, private readonly host: ItemsHost) {
    super(leaf);
  }

  getViewType(): string {
    return MY_ITEMS_VIEW;
  }

  getDisplayText(): string {
    return "My items";
  }

  getIcon(): string {
    return "list-checks";
  }

  getState(): Record<string, unknown> {
    return { ...super.getState(), whose: this.whose };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const { whose } = (state ?? {}) as { whose?: unknown };
    if (whose === "mine" || whose === "others") this.whose = whose;
    await this.render();
    await super.setState(state, result);
  }

  async onOpen(): Promise<void> {
    this.registerEvent(this.app.metadataCache.on("changed", () => this.refresh()));
    this.registerEvent(this.app.vault.on("delete", () => this.refresh()));
    this.registerEvent(this.app.vault.on("rename", () => this.refresh()));
    await this.render();
  }

  async render(): Promise<void> {
    const meetings = await this.host.meetings();
    const myNames = this.host.myNames();
    const today = this.host.today();
    const mine = myItems(meetings, myNames, "mine");
    const others = myItems(meetings, myNames, "others");
    const sorting = toSort(mine, this.host.sortSince());
    const sweep = (await this.host.sweep(mine)).filter((i) => !sorting.includes(i));
    const el = this.contentEl;
    el.empty();
    el.addClass("cal-notes-my-items");

    const header = el.createDiv({ cls: "cal-notes-my-items-header" });
    header.createEl("h2", { text: "My items" });
    const tabs = header.createDiv({ cls: "cal-notes-tabs" });
    const tab = (whose: Whose, label: string) => {
      const button = tabs.createEl("button", { text: label, cls: this.whose === whose ? "mod-cta" : "" });
      button.addEventListener("click", async () => {
        this.whose = whose;
        this.app.workspace.requestSaveLayout();
        await this.render();
      });
    };
    tab("mine", `Mine (${mine.length})`);
    if (myNames.length > 0) tab("others", `Waiting on others (${others.length})`);
    const fresh = newItemCount(this.whose === "mine" ? mine : others, today);
    if (fresh > 0) {
      el.createDiv({ cls: "cal-notes-new-count", text: `🆕 ${fresh} added in the last ${NEW_DAYS} days` });
    }
    renderQuickAdd(el, this.host, () => this.refresh(), this.quickAdd);
    if (myNames.length === 0) {
      el.createDiv({ cls: "cal-notes-item-meta", text: "Every item counts as yours. Set Your name in the plugin's settings to see what others owe you separately." });
    }

    const changed = () => void this.render();
    if (this.whose === "mine") {
      if (sorting.length > 0) {
        const block = el.createDiv({ cls: "cal-notes-item-section cal-notes-to-sort" });
        block.createEl("h4", { text: `🗂 To sort (${sorting.length})` });
        block.createDiv({ cls: "cal-notes-item-meta", text: "New items with no priority. Give each a priority, mark it started, assign it, park it or drop it." });
        for (const item of sorting) renderItemRow(block, this.app, this.host, item, changed, true, sortActions(this.app, this.host, item, changed));
      }
      if (sweep.length > 0) {
        const block = el.createDiv({ cls: "cal-notes-item-section cal-notes-sweep" });
        block.createEl("h4", { text: `🧹 Weekly sweep (${sweep.length} left)` });
        block.createDiv({ cls: "cal-notes-item-meta", text: `Up to ${SWEEP_SIZE} items overdue or in progress two weeks or more. Keep, re-date, park or drop each.` });
        for (const item of sweep) renderItemRow(block, this.app, this.host, item, changed, true, sweepActions(this.app, this.host, item, changed));
      }
    }
    const triaged = new Set(this.whose === "mine" ? [...sorting, ...sweep] : []);
    const sections = this.whose === "mine" ? itemSections(mine.filter((i) => !triaged.has(i)), today) : ownerSections(others);
    if (sections.length === 0 && triaged.size === 0) {
      el.createDiv({ cls: "cal-notes-empty", text: this.whose === "mine" ? "Nothing open. 🎉" : "No one owes you anything right now." });
      return;
    }
    for (const section of sections) {
      const block = el.createDiv({ cls: "cal-notes-item-section" });
      block.createEl("h4", { text: `${section.label} (${section.items.length})`, cls: section.label === "Overdue" ? "is-overdue" : "" });
      for (const item of section.items) renderItemRow(block, this.app, this.host, item, changed, true);
    }
  }
}
