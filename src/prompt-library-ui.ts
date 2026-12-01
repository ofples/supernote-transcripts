import type { PromptFileEntry, PromptFileKind, PromptFileRef, PromptFilesPort } from "./prompt-files";

const SCOPES: PromptFileKind[] = ["recognition", "cleanup", "diagram", "digest"];
const LABELS: Record<PromptFileKind, string> = { recognition: "Recognition", cleanup: "Cleanup", diagram: "Diagram", digest: "Digest" };

/** Markdown-backed prompt library and the global prompt defaults. */
export class PromptLibraryView {
  private scope: PromptFileKind = "recognition";
  private snapshot?: Awaited<ReturnType<PromptFilesPort["getSnapshot"]>>;
  private busy = false;
  private message = "";

  constructor(private readonly contentEl: HTMLElement, private readonly port: PromptFilesPort, private readonly actionsEl: HTMLElement) {
    void this.load();
  }

  private async load() {
    try {
      this.snapshot = await this.port.getSnapshot();
      this.message = "";
    } catch (error) {
      this.message = error instanceof Error ? error.message : "The prompt library could not be loaded.";
    }
    this.render();
  }

  private render() {
    const root = this.contentEl;
    root.empty();
    this.actionsEl.empty();
    root.createEl("p", { text: "Prompts are ordinary Markdown notes in your vault. Edit them in Obsidian; choose any Markdown note as a prompt.", cls: "st-caption" });

    const libraryFolder = root.createDiv({ cls: "st-prompt-library-folder" });
    libraryFolder.createEl("span", { text: "Library folder", cls: "st-prompt-library-folder-label" });
    libraryFolder.createEl("code", { text: this.snapshot?.folder || "Loading…" });

    const tabs = root.createDiv({ cls: "st-prompt-scope-tabs", attr: { role: "tablist", "aria-label": "Prompt category" } });
    for (const scope of SCOPES) {
      const tab = tabs.createEl("button", { text: LABELS[scope], cls: `st-button st-text-button${scope === this.scope ? " is-active" : ""}` });
      tab.type = "button";
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", String(scope === this.scope));
      tab.addEventListener("click", () => { this.scope = scope; this.render(); });
    }

    const list = root.createDiv({ cls: "st-prompt-file-list", attr: { role: "region", "aria-label": `${LABELS[this.scope]} prompts` } });
    const entries = (this.snapshot?.files ?? []).filter((entry) => entry.scope === this.scope).slice().sort((a, b) => a.name.localeCompare(b.name));
    if (!entries.length) list.createEl("p", { text: `No ${LABELS[this.scope].toLowerCase()} prompts yet. Create one to start.`, cls: "st-empty" });
    for (const entry of entries) this.renderEntry(list, entry);

    const issues = this.snapshot?.issues ?? [];
    if (issues.length) {
      const disclosure = root.createEl("details", { cls: "st-prompt-library-issues" });
      disclosure.createEl("summary", { text: `Prompt notes need attention (${issues.length})` });
      const issueList = disclosure.createEl("ul");
      for (const issue of issues) {
        const row = issueList.createEl("li");
        row.createEl("strong", { text: issue.path });
        row.createEl("span", { text: issue.message, cls: "st-caption" });
        const edit = row.createEl("button", { text: "Edit note", cls: "st-button st-text-button" });
        edit.type = "button";
        edit.addEventListener("click", () => { void this.run(() => this.port.open(issue.path), "Opened prompt note in Obsidian."); });
      }
    }

    if (this.message) root.createEl("p", { text: this.message, cls: this.snapshot ? "st-caption" : "st-error", attr: { role: this.snapshot ? "status" : "alert", "aria-live": "polite" } });
    const newButton = this.actionsEl.createEl("button", { text: "New prompt", cls: "st-button st-primary" });
    newButton.type = "button";
    newButton.disabled = this.busy || !this.snapshot;
    newButton.addEventListener("click", () => { void this.create(); });
    const reload = this.actionsEl.createEl("button", { text: "Refresh", cls: "st-button st-text-button" });
    reload.type = "button";
    reload.disabled = this.busy;
    reload.addEventListener("click", () => { void this.load(); });
  }

  private renderEntry(parent: HTMLElement, entry: PromptFileEntry) {
    const row = parent.createDiv({ cls: "st-prompt-file-row" });
    const info = row.createDiv({ cls: "st-prompt-file-info" });
    info.createEl("strong", { text: entry.name });
    info.createEl("small", { text: entry.path, cls: "st-caption" });
    const current = this.snapshot?.defaults[this.scope];
    const isDefault = current?.path === entry.path;
    if (isDefault) info.createEl("span", { text: "Default", cls: "st-prompt-default-badge" });
    const actions = row.createDiv({ cls: "st-prompt-file-actions" });
    const open = actions.createEl("button", { text: "Edit", cls: "st-button st-text-button" });
    open.type = "button";
    open.addEventListener("click", () => { void this.run(() => this.port.open(entry.path), "Opened prompt note in Obsidian."); });
    if(isDefault)return;
    const use = actions.createEl("button", { text: "Set as default", cls: "st-button st-text-button" });
    use.type = "button";
    use.disabled = this.busy;
    use.addEventListener("click", () => { void this.run(async () => { await this.port.choose(this.scope, entry.path); await this.load(); }, "Default prompt updated."); });
  }

  private async create() {
    if (this.busy) return;
    await this.run(async () => {
      const ref = await this.port.create(this.scope);
      await this.load();
      if (ref.path) await this.port.open(ref.path);
    }, "Created a Markdown prompt note.");
  }

  private async run(action: () => Promise<void>, success: string) {
    this.busy = true;
    this.message = "Working…";
    this.render();
    try { await action(); this.message = success; }
    catch (error) { this.message = error instanceof Error ? error.message : "The prompt action failed."; }
    finally { this.busy = false; this.render(); }
  }
}

export function promptFileRefKey(ref?: PromptFileRef) { return ref ? JSON.stringify([ref.path, ref.id ?? ""]) : ""; }
