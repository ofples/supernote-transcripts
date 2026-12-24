import type { Profile, SourceSelection, TranscriptionOptions } from "./types";
import type { PromptFileKind, PromptFileRef, PromptFilesPort } from "./prompt-files";

export interface PromptFileSelectOptions {
  container: HTMLElement;
  scope: PromptFileKind;
  port?: PromptFilesPort;
  value?: PromptFileRef;
  onChange: (value?: PromptFileRef) => void;
  label?: string;
  emptyLabel?: string;
}

/** Select a prompt note, including any Markdown note in the vault. Empty means inherit. */
export function renderPromptFileSelect(options: PromptFileSelectOptions): HTMLSelectElement | undefined {
  const { container, scope, port, value, onChange } = options;
  const doc = container.ownerDocument;
  const label = doc.createElement("label");
  label.className = "st-prompt-file-label";
  label.textContent = options.label ?? `${scope[0].toUpperCase()}${scope.slice(1)} prompt`;
  const select = doc.createElement("select");
  select.className = "dropdown";
  select.id = `st-prompt-file-${Math.random().toString(36).slice(2)}`;
  label.htmlFor = select.id;
  select.setAttribute("aria-label", label.textContent);
  const searchButton = doc.createElement("button");
  searchButton.type = "button";
  searchButton.className = "st-button st-text-button";
  searchButton.textContent = "Search notes";
  const search = doc.createElement("input");
  search.type = "search";
  search.id = `${select.id}-search`;
  search.className = "text-input";
  search.placeholder = "Filter vault Markdown notes";
  search.setAttribute("aria-label", `Search Markdown notes for ${label.textContent}`);
  searchButton.setAttribute("aria-controls", search.id);
  searchButton.setAttribute("aria-expanded", "false");
  search.hidden = true;
  const loadStatus = doc.createElement("span");
  loadStatus.className = "st-prompt-file-status";
  loadStatus.setAttribute("role", "status");
  loadStatus.setAttribute("aria-live", "polite");
  const retry = doc.createElement("button");
  retry.type = "button";
  retry.className = "st-button st-text-button st-prompt-file-retry";
  retry.textContent = "Retry";
  retry.hidden = true;
  const filterOptions = () => {
    const query = search.value.trim().toLocaleLowerCase();
    for (const option of Array.from(select.options)) {
      if (!option.value || option.value === select.value) { option.hidden = false; continue; }
      option.hidden = !!query && !`${option.textContent} ${option.value}`.toLocaleLowerCase().includes(query);
    }
  };
  searchButton.addEventListener("click", () => {
    search.hidden = false;
    searchButton.setAttribute("aria-expanded", "true");
    search.focus();
  });
  search.addEventListener("input", filterOptions);
  const inherit = doc.createElement("option");
  inherit.value = "";
  inherit.textContent = options.emptyLabel ?? "Use default prompt";
  select.append(inherit);
  let userChanged = false;
  let selectionRevision = 0;
  const add = (path: string, name: string) => {
    const option = doc.createElement("option");
    option.value = path;
    option.textContent = name;
    select.append(option);
  };
  const loadOptions = async () => {
    if (!port) {
      if (value && !Array.from(select.options).some((option) => option.value === value.path)) add(value.path, value.path);
      select.value = value?.path ?? "";
      return;
    }
    const requestRevision = selectionRevision;
    const selectedPath = userChanged ? select.value : (value?.path ?? "");
    loadStatus.textContent = "Loading prompt notes…";
    retry.hidden = true;
    try {
      const snapshot = await port.getSnapshot();
      if (!select.isConnected) return;
      const unique = new Map<string, string>();
      for (const file of snapshot.allFiles ?? snapshot.files) {
        const parts = file.path.split("/");
        unique.set(file.path, file.name || parts[parts.length - 1] || file.path);
      }
      const nameCounts = new Map<string, number>();
      for (const name of unique.values()) nameCounts.set(name.toLocaleLowerCase(), (nameCounts.get(name.toLocaleLowerCase()) ?? 0) + 1);
      const latestPath = select.value;
      select.options.length = 1;
      for (const [path, name] of [...unique].sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]))) {
        const parent = path.slice(0, Math.max(0, path.lastIndexOf("/")));
        const distinctName = (nameCounts.get(name.toLocaleLowerCase()) ?? 0) > 1 ? `${name} · ${parent || "Vault root"}` : name;
        add(path, distinctName);
      }
      const currentPath = requestRevision === selectionRevision
        ? selectedPath
        : latestPath;
      if (currentPath && !unique.has(currentPath)) add(currentPath, currentPath);
      select.value = currentPath;
      filterOptions();
      loadStatus.textContent = "";
    } catch {
      if (!select.isConnected) return;
      const currentPath = requestRevision === selectionRevision
        ? selectedPath
        : select.value;
      if (currentPath && !Array.from(select.options).some((option) => option.value === currentPath)) add(currentPath, currentPath);
      select.value = currentPath;
      loadStatus.textContent = "Prompt notes could not be loaded.";
      retry.hidden = false;
    }
  };
  void loadOptions();
  retry.addEventListener("click", () => { void loadOptions(); });
  select.value = value?.path ?? "";
  select.addEventListener("change", () => {
    userChanged = true;
    selectionRevision += 1;
    const path = select.value;
    onChange(path ? { path } : undefined);
  });
  const field = doc.createElement("div");
  field.className = "st-prompt-file-field";
  const picker = doc.createElement("div");
  picker.className = "st-prompt-file-picker";
  const controls = doc.createElement("div");
  controls.className = "st-prompt-file-controls";
  controls.append(select, searchButton);
  picker.append(controls, search, loadStatus, retry);
  field.append(label, picker);
  select.addEventListener("change", filterOptions);
  container.append(field);
  return select;
}

export interface RunOptionsRenderOptions {
  container: HTMLElement;
  selection: SourceSelection;
  draft: TranscriptionOptions;
  processors?: readonly Pick<import("./extension-api").ExtensionDescription,"id"|"name"|"version">[];
  profiles: readonly Profile[];
  promptFiles?: PromptFilesPort;
  allowOutputOverride?: boolean;
  disabled?: boolean;
  onChange: (patch: Partial<TranscriptionOptions>) => void;
}

/** Render optional per-run overrides while leaving ownership of the draft with the caller. */
export function renderRunOptions(options: RunOptionsRenderOptions): HTMLDetailsElement {
  const { container, selection, draft, profiles, onChange } = options;
  const doc = container.ownerDocument;
  const details = doc.createElement("details");
  details.className = "st-run-options";
  const summary = doc.createElement("summary");
  summary.textContent = "Run options";
  details.append(summary);
  const patch = <K extends keyof TranscriptionOptions>(key: K, value: TranscriptionOptions[K] | undefined) =>
    onChange({ [key]: value } as Pick<TranscriptionOptions, K>);

  if (selection.kind === "folder") {
    const recursion = doc.createElement("div"); recursion.className = "st-option-field";
    const label = doc.createElement("label"); label.className = "st-option-label"; label.textContent = "Folder contents";
    const select = doc.createElement("select"); select.className = "dropdown"; select.setAttribute("aria-label", "Folder contents");
    select.id = `st-option-${Math.random().toString(36).slice(2)}`; label.htmlFor = select.id;
    for (const [v, text] of [["", "Use source default"], ["true", "Include subfolders"], ["false", "Only this folder"]]) {
      const item = doc.createElement("option"); item.value = v; item.textContent = text; select.append(item);
    }
    select.value = draft.recursive === undefined ? "" : String(draft.recursive);
    select.disabled = options.disabled === true;
    select.addEventListener("change", () => patch("recursive", select.value === "" ? undefined : select.value === "true"));
    recursion.append(label, select); details.append(recursion);
  }
  const choices = { ...draft.pageProcessors };
  for (const processor of options.processors ?? []) {
    const field = doc.createElement("div"); field.className = "st-option-field";
    const label = doc.createElement("label"); label.className = "st-option-label"; label.textContent = processor.name;
    const select = doc.createElement("select"); select.className = "dropdown";
    select.id = "st-run-" + processor.id; label.htmlFor = select.id;
    select.disabled = !!options.disabled;
    for (const [value, text] of [["", "Use source default"], ["on", "On for this run"], ["off", "Off for this run"]]) {
      const option = doc.createElement("option"); option.value = value; option.textContent = text; select.append(option);
    }
    const choice = choices[processor.id];
    select.value = choice ? choice.enabled ? "on" : "off" : "";
    select.addEventListener("change", () => {
      if (!select.value) delete choices[processor.id];
      else choices[processor.id] = { version: processor.version, enabled: select.value === "on" };
      patch("pageProcessors", Object.keys(choices).length ? {...choices} : undefined);
    });
    field.append(label, select); details.append(field);
  }
  if (options.allowOutputOverride) {
    const destination = doc.createElement("div"); destination.className = "st-option-field st-option-field-wide";
    const label = doc.createElement("label"); label.className = "st-option-label"; label.textContent = "Transcript folder";
    const input = doc.createElement("input"); input.className = "text-input"; input.type = "text"; input.value = draft.output ?? "";
    input.placeholder = "Use the default folder"; input.disabled = options.disabled === true;
    input.setAttribute("aria-label", "Transcript folder inside this vault");
    input.id = `st-option-${Math.random().toString(36).slice(2)}`; label.htmlFor = input.id;
    input.addEventListener("input", () => patch("output", input.value.trim() || undefined));
    const help = doc.createElement("p"); help.className = "st-option-description"; help.textContent = "Optional folder inside this vault. Leave blank to use the default destination.";
    help.id = `${input.id}-description`; input.setAttribute("aria-describedby", help.id);
    destination.append(label, input, help); details.append(destination);
  }
  const profileField = doc.createElement("div"); profileField.className = "st-option-field";
  const profileLabel = doc.createElement("label"); profileLabel.className = "st-option-label"; profileLabel.textContent = "Recognition profile";
  const profileSelect = doc.createElement("select"); profileSelect.className = "dropdown"; profileSelect.setAttribute("aria-label", "Recognition profile");
  profileSelect.id = `st-option-${Math.random().toString(36).slice(2)}`; profileLabel.htmlFor = profileSelect.id;
  const defaultProfile = doc.createElement("option"); defaultProfile.value = ""; defaultProfile.textContent = "Use default profile"; profileSelect.append(defaultProfile);
  for (const profile of profiles) { const item = doc.createElement("option"); item.value = profile.id; item.textContent = profile.name; profileSelect.append(item); }
  profileSelect.value = draft.profileId ?? ""; profileSelect.disabled = options.disabled === true;
  profileSelect.addEventListener("change", () => patch("profileId", profileSelect.value || undefined));
  profileField.append(profileLabel, profileSelect); details.append(profileField);

  const promptField = doc.createElement("div"); promptField.className = "st-run-options-prompt";
  const promptSelect = renderPromptFileSelect({ container: promptField, scope: "recognition", port: options.promptFiles,
    value: draft.promptFile, onChange: (promptFile) => patch("promptFile", promptFile) });
  if (promptSelect) promptSelect.disabled = options.disabled === true;
  details.append(promptField);
  container.append(details);
  return details;
}
