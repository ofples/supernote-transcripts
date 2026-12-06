import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
await mkdir(`${root}test-artifacts`, { recursive: true });
await build({
  stdin: {
    contents: [
      "export * from './src/extension-ui-host';",
      "export { ExtensionRegistry } from './src/extensions';",
      "export { diagramsExtension } from './src/builtins/diagrams';",
      "export { cleanupExtension } from './src/builtins/cleanup';",
      "export { summaryExtension } from './src/builtins/summary';",
    ].join("\n"),
    resolveDir: root,
  },
  bundle: true, format: "esm", outfile: `${root}test-artifacts/extension-ui-host-test.mjs`,
});
const { ExtensionRegistry, createExtensionUiHost, diagramsExtension, cleanupExtension, summaryExtension } = await import(
  "../test-artifacts/extension-ui-host-test.mjs"
);

const source = "Notes/Day.note";
const settings = { view: "settings" };
const sourceSettings = { view: "source-settings", ruleId: "rule", source: "Notes" };
const details = { view: "details", ruleId: "rule", source };
const row = { ...details, view: "source-row" };
const feature = (id, extra = {}) => ({ id, name: id, version: "1", kind: "source", output: "copy", prepare: () => "", ...extra });
const settingsFeature = id => feature(id, { ui: { settings: { placements: ["settings", "source-settings"] } } });
const prompt = label => ({ path: `Prompts/${label}.md` });
const property = options => ({ settings: options });
const change = (id, options, extra) => ({ id, configuration: property(options), ...extra });

function fixture() {
  const rule = { id: "rule", source: "Notes" };
  const config = { rules: [rule] };
  const state = {
    ruleId: rule.id, output: "Transcripts/Day.md",
    desired: [{ id: "1", number: 1, fingerprint: "current" }],
    pages: { 1: { fingerprint: "current" } },
  };
  const flags = { busy: false, ai: true, blocked: undefined };
  const close = new AbortController();
  const registry = new ExtensionRegistry();
  const dispatches = [];
  const host = createExtensionUiHost({
    registry, config: () => config, notebook: path => path === source ? state : undefined,
    format: path => path.endsWith(".note") ? "supernote" : undefined,
    busy: () => flags.busy, aiEnabled: () => flags.ai, blocked: () => flags.blocked,
    disposed: () => false, signal: close.signal,
    processSource: async (...args) => { dispatches.push(args); },
  });
  const item = (context, id) => host.snapshot(context).find(value => value.id === id);
  return { host, item, registry, rule, config, state, flags, close, dispatches };
}

test("global and source snapshots resolve legacy built-in overrides and visible placements", () => {
  const { registry, config, rule, item } = fixture();
  registry.register(diagramsExtension, true);
  registry.register(cleanupExtension, true);
  registry.register(summaryExtension, true);
  config.diagrams = { mode: "generate", prompt: prompt("Diagram") };
  config.promptFiles = { cleanup: prompt("Cleanup") };
  config.cleanupPrompt = "Keep the author’s wording";
  rule.diagrams = { preferGenerated: true };
  rule.promptFiles = { cleanup: prompt("Source cleanup") };

  const global = item(settings, "diagrams");
  assert.equal(global.settings.title, "Diagrams");
  assert.deepEqual(global.inheritedConfiguration.settings, { mode: "off", preferGenerated: false });
  assert.deepEqual(global.configuration, { settings: { mode: "generate", preferGenerated: false }, promptFile: prompt("Diagram") });
  const local = item(sourceSettings, "diagrams");
  assert.deepEqual(local.inheritedConfiguration, global.configuration);
  assert.deepEqual(local.localConfiguration, property({ preferGenerated: true }));
  assert.deepEqual(local.configuration, { settings: { mode: "generate", preferGenerated: true }, promptFile: prompt("Diagram") });
  assert.deepEqual(local.actions, []);
  assert.deepEqual(item(sourceSettings, "cleanup").configuration, {
    settings: { instructions: config.cleanupPrompt }, promptFile: prompt("Source cleanup"),
  });
  assert.equal(item(details, "diagrams").settings, undefined);
  assert.equal(item(details, "diagrams").actions[0].id, "review");
  assert.equal(item(details, "summary").actions[0].id, "summarize");
  assert.deepEqual(item(row, "summary").actions, []);
  local.configuration.settings.mode = "off";
  assert.equal(config.diagrams.mode, "generate");
});

test("setting plans validate all entries and reject stale values and provider registrations", () => {
  const { host, registry, config, item } = fixture();
  registry.register(settingsFeature("first"));
  const second = feature("second", { ui: { settings: { placements: ["settings"], fields: [
    { type: "number", key: "limit", label: "Limit", min: 1, max: 5 },
  ] } } });
  const dispose = registry.register(second);
  assert.throws(() => host.stage([change("first", { flag: true }), change("second", { limit: 10 })], settings), /Limit/);
  assert.equal(config.extensions, undefined);
  host.stage([change("first", { flag: true }, { expected: null })], settings);
  assert.throws(() => host.stage([change("first", { flag: false }, { expected: null })], settings), /settings changed elsewhere/);
  const registration = item(settings, "second").registration;
  dispose();
  registry.register({ ...second, version: "2" });
  assert.throws(() => host.stage([change("second", { limit: 3 }, { registration })], settings), /was replaced/);
});

test("staging rejects a settings change from a placement the provider did not declare", () => {
  const { registry, host, config, rule } = fixture();
  registry.register(feature("worker", { ui: { settings: { placements: ["settings"] } } }));
  const draft = structuredClone(rule);
  assert.throws(() => host.stage([change("worker", { limit: 3 })], sourceSettings, draft), /does not contribute settings/);
  assert.equal(rule.extensions, undefined);
  assert.equal(draft.extensions, undefined);
  assert.equal(config.extensions, undefined);
});

test("source transaction applies to the draft only and rollback preserves subsequent replacements", () => {
  const { host, registry, config, rule } = fixture();
  registry.register(diagramsExtension, true);
  registry.register(settingsFeature("worker"));
  config.extensions = { worker: property({ scope: "global" }) };
  config.diagrams = { mode: "extract" };
  rule.diagrams = { preferGenerated: false };
  const draft = structuredClone(rule);
  const undo = host.stage([
    change("worker", { scope: "local" }),
    { id: "diagrams", configuration: { settings: { preferGenerated: true }, promptFile: prompt("Scoped") } },
  ], sourceSettings, draft);
  assert.deepEqual(config.extensions.worker.settings, { scope: "global" });
  assert.deepEqual(rule.diagrams, { preferGenerated: false });
  assert.equal(rule.extensions, undefined);
  assert.deepEqual(draft.extensions.worker.settings, { scope: "local" });
  assert.deepEqual(draft.diagrams, { preferGenerated: true });
  assert.deepEqual(draft.promptFiles.diagram, prompt("Scoped"));
  const newer = { worker: property({ scope: "newer" }) };
  draft.extensions = newer;
  undo();
  undo();
  assert.equal(draft.extensions, newer);
  assert.deepEqual(draft.diagrams, rule.diagrams);
  assert.equal(draft.promptFiles, undefined);
  const original = config.extensions;
  const undoGlobal = host.stage([change("worker", { scope: "new global" })], settings);
  assert.deepEqual(config.extensions.worker.settings, { scope: "new global" });
  undoGlobal();
  assert.equal(config.extensions, original);
});

test("failed feature saves roll back their own entries while preserving independent concurrent edits", () => {
  const { host, registry, config } = fixture();
  registry.register(settingsFeature("first"));
  registry.register(settingsFeature("second"));
  registry.register(diagramsExtension, true);
  config.extensions = { first: property({ value: "before" }) };
  config.diagrams = { mode: "extract", preferGenerated: false };
  config.promptFiles = { diagram: prompt("Before") };
  const undo = host.stage([
    change("first", { value: "unsaved" }),
    { id: "diagrams", configuration: { settings: { mode: "generate", preferGenerated: true }, promptFile: prompt("Unsaved") } },
  ], settings);
  const independent = property({ value: "saved elsewhere" });
  config.extensions = { ...config.extensions, second: independent };
  config.diagrams = { ...config.diagrams, preferGenerated: false };
  config.promptFiles = { ...config.promptFiles, cleanup: prompt("Independent") };
  undo();
  assert.deepEqual(config.extensions.first, property({ value: "before" }));
  assert.equal(config.extensions.second, independent);
  assert.deepEqual(config.diagrams, { mode: "extract", preferGenerated: false });
  assert.deepEqual(config.promptFiles, { diagram: prompt("Before"), cleanup: prompt("Independent") });
});

test("source actions recheck AI, activity, and completeness, and intents only open workflows", async () => {
  const { registry, host, item, flags, state, dispatches } = fixture();
  registry.register(summaryExtension, true);
  assert.equal(item(details, "summary").actions[0].disabledReason, undefined);
  flags.ai = false;
  await assert.rejects(host.invoke("summary", "summarize", details), /Enable AI/);
  flags.ai = true;
  flags.busy = true;
  await assert.rejects(host.invoke("summary", "summarize", details), /current operation/);
  flags.busy = false;
  state.desired.push({ id: "2", fingerprint: "pending" });
  await assert.rejects(host.invoke("summary", "summarize", details), /Finish transcription/);
  state.desired.pop();
  assert.deepEqual(await host.invoke("summary", "summarize", details), {
    extensionId: "summary", source, intent: "open-source-processor",
  });
  assert.deepEqual(dispatches, []);
});

test("source-row callbacks receive the actual file, and callback failures stay local", async () => {
  const { registry, host, item } = fixture();
  let called;
  registry.register(feature("worker", { ui: { actions: [
    { id: "ok", label: "Open evidence", placements: ["source-row"], order: 2, requires: ["file"], run: context => { called = context; } },
    { id: "bad", label: "Failed", placements: ["source-row"], order: 1, run() { throw Error("Worker failed"); } },
    { id: "broken", label: "Unavailable", placements: ["source-row"], available() { throw Error("Missing evidence"); }, run() {} },
  ] } }));
  assert.deepEqual(item(row, "worker").actions.map(action => action.id), ["broken", "bad", "ok"]);
  assert.match(item(row, "worker").actions[0].disabledReason, /Missing evidence/);
  await assert.rejects(host.invoke("worker", "bad", row), /Worker failed/);
  await assert.rejects(host.invoke("worker", "broken", row), /Missing evidence/);
  await assert.rejects(host.invoke("worker", "ok", details), /unavailable/);
  assert.deepEqual(await host.invoke("worker", "ok", row), { extensionId: "worker", source });
  assert.equal(called.source, source);
  assert.equal(called.outputPath, "Transcripts/Day.md");
  assert.equal(called.sourceKind, "file");
  assert.ok(Object.isFrozen(called));
});

test("stale action registrations and source rows cannot invoke a replacement or different source", async () => {
  const { registry, host, item, state } = fixture();
  let calls = 0;
  const worker = feature("worker", { ui: { actions: [
    { id: "open", label: "Open evidence", placements: ["source-row"], run() { calls++; } },
  ] } });
  const unregister = registry.register(worker);
  const oldRegistration = item(row, "worker").registration;
  unregister();
  registry.register(worker);
  const registration = item(row, "worker").registration;
  await assert.rejects(host.invoke("worker", "open", row, oldRegistration), /replaced/);
  state.ruleId = "new-rule";
  await assert.rejects(host.invoke("worker", "open", row, registration), /different source/);
  assert.equal(calls, 0);
});

test("custom view disposal makes old draft callbacks inert after abort and unregister", async () => {
  const { registry, host } = fixture();
  const contexts = [], updates = [], cleanups = [];
  const definition = feature("worker", { ui: { settingsViews: [{ id: "panel", title: "Panel", render(_container, context) {
    contexts.push(context);
    return () => cleanups.push(context);
  } }] } });
  const unregister = registry.register(definition);
  const screen = new AbortController();
  const unmount = await host.mountView("worker", "panel", {}, property({ flag: false }), value => updates.push(value), screen.signal);
  assert.ok(Object.isFrozen(contexts[0].configuration.settings));
  contexts[0].update(property({ flag: true }));
  screen.abort();
  unmount();
  contexts[0].update(property({ flag: false }));
  assert.deepEqual(updates, [property({ flag: true })]);
  assert.deepEqual(cleanups, [contexts[0]]);
  assert.ok(contexts[0].signal.aborted);

  const dispose = await host.mountView("worker", "panel", {}, {}, value => updates.push(value), new AbortController().signal);
  unregister();
  registry.register(definition);
  dispose();
  contexts[1].update(property({ flag: false }));
  assert.deepEqual(updates, [property({ flag: true })]);
  assert.deepEqual(cleanups, contexts);
});

test("a custom view that resolves after its screen closes still disposes once", async () => {
  const { registry, host } = fixture();
  const screen = new AbortController();
  let finishMount, context, cleanups = 0;
  registry.register(feature("late", { ui: { settingsViews: [{ id: "panel", title: "Panel",
    render(_container, current) {
      context = current;
      return new Promise(resolve => { finishMount = () => resolve(() => { cleanups++; }); });
    },
  }] } }));
  const mount = host.mountView("late", "panel", {}, {}, () => assert.fail("closed draft updated"), screen.signal);
  await Promise.resolve();
  assert.ok(context);
  screen.abort();
  const unmount = await mount;
  context.update(property({ flag: false }));
  finishMount();
  await setImmediate();
  assert.ok(context.signal.aborted);
  unmount();
  assert.equal(cleanups, 1);
});

test("custom renderer does not start when its screen closes before its first job", async () => {
  const { registry, host } = fixture();
  const screen = new AbortController();
  let renders = 0;
  registry.register(feature("worker", { ui: { settingsViews: [{ id: "panel", title: "Panel",
    render() { renders++; },
  }] } }));
  const mount = host.mountView("worker", "panel", {}, {}, () => assert.fail("closed draft updated"), screen.signal);
  screen.abort();
  const unmount = await mount;
  unmount();
  assert.equal(renders, 0);
});

test("a mounted view generation cannot be reused after the provider is replaced", async () => {
  const { registry, host, item } = fixture();
  let renders = 0;
  const worker = feature("worker", { ui: { settingsViews: [{ id: "panel", title: "Panel",
    render() { renders++; },
  }] } });
  const unregister = registry.register(worker);
  const registration = item(settings, "worker").registration;
  unregister();
  registry.register(worker);
  const signal = new AbortController().signal;
  await assert.rejects(host.mountView("worker", "panel", {}, {}, () => {}, signal, registration), /provider was replaced/);
  assert.equal(renders, 0);
});

test("an open processor run form cannot dispatch to a replacement registration", async () => {
  const { registry, host, item, dispatches } = fixture();
  const processor = feature("worker");
  const unregister = registry.register(processor);
  const registration = item(settings, "worker").registration;
  await host.processSource("worker", source, { copyPath: "Transcripts/Copy.md" }, registration);
  assert.equal(dispatches.length, 1);
  unregister();
  registry.register(processor);
  await assert.rejects(host.processSource("worker", source, {}, registration), /processor was replaced/);
  assert.equal(dispatches.length, 1);
});
