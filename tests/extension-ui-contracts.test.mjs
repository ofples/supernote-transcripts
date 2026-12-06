import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
await mkdir(`${root}test-artifacts`, { recursive: true });
await build({
  stdin: {
    contents: "export * from './src/extension-ui-contracts'; export { ExtensionRegistry } from './src/extensions';",
    resolveDir: root,
  },
  bundle: true, format: "esm", outfile: `${root}test-artifacts/extension-ui-contracts-test.mjs`,
});
const { ExtensionRegistry, checkedUiContributions, validateUiFieldValues } = await import(
  "../test-artifacts/extension-ui-contracts-test.mjs"
);

const setting = field => ({ settings: { placements: ["settings"], fields: [field] } });
const field = (type, extra = {}) => ({ key: "size", label: "Size", type, ...extra });
const action = extra => ({ id: "open", label: "Open", placements: ["details"], intent: "open-source-processor", ...extra });
const view = extra => ({ id: "panel", title: "Panel", render() {}, ...extra });

test("UI manifest rejects invalid fields before occupying an extension id", () => {
  const registry = new ExtensionRegistry();
  const definition = { id: "reader", name: "Reader", version: "1", kind: "source", output: "copy", prepare: () => "" };
  const broken = [
    null,
    false,
    setting(field("unknown")),
    setting(field("number", { key: "constructor" })),
    setting(field("number", { min: Infinity })),
    setting(field("number", { min: 2, max: 1 })),
    setting(field("number", { step: 0 })),
    setting(field("number", { placements: ["source-row"] })),
    setting(field("text", { maxLength: 20001 })),
    setting(field("select", { options: [{ value: "one", label: "One" }, { value: "one", label: "Again" }] })),
    { settings: { placements: ["settings", "settings"] } },
    { settings: { placements: ["settings"], fields: [field("number"), field("boolean")] } },
  ];
  for (const ui of broken) assert.throws(() => registry.register({ ...definition, ui }), /Invalid extension/);
  assert.deepEqual(registry.list(), []);
  registry.register({ ...definition, ui: setting(field("number")) });
  assert.equal(registry.list().length, 1);
});

test("UI manifest validates action and custom view ids, placements, and callbacks", () => {
  for (const actions of [
    [action({ placements: ["settings"] })],
    [action({ run() {} })],
    [action({ intent: undefined })],
    [action({ intent: "dispatch-paid-provider" })],
    [action({ requires: ["idle", "idle"] })],
    [action({ available: "invalid" })],
    [action(), action()],
  ]) assert.throws(() => checkedUiContributions({ actions }), /Invalid extension action/);
  for (const settingsViews of [
    [view({ id: "Invalid" })],
    [view({ render: null })],
    [view(), view()],
  ]) assert.throws(() => checkedUiContributions({ settingsViews }), /Invalid custom settings view/);
  assert.doesNotThrow(() => checkedUiContributions({ actions: [action()], settingsViews: [view()] }));
});

test("field validation rejects wrong types, bounds, and unsupported choices", () => {
  const fields = [
    field("number", { min: 1, max: 5, step: 0.5 }),
    { key: "flag", label: "Flag", type: "boolean" },
    { key: "short", label: "Short text", type: "text", maxLength: 3 },
    { key: "mode", label: "Mode", type: "select", options: [{ value: "one", label: "One" }] },
  ];
  assert.doesNotThrow(() => validateUiFieldValues(fields, { settings: { size: 1.5, flag: false, short: "abc", mode: "one" } }));
  assert.doesNotThrow(() => validateUiFieldValues(fields, { settings: {} }));
  for (const size of [0, 6, 1.1, "2", NaN, Infinity]) {
    assert.throws(() => validateUiFieldValues(fields, { settings: { size } }), /Size/);
  }
  for (const [settings, expected] of [
    [{ flag: 0 }, /Flag/],
    [{ short: "long" }, /Short text/],
    [{ mode: "two" }, /Mode/],
  ]) assert.throws(() => validateUiFieldValues(fields, { settings }), expected);
});

test("registration snapshots caller-owned action and field placements and select options", () => {
  const placements = ["details"];
  const fieldPlacements = ["settings"];
  const option = { value: "one", label: "One" };
  const registered = checkedUiContributions({
    ...setting(field("select", { options: [option], placements: fieldPlacements })),
    actions: [action({ placements })],
  });
  placements.push("source-row");
  fieldPlacements.push("source-settings");
  option.label = "Renamed";
  assert.deepEqual(registered.actions[0].placements, ["details"]);
  assert.deepEqual(registered.settings.fields[0].placements, ["settings"]);
  assert.deepEqual(registered.settings.fields[0].options, [{ value: "one", label: "One" }]);
  assert.ok(Object.isFrozen(registered.settings.fields[0].options[0]));
});
