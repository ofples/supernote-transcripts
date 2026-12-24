import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); }
catch (error) {
  const moduleRoot = process.env.PLAYWRIGHT_MODULE_ROOT;
  if (!moduleRoot) throw new Error("Set PLAYWRIGHT_MODULE_ROOT to an installed Playwright package root.", { cause: error });
  ({ chromium } = require(join(resolve(moduleRoot), "playwright")));
}
const output = resolve(root, "test-artifacts/extension-ui");
await mkdir(output, { recursive: true });
execFileSync(process.execPath, ["scripts/build-streamlined-ui-fixture.mjs", "--platform=desktop"], { cwd: root, stdio: "inherit" });
const executablePath = process.env.CHROME_EXECUTABLE_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({ headless: true, executablePath });
const report = { mode: "synthetic fixture", requests: [], screenshots: [], checks: [] };
async function frameCard(page,name){
  await page.locator(".st-extension-settings").filter({has:page.getByRole("heading",{name,exact:true})}).evaluate(card=>{
    const body=card.closest(".st-body"),nav=body?.querySelector(".st-settings-tabs"),heading=body?.querySelector(".st-screen-heading");
    if(body){const top=nav?.getBoundingClientRect().bottom??heading?.getBoundingClientRect().bottom??body.getBoundingClientRect().top;body.scrollTop+=card.getBoundingClientRect().top-top-16;}
  });
}
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  page.on("request", request => { if (/^https?:/i.test(request.url())) report.requests.push(request.url()); });
  await page.goto(`${pathToFileURL(resolve(root, "private/ux-streamline/build/desktop/index.html")).href}?extensions=1`);
  page.setDefaultTimeout(5000);
  await page.addStyleTag({ content: "body{font-family:system-ui,Segoe UI,sans-serif!important}:root{--font-interface:system-ui,Segoe UI,sans-serif}" });
  await page.locator(".st-fullscreen-modal").waitFor();
  await page.waitForFunction(() => window.__extensionUiFixture?.enabled === true);
  const evidence = await page.evaluate(() => {
    const fixture = window.__extensionUiFixture;
    const ui = window.__streamlinedFixture.controller.extensionUi;
    const settings = ui.snapshot({ view: "settings" });
    const details = ui.snapshot({ view: "details", source: "C:/UX Fixture/Notes/Journal/Reflection.note", ruleId: "journal-source" });
    const sourceSettings = ui.snapshot({ view: "source-settings", source: "C:/UX Fixture/Notes/Journal", ruleId: "journal-source" });
    return { names: settings.map(item => item.id), settingsFields: settings.find(item => item.id === "diagrams")?.settings?.fields?.length,
      mathFields: settings.find(item => item.id === "fixture-math")?.settings?.fields?.length,
      viewCount: settings.find(item => item.id === "fixture-math")?.settingsViews?.length,
      sourceInheritance: { local: sourceSettings.find(item => item.id === "fixture-math")?.localConfiguration,
        notation: sourceSettings.find(item => item.id === "fixture-math")?.inheritedConfiguration.settings?.notation },
      detailActions: details.find(item => item.id === "fixture-math")?.actions?.map(action => action.id),
      running: window.__streamlinedFixture.controller.progress.running, aiEnabled: window.__streamlinedFixture.controller.aiEnabled,
      externalRequests: fixture.counters.processSource.length };
  });
  assert.deepEqual(evidence.names.sort(), ["cleanup", "diagrams", "equations", "fixture-math", "summary"]);
  assert.equal(evidence.mathFields, 3); assert.equal(evidence.viewCount, 1);
  assert.deepEqual(evidence.detailActions, ["inspect-source"]);
  assert.equal(evidence.sourceInheritance.local, undefined);
  assert.equal(evidence.sourceInheritance.notation, "unicode", "source UI does not inherit global feature defaults");
  assert.equal(evidence.running, false); assert.equal(evidence.aiEnabled, true);
  const actionChecks = await page.evaluate(async () => {
    const controller = window.__streamlinedFixture.controller;
    const ui = controller.extensionUi;
    const source = "C:/UX Fixture/Notes/Journal/Reflection.note";
    const detail = { view: "details", source, ruleId: "journal-source" };
    await ui.invoke("fixture-math", "inspect-source", detail);
    controller.progress.running = true;
    const busy = ui.snapshot(detail).find(item => item.id === "cleanup").actions.find(action => action.id === "cleanup")?.disabledReason;
    controller.progress.running = false;
    controller.aiEnabled = false;
    const noAi = ui.snapshot(detail).find(item => item.id === "cleanup").actions.find(action => action.id === "cleanup")?.disabledReason;
    controller.aiEnabled = true;
    return { invocation: window.__extensionUiFixture.counters.actions.at(-1), busy, noAi };
  });
  assert.deepEqual(actionChecks.invocation, { view: "details", source: "C:/UX Fixture/Notes/Journal/Reflection.note" });
  assert.match(actionChecks.busy, /current operation/i); assert.match(actionChecks.noAi, /Enable AI/i);
  report.checks.push("real registry and UI host provide builtin and custom contributions; no processor request on open");
  await page.screenshot({ path: join(output, "source-row-actions.png"), fullPage: true });
  report.screenshots.push("source-row-actions.png");

  await page.locator('button[data-icon="settings"]').click();
  await page.waitForTimeout(100);
  await page.locator('[data-settings-tab="recognition"]').click();
  await page.locator('[data-settings-tab="recognition"][aria-selected="true"]').waitFor();
  assert(await page.locator(".st-extension-settings").count(), "settings view did not render extension controls");
  assert(await page.locator(".st-extension-field select").count(), "host-rendered select missing");
  assert(await page.locator(".st-extension-field input[type=checkbox]").count(), "host-rendered toggle missing");
  assert(await page.locator(".st-extension-prompt").count(), "prompt selector missing");
  await frameCard(page,"Diagrams");
  await page.screenshot({path:join(output,"builtin-diagrams-settings.png"),fullPage:true});
  report.screenshots.push("builtin-diagrams-settings.png");
  for (const [name, viewport, dark] of [
    ["desktop-light", { width: 1000, height: 800 }, false],
    ["desktop-dark", { width: 1000, height: 800 }, true],
    ["narrow", { width: 420, height: 760 }, false],
    ["nomad-390", { width: 390, height: 720 }, false],
  ]) {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: dark ? "dark" : "light" });
    const darkOverride = dark ? await page.addStyleTag({ content: ":root{color-scheme:dark;--background-primary:#202124;--background-secondary:#303134;--background-modifier-border:#5f6368;--text-normal:#e8eaed;--text-muted:#bdc1c6;--text-faint:#9aa0a6;--background-modifier-form-field:#303134;--interactive-normal:#303134;--interactive-hover:#3c4043;--interactive-accent:#6aa88e;--interactive-accent-hover:#82bea5;--text-on-accent:#111}" }) : undefined;
    await frameCard(page,"Math notation");
    await page.screenshot({ path: join(output, `${name}.png`), fullPage: true });
    report.screenshots.push(`${name}.png`);
    const geometry = await page.locator(".st-fullscreen-modal").evaluate(element => ({
      overflow: element.scrollWidth > element.clientWidth + 1,
      viewportOverflow: element.getBoundingClientRect().right > innerWidth + 1,
    }));
    assert.equal(geometry.overflow, false, `${name}: modal content overflows`);
    assert.equal(geometry.viewportOverflow, false, `${name}: modal exceeds viewport`);
    const checksAligned=await page.locator(".st-extension-boolean").evaluateAll(rows=>rows.every(row=>{
      const input=row.querySelector("input").getBoundingClientRect(),label=row.querySelector("span").getBoundingClientRect();
      return !input.width||input.right<=label.left;
    }));
    assert(checksAligned,`${name}: feature checkboxes do not align before their labels`);
    if (darkOverride) await darkOverride.evaluate(element => element.remove());
  }
  execFileSync(process.execPath, ["scripts/build-streamlined-ui-fixture.mjs", "--platform=nomad"], { cwd: root, stdio: "ignore" });
  const nomad = await browser.newPage({ viewport: { width: 390, height: 720 } });
  nomad.setDefaultTimeout(5000);
  await nomad.goto(`${pathToFileURL(resolve(root, "private/ux-streamline/build/nomad/index.html")).href}?extensions=1`);
  await nomad.addStyleTag({ content: "body{font-family:system-ui,Segoe UI,sans-serif!important}:root{--font-interface:system-ui,Segoe UI,sans-serif}" });
  await nomad.locator(".st-fullscreen-modal").waitFor();
  await nomad.locator('button[data-icon="settings"]').click();
  await nomad.locator('[data-settings-tab="recognition"]').click();
  await frameCard(nomad,"Math notation");
  await nomad.screenshot({ path: join(output, "nomad-platform-390.png"), fullPage: true });
  const navOverlap = await nomad.locator(".st-settings-tabs").evaluate(nav => {
    const tabs = [...nav.querySelectorAll("button")].filter(button => button.getBoundingClientRect().width > 0);
    return tabs.some((tab, index) => tabs.some((other, otherIndex) => {
      if (otherIndex <= index) return false;
      const a = tab.getBoundingClientRect(), b = other.getBoundingClientRect();
      return a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
    }));
  });
  assert.equal(navOverlap, false, "Nomad settings tabs overlap");
  report.screenshots.push("nomad-platform-390.png");
  await nomad.close();
  const customTab = page.getByRole("tab", { name: "Notation reference" });
  assert.equal(await customTab.count(), 1, "custom Settings navigation tab missing");
  await customTab.click();
  await page.locator(".st-settings-panel.st-extension-view:not([hidden])").waitFor();
  await page.locator(".st-extension-custom-view input").waitFor({ state: "attached" }).catch(async () => { throw new Error(`Custom view did not mount: ${await page.locator(".st-extension-view").innerText()}`); });
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.screenshot({ path: join(output, "custom-settings-view.png"), fullPage: true });
  report.screenshots.push("custom-settings-view.png");

  const draft = page.locator(".st-extension-custom-view input");
  await draft.fill("symbol reference");
  const save = page.getByRole("button", { name: "Save" });
  assert(await save.count(), "Settings Save action missing");
  await page.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await page.evaluate(() => window.__extensionUiFixture.counters.viewCleanup), 1, "custom view cleanup was not called on Cancel");
  assert.equal(await page.evaluate(() => window.__streamlinedFixture.controller.config.extensions?.["fixture-math"]), undefined, "Cancel persisted a draft");
  await page.locator('button[data-icon="settings"]').click();
  await page.getByRole("tab", { name: "Notation reference" }).click();
  const savedDraft = page.locator(".st-extension-custom-view input");
  await savedDraft.waitFor({ state: "attached" });
  await savedDraft.fill("retry after failed save");
  await page.evaluate(() => { window.__streamlinedFixture.controller.saveConfig = async () => { throw new Error("Synthetic save failure"); }; });
  await page.getByRole("button", { name: "Save" }).click();
  await page.waitForFunction(() => window.__streamlinedFixtureNotices.some(notice => notice.includes("Synthetic save failure")));
  assert.equal(await page.evaluate(() => window.__streamlinedFixture.controller.config.extensions?.["fixture-math"]), undefined,
    "failed Settings Save left an extension config write behind");
  assert.equal(await page.locator(".st-extension-custom-view input").inputValue(), "retry after failed save", "failed Save discarded the draft");
  await page.evaluate(() => { window.__streamlinedFixture.controller.saveConfig = async () => { window.__streamlinedFixture.controller.actionCounters.saveConfig++; }; });
  await page.getByRole("button", { name: "Save" }).click();
  await page.waitForFunction(() => window.__streamlinedFixture.controller.config.extensions?.["fixture-math"]?.settings?.reference === "retry after failed save");
  const saved = await page.evaluate(() => window.__streamlinedFixture.controller.config.extensions?.["fixture-math"]?.settings?.reference);
  assert.equal(saved, "retry after failed save", "retry after failed Save did not commit the custom view draft");
  assert.equal(await page.evaluate(() => window.__extensionUiFixture.counters.viewCleanup), 2, "custom view cleanup was not called on Cancel and successful Save");
  await page.goto(`${pathToFileURL(resolve(root, "private/ux-streamline/build/desktop/index.html")).href}?extensions=1`);
  await page.locator(".st-fullscreen-modal").waitFor();
  await page.addStyleTag({ content: "body{font-family:system-ui,Segoe UI,sans-serif!important}:root{--font-interface:system-ui,Segoe UI,sans-serif}" });
  await page.getByRole("button", { name: "Expand Journal" }).click();
  await page.getByRole("button", { name: "Configure Journal" }).click();
  await page.locator(".st-source-extensions").waitFor();
  const equations = page.locator(".st-extension-settings").filter({ hasText: "Math and equations" });
  await equations.locator(".st-extension-inherit input").uncheck();
  await equations.locator(".st-extension-enabled input").check();
  await frameCard(page,"Math and equations");
  await page.screenshot({path: join(output,"equations-source.png")});
  report.screenshots.push("equations-source.png");
  const mathSourceSettings = page.locator(".st-extension-settings").filter({ hasText: "Math notation" });
  await frameCard(page,"Math notation");
  const inherit = () => page.locator(".st-extension-settings").filter({ hasText: "Math notation" }).locator(".st-extension-inherit input[type=checkbox]").first();
  assert.equal(await inherit().isChecked(), true, "source extension settings do not start inherited");
  assert(await mathSourceSettings.locator(".st-extension-prompt").count(), "source override prompt selector missing");
  await page.screenshot({ path: join(output, "source-override-settings.png"), fullPage: true });
  report.screenshots.push("source-override-settings.png");
  await inherit().evaluate(control => control.click());
  await page.waitForTimeout(50);
  assert.equal(await inherit().isChecked(), false, "source override toggle did not enable local settings");
  assert(await page.locator(".st-source-extensions .st-extension-prompt").count(), "source prompt selector disappeared after toggling inheritance");
  assert(await page.locator(".st-source-extensions .st-extension-field").count(), "source fields disappeared after toggling inheritance");
  await inherit().evaluate(control => control.click());
  await page.waitForTimeout(50);
  assert.equal(await inherit().isChecked(), true, "source override toggle did not restore inheritance");
  await inherit().evaluate(control => control.click());
  await page.waitForTimeout(50);
  const localNotation = page.locator(".st-extension-settings").filter({ hasText: "Math notation" }).locator(".st-extension-field select").first();
  await localNotation.selectOption("latex");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const sourceSaved = await page.evaluate(() => window.__streamlinedFixture.controller.config.rules.find(rule => rule.id === "journal-source")?.extensions?.["fixture-math"]?.settings?.notation);
  assert.deepEqual(await page.evaluate(() => window.__streamlinedFixture.controller.config.rules.find(rule => rule.id === "journal-source")?.extensions?.equations), {enabled:true});
  assert.equal(sourceSaved, "latex", "source settings Save did not persist its local override");
  report.checks.push("source override inherited state toggled off/on, prompt and fields remained connected, and Save stored the selected local value");
  await page.getByRole("button", { name: "Expand Journal" }).click().catch(() => {});
  const detailButton = page.getByRole("button", { name: /^Notebook details:/ }).first();
  await detailButton.click();
  await page.screenshot({ path: join(output, "notebook-details-actions.png"), fullPage: true });
  report.screenshots.push("notebook-details-actions.png");
  assert.equal(await page.getByRole("button", { name: "Summarize", exact: true }).count(), 1, "details summary action missing");
  await page.evaluate(()=>{
    const config=window.__streamlinedFixture.controller.config;
    config.extensions.summary={promptFile:{path:"_supernote/Prompts/Fixture recognition.md"}};
    config.rules.find(rule=>rule.id==="journal-source").extensions.summary={promptFile:{path:"Reference/Formatting conventions.md"}};
  });
  await page.getByRole("button", { name: "Summarize", exact: true }).click();
  await page.locator(".st-source-processor-modal").waitFor();
  assert(await page.getByRole("heading", { name: "Source summary" }).count(), "source processor form heading missing");
  assert(await page.getByRole("textbox", { name: "Copy path" }).count(), "copy destination control missing");
  assert(await page.locator(".st-run-options-prompt").count(), "processor prompt selector missing");
  assert(await page.getByRole("button", { name: "Generate copy" }).count(), "processor run action missing");
  assert.equal(await page.evaluate(() => window.__extensionUiFixture.counters.processSource.length), 0, "opening the run form invoked a processor");
  assert.equal(await page.getByLabel("Summary prompt note",{exact:true}).inputValue(),"Reference/Formatting conventions.md","run form lost its folder-specific prompt override");
  await page.screenshot({ path: join(output, "source-processor-run-form.png"), fullPage: true });
  report.screenshots.push("source-processor-run-form.png");
  await page.setViewportSize({width:390,height:640});
  const runGeometry=await page.locator(".st-source-processor-run-modal").evaluate(modal=>{
    const bounds=modal.getBoundingClientRect(),footer=modal.querySelector(".st-footer").getBoundingClientRect();
    return{width:bounds.width,left:bounds.left,right:bounds.right,bottom:bounds.bottom,footerBottom:footer.bottom,overflow:modal.scrollWidth>modal.clientWidth+1};
  });
  assert(runGeometry.left>=0&&runGeometry.right<=390&&runGeometry.bottom<=640&&runGeometry.footerBottom<=640&&!runGeometry.overflow,"narrow processor form or its actions are outside the viewport");
  await page.screenshot({path:join(output,"source-processor-run-form-narrow.png"),fullPage:true});report.screenshots.push("source-processor-run-form-narrow.png");
  await page.getByRole("textbox", { name: "Copy path" }).fill("Fixture Output/Custom Summary.md");
  await page.getByRole("button", { name: "Generate copy" }).click();
  await page.locator(".st-source-processor-run-modal").waitFor({ state: "detached" });
  const processorCall = await page.evaluate(() => window.__extensionUiFixture.counters.processSource[0]);
  assert.equal(processorCall.id, "summary");
  assert.equal(processorCall.source, "C:/UX Fixture/Notes/Journal/Reflection.note");
  assert.equal(processorCall.options.copyPath, "Fixture Output/Custom Summary.md");
  assert.equal(processorCall.options.promptFile.path,"Reference/Formatting conventions.md");
  assert.deepEqual(report.requests, [], "fixture made an external request");
  assert.deepEqual(errors, [], `browser errors: ${errors.join("; ")}`);
  report.checks.push("desktop light/dark and narrow/Nomad viewport screenshots captured without overflow or network requests");
  report.checks.push("details action source context and busy/AI disabled states verified; custom settings Cancel, failed Save rollback, retry, and cleanup preserve host-owned persistence");
  report.checks.push("summary form preserves folder prompt overrides, keeps narrow footer actions visible, opens without work, and Generate copy dispatches only to the in-memory adapter");
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2));
  await browser.close();
}
