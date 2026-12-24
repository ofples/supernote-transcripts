import type { Plugin } from "obsidian";
import { installUI } from "../src/ui";
import { DEFAULT_COST_SETTINGS } from "../src/cost";
import { ExtensionRegistry } from "../src/extensions";
import { cleanupExtension } from "../src/builtins/cleanup";
import { equationsExtension } from "../src/builtins/equations";
import { diagramsExtension } from "../src/builtins/diagrams";
import { summaryExtension } from "../src/builtins/summary";
import { createExtensionUiHost } from "../src/extension-ui-host";

declare const FIXTURE_PLATFORM: "desktop" | "nomad";

const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const makeState = (source: string, ruleId: string, total: number, ready: number, status: string, paused = false, issue = false) => {
  const desired = Array.from({ length: total }, (_, index) => ({ id: `page-${index + 1}`, number: index + 1, fingerprint: `fixture-${source}-${index + 1}` }));
  const pages = Object.fromEntries(desired.slice(0, ready).map((page) => [page.id, { fingerprint: page.fingerprint, text: `Synthetic transcript for page ${page.number}.`, recipe: "fixture", number: page.number }]));
  return {
    id: `state-${source}`, source, ruleId, output: `Fixture Output/${source.split("/").at(-1)?.replace(/\.note$/i, "")}.md`, revision: "fixture-revision", order: desired.map((page) => page.id), desired, pages, status, paused,
    lastAutomaticCheck: "2026-10-18T10:00:00.000Z", lastFullCheck: "2026-10-17T10:00:00.000Z",
    ...(issue ? { pageIssues: { [desired.at(-1)!.id]: { fingerprint: desired.at(-1)!.fingerprint, number: desired.at(-1)!.number, status: "failed", kind: "incomplete", reason: "The synthetic response stopped before the page finished.", attempts: 1, updatedAt: "2026-10-15T00:00:00.000Z" } } } : {}),
  };
};

export default class StreamlinedUIFixture {
  async onload() {
    const root = FIXTURE_PLATFORM === "desktop" ? "C:/UX Fixture/Notes" : "/storage/emulated/0/Note/UX Fixture/Notes";
    const journal = `${root}/Journal`;
    const research = `${root}/Research`;
    const paths = {
      working: `${journal}/Reflection.note`,
      waitingA: `${journal}/Weekly.note`,
      waitingB: `${research}/Reflection.note`,
      paused: `${research}/Paused.note`,
      attention: `${research}/Failed.note`,
    };
    const general = { id: "general", name: "General", model: "gpt-6.1-sol", endpoint: "https://api.openai.com/v1/responses", prompt: "General fixture instructions.", glossaries: [] as string[], quality: "balanced" as const, preserveFormatting: true, formattingGuide: "Synthetic general formatting cues." };
    const researchProfile = { id: "research-profile", name: "Research", model: "gpt-5.6-sol", endpoint: "https://api.openai.com/v1/responses", prompt: "Research fixture instructions.", glossaries: ["Reference/Fixture glossary.md"], quality: "fast" as const };
    const config: any = {
      version: 1,
      promptFolder: "_supernote/Prompts",
      promptFiles: {
        recognition: { path: "_supernote/Prompts/Fixture recognition.md", id: "fixture-recognition" },
        cleanup: { path: "_supernote/Prompts/Fixture cleanup.md", id: "fixture-cleanup" },
        diagram: { path: "_supernote/Prompts/Fixture diagram.md", id: "fixture-diagram" },
        digest: { path: "_supernote/Prompts/Fixture digest.md", id: "fixture-digest" },
      },
      diagrams: { mode: "generate", preferGenerated: true },
      diagramImage: { endpoint: "https://fixture.invalid/images", model: "fixture-image-model", dailyLimit: 3 },
      profiles: [general, researchProfile],
      rules: [
        { id: "journal-source", enabled: true, source: journal, output: "Fixture Output/Journal", recursive: true, exclude: [], profileId: general.id, promptFiles: { cleanup: { path: "Reference/Formatting conventions.md" } }, diagrams: { mode: "extract" } },
        { id: "research-source", enabled: true, source: research, output: "Fixture Output/Research", recursive: true, exclude: [], profileId: researchProfile.id },
      ],
      intervalMinutes: 5, batchPages: 1, continuous: false, showPageHeadings: true,
    };
    const states: any = {
      [paths.working]: makeState(paths.working, "journal-source", 6, 2, "queued"),
      [paths.waitingA]: makeState(paths.waitingA, "journal-source", 5, 1, "queued"),
      [paths.waitingB]: makeState(paths.waitingB, "research-source", 4, 0, "queued"),
      [paths.paused]: makeState(paths.paused, "research-source", 3, 1, "queued", true),
      [paths.attention]: makeState(paths.attention, "research-source", 3, 1, "partial", false, true),
    };
    states[paths.working].pages["page-1"].recognition = {
      provider: "api", model: "fixture-model", quality: "fast", recognizedAt: "2026-11-20T00:00:00.000Z",
      promptHash: "fixture-prompt", glossaryHash: "fixture-glossary", diagramExtractionVersion: 1,
    };
    states[paths.working].pages["page-2"].recognition = {
      provider: "api", model: "fixture-model", quality: "fast", recognizedAt: "2026-11-20T00:00:00.000Z",
      promptHash: "fixture-prompt", glossaryHash: "fixture-glossary", diagramIssue: "Synthetic evidence could not be cropped; review the page and adjust the crop.",
    };
    const store: any = {
      version: 1, notebooks: states, history: [],
      sourceIssues: { "research-source": { source: `${research}/Unavailable.note`, reason: "Source could not be listed. Check its location and availability, then choose Update.", observedAt: "2026-10-15T00:00:00.000Z" } },
      queue: [
        { source: paths.waitingA, force: false, priority: 1 },
        { source: paths.working, force: false, priority: 0 },
        { source: paths.waitingB, force: false, priority: 3 },
        { source: paths.paused, force: false, priority: 2 },
      ],
    };
    const settings: any = { ...DEFAULT_COST_SETTINGS, prices: [] };
    const totals = { spentUsd: 0.0182, heldUsd: 0.004, requests: 4, pages: 7 };
    const costs: any = {
      startedAt: "2026-10-15T00:00:00.000Z", settings,
      day: { ...totals }, month: { ...totals }, run: { ...totals }, total: { ...totals },
      notebooks: [], models: [], recent: [], unconfirmed: 1,
    };
    const listeners = new Set<() => void>();
    const emit = () => listeners.forEach((listener) => listener());
    const promptSnapshot: any = { revisions: [
      { id: "cleanup-default", name: "Fixture cleanup", scope: "cleanup", text: "Preserve the original meaning.", revision: 1, createdAt: "2026-10-01T00:00:00.000Z" },
      { id: "cleanup-exact", name: "Exact cleanup run", scope: "cleanup", text: "Keep every quoted section verbatim.", revision: 2, createdAt: "2026-10-02T00:00:00.000Z" },
      { id: "recognition-default", name: "Fixture recognition", scope: "recognition", text: "Read the handwriting accurately.", revision: 1, createdAt: "2026-10-01T00:00:00.000Z" },
      { id: "recognition-exact", name: "Exact fixture run", scope: "recognition", text: "Use the exact fixture instructions.", revision: 2, createdAt: "2026-10-02T00:00:00.000Z" },
    ], defaults: { cleanup: { id: "cleanup-default", revision: 1 }, recognition: { id: "recognition-default", revision: 1 } } };
    const promptLibrary: any = {
      getSnapshot: () => copy(promptSnapshot),
      async save(draft: any, expectedRevision: number) { promptSnapshot.revisions.push({ ...draft, revision: expectedRevision + 1, createdAt: "2026-10-02T00:00:00.000Z" }); },
      async duplicate(ref: any, name: string) {
        const saved = promptSnapshot.revisions.find((revision: any) => revision.id === ref.id && revision.revision === ref.revision);
        if (!saved) throw Error("Fixture prompt revision is unavailable.");
        promptSnapshot.revisions.push({ ...saved, id: crypto.randomUUID(), name, revision: 1 });
      },
      async setDefault(scope: string, ref?: any) {
        if (ref) promptSnapshot.defaults[scope] = copy(ref);
        else delete promptSnapshot.defaults[scope];
        if (scope === "cleanup") {
          const saved = ref && promptSnapshot.revisions.find((revision: any) => revision.id === ref.id && revision.revision === ref.revision);
          config.cleanupPrompt = saved?.text;
        }
      },
    };
    const promptSnapshotFiles: any = {
      folder: config.promptFolder,
      files: [
        { id: "fixture-recognition", path: "_supernote/Prompts/Fixture recognition.md", name: "Fixture recognition", scope: "recognition", text: "Read handwriting accurately.", hash: "fixture-recognition-hash" },
        { id: "fixture-cleanup", path: "_supernote/Prompts/Fixture cleanup.md", name: "Fixture cleanup", scope: "cleanup", text: "Preserve original meaning.", hash: "fixture-cleanup-hash" },
        { id: "fixture-diagram", path: "_supernote/Prompts/Fixture diagram.md", name: "Fixture diagram", scope: "diagram", text: "Keep diagram labels legible.", hash: "fixture-diagram-hash" },
        { id: "fixture-digest", path: "_supernote/Prompts/Fixture digest.md", name: "Fixture digest", scope: "digest", text: "Summarize only supplied excerpts and retain supplied source links.", hash: "fixture-digest-hash" },
        { id: "fixture-digest-alternate", path: "Reference/Alternate digest.md", name: "Alternate digest", scope: "digest", text: "Synthetic alternate Digest instructions.", hash: "fixture-digest-alternate-hash" },
      ],
      allFiles: [
        { path: "_supernote/Prompts/Fixture recognition.md", name: "Fixture recognition" },
        { path: "_supernote/Prompts/Fixture cleanup.md", name: "Fixture cleanup" },
        { path: "_supernote/Prompts/Fixture diagram.md", name: "Fixture diagram" },
        { path: "_supernote/Prompts/Fixture digest.md", name: "Fixture digest" },
        { path: "Reference/Alternate digest.md", name: "Alternate digest" },
        { path: "Reference/Fixture glossary.md", name: "Fixture glossary" },
        { path: "Journal/Fixture glossary.md", name: "Fixture glossary" },
        { path: "Reference/Formatting conventions.md", name: "Formatting conventions" },
      ],
      issues: [{ path: "_supernote/Prompts/Broken note.md", message: "Prompt note frontmatter could not be parsed safely." }],
      defaults: copy(config.promptFiles),
    };
    const promptFiles: any = {
      async getSnapshot() {
        if ((window as any).__promptFilesFailure) throw new Error("Synthetic prompt file listing failure.");
        return copy(promptSnapshotFiles);
      },
      async create(scope: string, name?: string) {
        const label = name?.trim() || `New ${scope} prompt`;
        const ref = { path: `${promptSnapshotFiles.folder}/${label}.md`, id: `new-${scope}-${Date.now()}` };
        promptSnapshotFiles.files.push({ ...ref, name: label, scope, text: "", hash: "fixture-new-hash" });
        promptSnapshotFiles.allFiles.push({ path: ref.path, name: label });
        counters.promptCreated = (counters.promptCreated ?? 0) + 1;
        return ref;
      },
      async choose(scope: string, path: string, ruleId?: string) {
        if (ruleId) {
          const rule = config.rules.find((item: any) => item.id === ruleId);
          if (rule) rule.promptFiles = { ...(rule.promptFiles ?? {}), [scope]: { path } };
        } else {
          config.promptFiles[scope] = { path };
          promptSnapshotFiles.defaults[scope] = { path };
        }
        counters.promptChoices = (counters.promptChoices ?? 0) + 1;
      },
      async open(path: string) { counters.openedOutputs.push(path); },
      async moveLibrary(folder: string) { promptSnapshotFiles.folder = folder; config.promptFolder = folder; counters.promptFolderMoves = (counters.promptFolderMoves ?? 0) + 1; },
    };
    const fixtureDiagrams: any[] = [{
      id: "fixture-diagram-1", pageId: "page-1", fingerprint: "fixture-diagram-fingerprint",
      bounds: [0.12, 0.18, 0.62, 0.48], originalPath: "_supernote/Diagrams/page-1-original.png",
      generatedPath: "_supernote/Diagrams/page-1-generated.png", selected: "original", jobId: "fixture-image-job",
    }];
    let storagePrefs = { hideInExplorer: true, excludeFromSearch: true };
    const counters: any = {
      saveConfig: 0, saveCostSettings: 0, update: 0, pause: 0, resume: 0,
      sourceRegistrations: [] as Array<{ path: string; kind: "file" | "folder"; status: string }>,
      transcriptionSelections: [] as Array<{ path: string; kind: "file" | "folder"; options?: any }>,
      cleanupEstimates: [] as Array<{ source: string; options: any }>,
      cleanupRuns: [] as Array<{ source: string; options: any }>,
      reprocessRuns: [] as Array<{ source: string; range: string; outdatedOnly: boolean }>,
      openedOutputs: [] as string[],
      recognitionNow: [] as Array<{ source?: string; ruleId?: string }>,
      prioritize: [] as string[], sourcePause: [] as { id: string; paused: boolean }[],
      notebookPause: [] as { source: string; paused: boolean }[], retry: [] as string[],
      retryPage: [] as { source: string; pageId: string }[], skipPage: [] as { source: string; pageId: string }[],
      connectSubscription: 0, disconnectSubscription: 0, finishSubscriptionLogin: 0,
      cancelSubscriptionPairing: 0,
      startSubscriptionPairing: 0, stopSubscriptionPairing: 0,
      pairSubscriptionDesktop: [] as { address: string; code: string }[],
      discoverSubscriptionDesktops: 0,
      setStoragePreferences: 0,
      saveDigestWorkflowSettings: 0,
      generateDigest: [] as any[],
      retryDigestRun: [] as any[],
    };
    const actionOrder = () => [...store.queue].sort((a: any, b: any) => (b.priority ?? 0) - (a.priority ?? 0));
    const controller: any = {
      platform: FIXTURE_PLATFORM,
      promptLibrary,
      promptFiles,
      diagramImageSettings: config.diagramImage,
      diagramImageApiKey: "",
      provider: "api",
      concurrency: FIXTURE_PLATFORM === "desktop" ? 4 : 1,
      showPageHeadings: false,
      config, store, costs, progress: {
        stage: "Waiting for AI", detail: "Synthetic fixture is paused before generation.", checked: 5, total: 21, recognized: 0, reused: 7, pending: 14,
        running: true, paused: false, activeSource: paths.working,
        activePage: { source: paths.working, number: 3, total: 6 }, activePages: [3],
      },
      apiKey: "fixture-only-key", aiEnabled: false, autoEnabled: false,
      dailyDigestSettings: { enabled: true, folder: "Supernote Transcripts/Daily Digests", hour: 7 },
      dailyDigestStatus: { running: false, message: "Daily digest needs attention.", issue: "Previous digest could not be written." },
      async retryDailyDigest() { counters.retryDailyDigest = (counters.retryDailyDigest ?? 0) + 1; },
      digestWorkflowSettings: {
        mode: "ai", ruleIds: [], period: "yesterday", folder: "Daily Digests", refresh: "none",
        schedule: { enabled: false, hour: 19, minute: 0, weekdays: [0, 1, 2, 3, 4, 5, 6], missed: "run" },
      },
      digestRefreshOptions: [
        { value: "none", label: "No refresh", available: true },
        { value: "local", label: "Refresh local files", available: true },
        { value: "cloud", label: "Refresh cloud files", available: false, reason: "This Cloud Sync version has no safe download-only refresh hook. Sync separately, then use saved transcripts." },
        { value: "wifi", label: "Refresh over Wi-Fi", available: false, reason: "This Cloud Sync version has no safe download-only refresh hook. Sync separately, then use saved transcripts." },
      ],
      digestWorkflowStatus: { running: false, runs: [] as any[] },
      subscriptionStatus: { connected: true, status: "Synthetic fixture account" },
      subscriptionPairing: undefined as undefined | { code: string; addresses: string[]; status: string; expiresAt: number },
      discoveryResults: [] as { address: string }[],
      discoveryError: undefined as string | undefined,
      discoveryDeferred: false,
      discoveryResolve: undefined as undefined | ((value: { address: string }[]) => void),
      subscriptionUsage: {
        requests: 12, pages: 18, inputTokens: 3200, outputTokens: 1100, unconfirmed: 1,
        todayRequests: 3, dailyLimit: 30, day: "2026-10-15",
        bySource: [
          { source: "Reflection.note", model: "gpt-6.1-sol", requests: 5, pages: 8, inputTokens: 1800, outputTokens: 600 },
          { source: "Weekly.note", model: "gpt-5.6-sol", requests: 7, pages: 10, inputTokens: 1400, outputTokens: 500 },
        ],
      },
      subscriptionAccount: { tokens: { accessToken: "fixture-access", refreshToken: "fixture-refresh" }, config: copy(config) },
      actionCounters: counters,
      storagePreferences() { return copy(storagePrefs); },
      setStoragePreferences: async (next: { hideInExplorer: boolean; excludeFromSearch: boolean }) => {
        counters.setStoragePreferences++;
        storagePrefs = copy(next);
        emit();
      },
      saveDigestWorkflowSettings: async (next: any) => {
        counters.saveDigestWorkflowSettings++;
        counters.saveConfig++;
        controller.digestWorkflowSettings = copy(next);
        emit();
      },
      generateDigest: async (options: any) => {
        counters.generateDigest.push(copy(options));
        const now = new Date().toISOString();
        const range = options.period === "custom"
          ? { from: options.from, to: options.to }
          : { from: "2026-11-29", to: "2026-11-29" };
        const run = { id: `fixture-digest-${counters.generateDigest.length}`, settings: copy({ ...controller.digestWorkflowSettings, ...options }), range,
          stage: "complete", createdAt: now, updatedAt: now, path: `${options.folder}/2026-11-29 Digest.md`, issues: [],
          sourceCount: 1, hasGenerated: options.mode === "ai", warnings: ["Synthetic coverage warning."] };
        controller.digestWorkflowStatus.runs.unshift(run);
        emit();
        return copy(run);
      },
      retryDigestRun: async (id: string, options: any = {}) => {
        counters.retryDigestRun.push({ id, options: copy(options) });
        emit();
      },
      notify: emit,
      setProvider(provider: "api" | "subscription") { controller.provider = provider; emit(); },
      connectSubscription: async () => { counters.connectSubscription++; emit(); },
      disconnectSubscription: async () => { counters.disconnectSubscription++; emit(); },
      finishSubscriptionLogin: async () => { counters.finishSubscriptionLogin++; emit(); },
      cancelSubscriptionPairing: async () => {
        counters.cancelSubscriptionPairing++;
        controller.subscriptionStatus = { ...controller.subscriptionStatus, pairingPending: false, status: "Sign-in cancelled." };
        emit();
      },
      startSubscriptionPairing: async () => {
        counters.startSubscriptionPairing++;
        controller.subscriptionPairing = {
          code: "23456789ABCDEFGHJKLM",
          addresses: ["192.168.1.40:19457", "10.0.0.8:19457"],
          status: "Waiting for the Nomad to connect…",
          expiresAt: Date.now() + 600000,
        };
        emit();
      },
      stopSubscriptionPairing: async () => {
        counters.stopSubscriptionPairing++;
        controller.subscriptionPairing = undefined;
        emit();
      },
      pairSubscriptionDesktop: async (address: string, code: string) => {
        counters.pairSubscriptionDesktop.push({ address, code });
        emit();
      },
      discoverSubscriptionDesktops: async () => {
        counters.discoverSubscriptionDesktops++;
        if (controller.discoveryDeferred) return await new Promise<{ address: string }[]>((resolve) => { controller.discoveryResolve = resolve; });
        if (controller.discoveryError) throw new Error(controller.discoveryError);
        return copy(controller.discoveryResults);
      },
      resolveDiscovery(value: { address: string }[]) { controller.discoveryResolve?.(copy(value)); controller.discoveryResolve = undefined; },
      setSubscriptionStatus(status: any) { controller.subscriptionStatus = status; emit(); },
      get queueView() {
        const waiting = actionOrder().filter((task: any) => task.source !== paths.working && !controller.isPaused(task.source)).map((task: any) => task.source);
        const paused = actionOrder().filter((task: any) => task.source !== paths.working && controller.isPaused(task.source)).map((task: any) => task.source);
        return { working: controller.progress.running ? { source: paths.working, stage: "Waiting for AI", number: 3, total: 6 } : undefined, waiting, paused, attention: [paths.attention] };
      },
      isPaused(source: string) {
        const state = store.notebooks[source];
        const rule = config.rules.find((item: any) => item.id === state?.ruleId);
        return !!(state?.paused || rule?.paused);
      },
      queueEstimate(source?: string) {
        const state = source ? store.notebooks[source] : undefined;
        const pages = state ? Math.max(0, state.desired.length - Object.keys(state.pages).length) : 14;
        return controller.provider === "subscription"
          ? { pages, requests: Math.max(1, Math.ceil(pages / 3)), seconds: 240, samples: 8, provisional: false }
          : { pages, requests: Math.max(1, Math.ceil(pages / 2)), usd: 0.0127, reservationUsd: 0.019, samples: 8, provisional: false };
      },
      subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); },
      saveConfig: async () => { counters.saveConfig++; emit(); },
      saveCostSettings: async (next: any) => { counters.saveCostSettings++; costs.settings = copy(next); emit(); },
      resolveUnconfirmedCosts: async () => { costs.unconfirmed = 0; emit(); },
      listModels: async () => [
        { id: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
        { id: "gpt-5.6-sol", name: "GPT-5.6 Sol" },
        { id: "gpt-6-luna", name: "GPT-6 Luna" },
      ],
      listSharedMirrors: async () => [{ id: "fixture-journal", name: "Fixture journal" }, { id: "fixture-research", name: "Fixture research" }],
      listNotebookChoices: async (rule: any) => Object.values(states).filter((state: any) => state.source.startsWith(`${rule.source}/`)).map((state: any) => ({ source: state.source, relative: state.source.slice(rule.source.length + 1), existingTranscripts: [] })),
      prioritizeNotebook: async (source: string) => {
        counters.prioritize.push(source);
        const max = Math.max(0, ...store.queue.map((task: any) => task.priority ?? 0));
        const task = store.queue.find((item: any) => item.source === source);
        if (task) task.priority = max + 1;
        emit();
      },
      setSourcePaused: async (id: string, paused: boolean) => {
        counters.sourcePause.push({ id, paused });
        const rule = config.rules.find((item: any) => item.id === id);
        if (rule) rule.paused = paused;
        emit();
      },
      setNotebookPaused: async (source: string, paused: boolean) => {
        counters.notebookPause.push({ source, paused });
        if (store.notebooks[source]) store.notebooks[source].paused = paused;
        emit();
      },
      resumeNotebook: async (source: string) => {
        counters.notebookPause.push({ source, paused: false });
        if (store.notebooks[source]) store.notebooks[source].paused = false;
        emit();
      },
      resumeSourceFolder: async (id: string) => {
        counters.sourcePause.push({ id, paused: false });
        const rule = config.rules.find((item: any) => item.id === id);
        if (rule) rule.paused = false;
        emit();
      },
      requestRecognitionNow: async (target: { source?: string; ruleId?: string }) => {
        counters.recognitionNow.push(copy(target));
        let source = target.source;
        if (!source && target.ruleId) {
          const rule = config.rules.find((item: any) => item.id === target.ruleId);
          if (rule) source = rule.source.toLowerCase().endsWith(".note") ? rule.source : `${rule.source}/New fixture notebook.note`;
        }
        if (source) {
          const rule = config.rules.find((item: any) => item.id === target.ruleId) ??
            (store.notebooks[source]?.ruleId && config.rules.find((item: any) => item.id === store.notebooks[source].ruleId)) ??
            config.rules.find((item: any) => item.source === source || (item.recursive && source!.startsWith(`${item.source}/`)));
          if (rule && !store.notebooks[source]) store.notebooks[source] = makeState(source, rule.id, 2, 0, "queued");
          const task = store.queue.find((item: any) => item.source === source);
          if (task) task.manual = true;
          else store.queue.push({ source, force: false, manual: true, priority: 10 });
          controller.progress.manualSources = [...new Set([...(controller.progress.manualSources ?? []), source])];
        }
        emit();
      },
      excludeNotebook: async () => { throw new Error("Excluded in synthetic fixture."); },
      update: async () => { counters.update++; throw new Error("Synthetic fixture blocks all recognition."); },
      registerSource: async (selection: { path: string; kind: "file" | "folder" }) => {
        const path = selection.path.replace(/\\/g, "/").replace(/\/+$/, "");
        const exact = config.rules.find((rule: any) => rule.source.replace(/\\/g, "/").replace(/\/+$/, "") === path);
        if (exact) {
          counters.sourceRegistrations.push({ ...selection, status: "existing" });
          return { status: "existing", ruleId: exact.id };
        }
        const owner = config.rules.find((rule: any) => path.startsWith(`${rule.source.replace(/\\/g, "/").replace(/\/+$/, "")}/`));
        if (owner) {
          counters.sourceRegistrations.push({ ...selection, status: "overlap" });
          return { status: "overlap", ruleId: owner.id };
        }
        const rule = { id: `added-${config.rules.length}`, enabled: true, source: path,
          output: "Fixture Output/Added", recursive: selection.kind === "folder", exclude: [], profileId: general.id, autoRecognize: false };
        config.rules.push(rule);
        counters.sourceRegistrations.push({ ...selection, status: "added" });
        emit();
        return { status: "added", ruleId: rule.id };
      },
      transcribeSelection: async (selection: { path: string; kind: "file" | "folder" }, options?: any) => {
        counters.transcriptionSelections.push({ ...copy(selection), options: copy(options ?? {}) });
      },
      cleanupEstimate: (source: string, options: any) => {
        counters.cleanupEstimates.push({ source, options: copy(options) });
        return { pages: 6, requests: 1, usd: 0.001, provisional: false };
      },
      cleanupDocument: async (source: string, options: any) => { counters.cleanupRuns.push({ source, options: copy(options) }); },
      pageSelectionPreview: async (source: string, start: number, count: number) =>
        store.notebooks[source].desired.slice(start - 1, start - 1 + count).map((page: any) => ({
          number: page.number, text: `Fixture page ${page.number}`, origin: "recognized",
        })),
      reprocessEstimate: (_source: string, range: string) => range ? { pages: 1, requests: 1, usd: 0.001, provisional: false } : undefined,
      reprocessPages: async (source: string, range: string, outdatedOnly: boolean) => {
        counters.reprocessRuns.push({ source, range, outdatedOnly });
      },
      pause() { counters.pause++; controller.progress.paused = true; controller.progress.running = false; emit(); },
      resume: async () => { counters.resume++; controller.progress.paused = false; controller.progress.running = false; emit(); },
      retry: async () => { counters.retry.push("all"); emit(); },
      retryNotebook: async (source: string) => { counters.retry.push(source); emit(); },
      retryPage: async (source: string, pageId: string) => { counters.retryPage.push({ source, pageId }); delete store.notebooks[source]?.pageIssues?.[pageId]; store.notebooks[source].status = "queued"; emit(); },
      skipPage: async (source: string, pageId: string) => { counters.skipPage.push({ source, pageId }); const issue = store.notebooks[source]?.pageIssues?.[pageId]; if (issue) issue.status = "skipped"; emit(); },
      preview: async (_source: string, page: number) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800"><rect width="600" height="800" fill="#eee"/><text x="40" y="80" font-size="36">Synthetic page ${page}</text><rect x="80" y="220" width="380" height="260" fill="#fff" stroke="#333" stroke-width="4"/><path d="M120 420 L260 280 L400 420" fill="none" stroke="#007acc" stroke-width="8"/></svg>`)}`,
      diagramEntries: (source: string) => source === paths.working ? copy(fixtureDiagrams) : [],
      selectDiagramVersion: async (_source: string, _pageId: string, id: string, version: "original" | "generated") => {
        const item = fixtureDiagrams.find((entry) => entry.id === id);
        if (item) item.selected = version;
        counters.diagramVersionSelections = (counters.diagramVersionSelections ?? 0) + 1;
        emit();
      },
      adjustDiagramCrop: async (_source: string, _pageId: string, id: string, bounds: [number, number, number, number]) => {
        const item = fixtureDiagrams.find((entry) => entry.id === id);
        if (item) item.bounds = copy(bounds);
        counters.diagramCropAdjustments = (counters.diagramCropAdjustments ?? 0) + 1;
        emit();
      },
      retryDiagram: async () => { counters.diagramRetries = (counters.diagramRetries ?? 0) + 1; emit(); },
      saveDiagramImageSettings: (value: any) => { config.diagramImage = copy(value); controller.diagramImageSettings = copy(value); },
      manual: async () => { throw new Error("Recognition disabled in the synthetic fixture."); },
      openOutput: async (path: string) => { counters.openedOutputs.push(path); },
    };
    // The extension fixture is opt-in so the historical fixture remains byte-for-byte
    // equivalent in its default UI mode.
    const extensionMode = new URLSearchParams(location.search).get("extensions") === "1";
    const extensionFixture: any = { enabled: extensionMode, counters: { actions: [], processSource: [], viewCleanup: 0, lifecycleAborted: false } };
    if (extensionMode) {
      controller.progress.running = false;
      controller.progress.stage = "Ready";
      delete controller.progress.activeSource;
      delete controller.progress.activePage;
      controller.progress.activePages = [];
      controller.aiEnabled = true;
      const completed = store.notebooks[paths.working];
      for (const page of completed.desired) completed.pages[page.id] ??= { fingerprint: page.fingerprint, text: `Synthetic transcript for page ${page.number}.`, recipe: "fixture", number: page.number };
      completed.pageIssues = undefined;
      completed.status = "current";
      store.queue = store.queue.filter((entry:any)=>entry.source!==paths.working);
      const registry = new ExtensionRegistry();
      registry.register(cleanupExtension, true);
      registry.register(diagramsExtension, true);
      registry.register(equationsExtension, true);
      registry.register(summaryExtension, true);
      const mathFeature: any = {
        id: "fixture-math", version: "1", name: "Math notation", kind: "source", output: "copy",
        defaults: { notation: "unicode", includeSteps: false, label: "default" },
        prepare: () => "Synthetic only.",
        ui: {
          settings: { placements: ["settings", "source-settings"], title: "Math notation", prompt: { label: "Math prompt note", scope: "recognition" }, fields: [
            { key: "notation", label: "Notation style", type: "select", options: [{ value: "unicode", label: "Unicode" }, { value: "latex", label: "LaTeX" }], placements: ["settings", "source-settings"] },
            { key: "includeSteps", label: "Include derivation steps", type: "boolean", placements: ["settings", "source-settings"] },
            { key: "label", label: "Display label", type: "text", maxLength: 80, placements: ["settings", "source-settings"] },
          ] },
          settingsViews: [{ id: "notation-reference", title: "Notation reference", description: "Synthetic settings view for lifecycle acceptance.", render(container: HTMLElement, context: any) {
            const input = document.createElement("input"); input.type = "text"; container.appendChild(input);
            input.setAttribute("aria-label", "Notation draft");
            input.value = String(context.configuration.settings?.reference ?? "");
            const status = document.createElement("span"); status.textContent = "Draft only"; container.appendChild(status);
            input.addEventListener("input", () => { status.setText("Draft changed"); context.update({ ...context.configuration, settings: { ...context.configuration.settings, reference: input.value } }); });
            context.signal.addEventListener("abort", () => { extensionFixture.counters.lifecycleAborted = true; }, { once: true });
            return () => { extensionFixture.counters.viewCleanup++; };
          } }],
          actions: [{ id: "inspect-source", label: "Inspect source", placements: ["source-row", "details", "source-settings"], requires: ["file"], run(context: any) { extensionFixture.counters.actions.push({ view: context.view, source: context.source }); } }],
        },
      };
      registry.register(mathFeature);
      const fixtureAbort = new AbortController();
      let fixtureDisposed = false;
      controller.config.extensions = {};
      controller.extensionUi = createExtensionUiHost({ registry, config: () => controller.config, notebook: (source: string) => controller.store.notebooks[source],
        format: (source: string) => /\.note$/i.test(source) ? "supernote" : undefined, busy: () => !!controller.progress.running, canQueue: () => !!controller.queueOperation,
        aiEnabled: () => !!controller.aiEnabled, blocked: () => undefined, disposed: () => fixtureDisposed, signal: fixtureAbort.signal,
        processSource: async (id: string, source: string, options: any) => { extensionFixture.counters.processSource.push({ id, source, options: copy(options ?? {}) }); } });
      extensionFixture.registry = registry;
      extensionFixture.dispose = () => { fixtureDisposed = true; fixtureAbort.abort(); };
      (window as any).__extensionUiFixture = extensionFixture;
    }
    const mockFolders: Record<string, { folders: string[]; files: string[] }> = {
      "": { folders: ["Fixture Output", "Reference", "_supernote"], files: [] },
      "_supernote": { folders: ["Prompts", "Diagrams"], files: [] },
      "_supernote/Prompts": { folders: [], files: [] },
      "_supernote/Diagrams": { folders: [], files: [] },
      "Fixture Output": { folders: ["Journal", "Research"], files: [] },
      "Reference": { folders: [], files: ["Reference/Fixture glossary.md"] },
    };
    const mockEntries = (path: string) => {
      if ((window as any).__streamlinedListingFailure === path) throw new Error("Synthetic folder is unavailable.");
      const normalized = path.replace(/\\/g, "/").replace(/\/$/, "");
      const names: Record<string, Array<{ name: string; kind: "directory" | "file" }>> = {
        "/storage/emulated/0/Note": [{ name: "UX Fixture", kind: "directory" }],
        "/storage/emulated/0/Note/UX Fixture": [{ name: "Notes", kind: "directory" }],
        [root]: [{ name: "Archive", kind: "directory" }, { name: "Extra", kind: "directory" }, { name: "Journal", kind: "directory" }, { name: "Loose", kind: "directory" }, { name: "Research", kind: "directory" }, { name: "Unavailable", kind: "directory" }, { name: "Root notebook.note", kind: "file" }],
        [`${root}/Archive`]: [],
        [`${root}/Extra`]: [{ name: "New fixture notebook.note", kind: "file" }, { name: "Daily.pdf", kind: "file" }, { name: "Scan.png", kind: "file" }, { name: "Portrait.jpg", kind: "file" }, { name: "Photo.jpeg", kind: "file" }, { name: "Page.webp", kind: "file" }],
        [`${root}/Loose`]: [{ name: "Loose notebook.note", kind: "file" }],
        [journal]: [{ name: "Reflection.note", kind: "file" }, { name: "Weekly.note", kind: "file" }],
        [research]: [{ name: "Reflection.note", kind: "file" }, { name: "Paused.note", kind: "file" }, { name: "Failed.note", kind: "file" }],
        [`${root}/Journal`]: [{ name: "Reflection.note", kind: "file" }, { name: "Weekly.note", kind: "file" }],
        [`${root}/Research`]: [{ name: "Reflection.note", kind: "file" }, { name: "Paused.note", kind: "file" }, { name: "Failed.note", kind: "file" }],
      };
      return (names[normalized] ?? []).map((item) => ({ name: item.name, isDirectory: () => item.kind === "directory", isFile: () => item.kind === "file" }));
    };
    const adapter: any = {
      basePath: FIXTURE_PLATFORM === "desktop" ? "C:/UX Fixture" : root,
      async list(path: string) { return copy(mockFolders[path.replace(/^\//, "")] ?? { folders: [], files: [] }); },
      fs: { async readdir(path: string) { return mockEntries(path); }, async stat(path: string) { return { type: /\.(?:note|pdf|png|jpe?g|webp)$/i.test(path) ? "file" : "directory" }; } },
      getFullPath(path: string) { return `C:/UX Fixture/${path}`; },
      getResourcePath(path: string) {
        const refined = path.endsWith("-generated.png");
        const drawing = refined
          ? `<g fill="#e4f1ee" stroke="#38786a" stroke-width="3"><rect x="134" y="32" width="212" height="72" rx="12"/><rect x="20" y="211" width="194" height="72" rx="12"/><rect x="266" y="211" width="194" height="72" rx="12"/></g>
            <path d="M240 104V155H117V199m123-44H363V199m-258-12 12 13 12-13m222 0 12 13 12-13" stroke="#38786a" stroke-width="4" fill="none"/> `
          : `<path d="M124 42Q233 31 352 30L344 101Q258 105 130 109L124 40 M23 218L206 204L215 276L27 287Z M272 206Q405 213 461 208L451 288L267 281Z M232 110Q198 164 107 196M113 179L105 197L128 198M244 109Q274 165 368 194M356 177L369 195L349 198" stroke="#385779" stroke-linecap="round" stroke-linejoin="round" stroke-width="4" fill="none"/>`;
        const labels = [["Ideas",240,78],["Explore",117,257],["Build",363,257]].map(([label,x,y],i) =>
          `<text x="${x}" y="${y}" transform="rotate(${refined ? 0 : [-4,-6,3][i]} ${x} ${y})">${label}</text>`).join("");
        return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320"><rect width="100%" height="100%" fill="${refined ? "#fff" : "#f6f1e8"}"/>${drawing}<g font-family="${refined ? "Segoe UI" : "Comic Sans MS, cursive"}" text-anchor="middle" font-size="32" fill="${refined ? "#244f46" : "#385779"}">${labels}</g></svg>`)}`;
      },
    };
    const workspaceEvents = new Map<string, (...args: any[]) => void>();
    const app: any = {
      vault: {
        adapter,
        getName: () => "Streamlined UI Fixture",
        getAbstractFileByPath(path: string) {
          const normalized = path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
          return Object.prototype.hasOwnProperty.call(mockFolders, normalized) ? { path: normalized, type: "folder" } : null;
        },
        async createFolder(path: string) {
          const normalized = path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
          if (!normalized || Object.prototype.hasOwnProperty.call(mockFolders, normalized)) throw new Error("A file or folder with that name already exists here.");
          const slash = normalized.lastIndexOf("/"), parent = slash < 0 ? "" : normalized.slice(0, slash), name = normalized.slice(slash + 1);
          const parentEntry = mockFolders[parent];
          if (!parentEntry) throw new Error("Parent folder is unavailable in the synthetic fixture.");
          parentEntry.folders.push(name);
          mockFolders[normalized] = { folders: [], files: [] };
        },
      },
      commands: { executeCommandById: () => false },
      workspace: { on: (name: string, callback: (...args: any[]) => void) => { workspaceEvents.set(name, callback); return {}; } },
    };
    const commands = new Map<string, { callback: () => void }>();
    const statusBarItem = document.createElement("div");
    const registered: Array<() => void> = [];
    let settingTab: any;
    const plugin: any = {
      app,
      register(disposer: () => void) { registered.push(disposer); },
      registerEvent() {},
      addSettingTab(tab: any) { settingTab = tab; },
      addCommand(command: any) { commands.set(command.id, command); },
      addRibbonIcon() {},
      addStatusBarItem() { return statusBarItem; },
    };
    (window as any).__bootStreamlinedFixture = async () => {
      (window as any).require = (name: string) => name === "fs" ? { promises: adapter.fs } : name === "process" ? { cwd: () => root } : undefined;
      installUI(plugin as Plugin, controller);
      commands.get("open")?.callback();
      (window as any).__streamlinedFixture = { controller, commands, paths, registered, platform: FIXTURE_PLATFORM, app, workspaceEvents, workspaceEventNames: [...workspaceEvents.keys()], statusBarItem, get settingTab() { return settingTab; } };
      return (window as any).__streamlinedFixture;
    };
    (window as any).__streamlinedFixtureNotices = [];
    (window as any).__streamlinedListingFailure = "";
    (window as any).__promptFilesFailure = false;
  }
}




