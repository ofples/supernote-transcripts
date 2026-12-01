import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); }
catch (localError) {
  const moduleRoot = process.env.PLAYWRIGHT_MODULE_ROOT;
  if (!moduleRoot) throw new Error("Playwright is not resolvable; install it locally or set PLAYWRIGHT_MODULE_ROOT", { cause: localError });
  ({ chromium } = require(join(resolve(moduleRoot), "playwright")));
}
const chrome = process.env.CHROME_EXECUTABLE_PATH ? resolve(process.env.CHROME_EXECUTABLE_PATH) : undefined;
const screenshotFolder = resolve(root, "test-artifacts/streamlined-ui-screenshots");
await mkdir(screenshotFolder, { recursive: true });
for (const platform of ["desktop", "nomad"]) execFileSync(process.execPath, ["scripts/build-streamlined-ui-fixture.mjs", `--platform=${platform}`], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });

const browser = await chromium.launch({ headless: true, ...(chrome ? { executablePath: chrome } : {}) });
const reports = [];
try {
  for (const viewport of [{ platform: "desktop", width: 1120, height: 820 }, { platform: "nomad", width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", error => errors.push(String(error)));
    await page.goto(pathToFileURL(resolve(root, `private/ux-streamline/build/${viewport.platform}/index.html`)).href);
    await page.locator(".st-fullscreen-modal").waitFor();
    await page.locator(".st-fullscreen-modal .st-close").click();
    await page.evaluate(() => {
      const { controller, settingTab } = window.__streamlinedFixture;
      controller.apiKey = "";
      document.body.append(settingTab.containerEl);
      settingTab.display();
    });
    const settings = page.locator(".st-fullscreen-modal.st-native-settings");
    await settings.waitFor();
    assert.equal(await page.locator("body > .modal-container:not(.st-native-settings)").count(), 0, `${viewport.platform}: Settings rendered a detached modal`);
    for (const label of ["Connection", "Recognition", "Automation (Updates)", "Storage"]) assert.equal(await settings.getByRole("tab", { name: label, exact: true }).count(), 1, `${viewport.platform}: ${label} tab missing`);
    assert.equal(await settings.getByRole("textbox", { name: "Default transcript folder" }).inputValue(), "Supernote Transcripts", `${viewport.platform}: default output field missing`);
    assert.equal(await settings.getByText("No API key saved", { exact: true }).count(), 1, `${viewport.platform}: missing connection setup status`);
    const geometry = await settings.evaluate(element => ({ fixed: getComputedStyle(element).position === "fixed", scrollWidth: element.scrollWidth, clientWidth: element.clientWidth, width: element.getBoundingClientRect().width }));
    assert.equal(geometry.fixed, false, `${viewport.platform}: native settings root remains viewport fixed`);
    const overflow = geometry.scrollWidth > geometry.clientWidth + 1 ? await settings.evaluate(element => [...element.querySelectorAll("*")].map(node => ({ tag: node.tagName, cls: node.className, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth })).filter(node => node.scrollWidth > node.clientWidth + 1).slice(0, 12)) : [];
    assert(geometry.scrollWidth <= geometry.clientWidth + 1, `${viewport.platform}: horizontal overflow ${JSON.stringify({ geometry, overflow })}`);
    await page.screenshot({ path: join(screenshotFolder, `${viewport.platform}-native-settings.png`) });

    const defaultFolder = settings.getByRole("textbox", { name: "Default transcript folder" });
    const toolbar = page.locator(".st-native-settings-toolbar");
    await defaultFolder.fill("Unsaved Folder");
    await page.evaluate(() => window.__streamlinedFixture.controller.notify());
    assert(await defaultFolder.evaluate(input => input === document.activeElement), `${viewport.platform}: background activity moved focus away from the settings draft`);
    await toolbar.getByRole("button", { name: "Open Sources" }).click();
    await settings.getByRole("heading", { name: "Sources", exact: true }).waitFor();
    await settings.getByRole("button", { name: "Back", exact: true }).click();
    assert.equal(await defaultFolder.inputValue(), "Unsaved Folder", `${viewport.platform}: visiting Sources cleared the native settings draft`);
    await toolbar.getByRole("button", { name: "Add source", exact: true }).click();
    await settings.getByRole("heading", { name: "Add source", exact: true }).waitFor();
    await settings.getByRole("button", { name: "Back", exact: true }).click();
    assert.equal(await defaultFolder.inputValue(), "Unsaved Folder", `${viewport.platform}: visiting the picker cleared the native settings draft`);

    await settings.getByRole("tab", { name: "Storage" }).click();
    assert.equal(await settings.locator(".st-daily-digest").count(), 0, `${viewport.platform}: legacy digest controls remain under Storage`);
    await settings.getByRole("tab", { name: "Automation (Updates)" }).click();
    const digest = settings.locator(".st-digest-schedule-card");
    const scheduleEnabled = digest.getByRole("checkbox", { name: "Run digests on a schedule" });
    assert.equal(await scheduleEnabled.isChecked(), false, `${viewport.platform}: workflow schedule should begin disabled`);
    assert.equal(await digest.getByRole("spinbutton", { name: "Hour" }).inputValue(), "19", `${viewport.platform}: digest schedule hour default missing`);
    assert.equal(await digest.getByRole("spinbutton", { name: "Minute" }).inputValue(), "0", `${viewport.platform}: digest schedule minute default missing`);
    assert(await digest.getByText("Refresh notes → Update transcripts → Generate digest", { exact: true }).count() === 1, `${viewport.platform}: scheduled workflow sequence is unclear`);
    const digestGeometry = await digest.evaluate(element => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
    assert(digestGeometry.scrollWidth <= digestGeometry.clientWidth + 1, `${viewport.platform}: digest schedule controls overflow horizontally ${JSON.stringify(digestGeometry)}`);
    await digest.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(screenshotFolder, `${viewport.platform}-digest-schedule-settings.png`) });
    await scheduleEnabled.check();
    await digest.getByRole("spinbutton", { name: "Hour" }).fill("6");
    await digest.getByRole("spinbutton", { name: "Minute" }).fill("30");
    await digest.getByRole("combobox", { name: "If a scheduled run was missed" }).selectOption("skip");
    await settings.getByRole("tab", { name: "Storage" }).click();
    await settings.getByRole("tab", { name: "Automation (Updates)" }).click();
    assert(await digest.getByRole("checkbox", { name: "Run digests on a schedule" }).isChecked(), `${viewport.platform}: switching tabs discarded the schedule draft`);
    assert.equal(await digest.getByRole("spinbutton", { name: "Hour" }).inputValue(), "6", `${viewport.platform}: schedule hour draft was lost during navigation`);
    assert.equal(await digest.getByRole("spinbutton", { name: "Minute" }).inputValue(), "30", `${viewport.platform}: schedule minute draft was lost during navigation`);
    await settings.getByRole("tab", { name: "Connection" }).click();
    await settings.getByRole("button", { name: "Review Costs" }).click();
    assert.equal(await settings.getByRole("heading", { name: "Costs" }).count(), 1, `${viewport.platform}: Costs route missing`);
    await settings.getByRole("button", { name: "Cancel" }).click();
    assert(await settings.getByRole("tab", { name: "Connection" }).getAttribute("aria-selected") === "true", `${viewport.platform}: Costs cancel lost settings context`);
    await settings.getByRole("button", { name: "Choose folder" }).click();
    await settings.locator(".st-output-browser .st-browser-entry").first().waitFor();
    await settings.getByRole("button", { name: "Fixture Output" }).click();
    assert.equal(await settings.getByRole("heading", { name: "Choose default transcript folder" }).count(), 1, `${viewport.platform}: default output picker route missing`);
    await settings.getByRole("button", { name: "Cancel" }).click();
    assert(await settings.getByRole("tab", { name: "Connection" }).getAttribute("aria-selected") === "true", `${viewport.platform}: default folder cancel lost settings context`);

    await settings.getByRole("tab", { name: "Recognition" }).click();
    await settings.getByRole("button", { name: "Open prompt library" }).click();
    const library = settings.locator(".st-prompt-library");
    assert.equal(await library.count(), 1, `${viewport.platform}: prompt library did not stay in Settings`);
    assert(await library.evaluate(element => element.scrollWidth <= element.clientWidth + 1), `${viewport.platform}: prompt library has horizontal overflow`);
    assert.equal(await library.locator(".st-prompt-file-row").count(), 1, `${viewport.platform}: recognition note list missing`);
    assert.equal(await library.getByRole("textbox", { name: "Prompt text", exact: true }).count(), 0, `${viewport.platform}: prompt text is not edited as a Markdown note`);
    await library.getByRole("tab", { name: "Cleanup" }).click();
    assert.equal(await library.locator(".st-prompt-file-row").count(), 1, `${viewport.platform}: category filtering failed`);
    assert.equal(await library.getByText("Fixture cleanup", { exact: true }).count(), 1, `${viewport.platform}: cleanup Markdown note missing`);
    await library.getByRole("tab", { name: "Recognition" }).click();
    await settings.locator(".st-prompt-footer").getByRole("button", { name: "New prompt" }).click();
    await library.getByText("Created a Markdown prompt note.", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__streamlinedFixture.controller.actionCounters.promptCreated), 1, `${viewport.platform}: New prompt did not create a Markdown note`);
    assert.equal(await page.evaluate(() => window.__streamlinedFixture.controller.actionCounters.openedOutputs.length), 1, `${viewport.platform}: new prompt note did not open in Obsidian`);
    await page.screenshot({ path: join(screenshotFolder, `${viewport.platform}-prompt-library.png`) });
    await settings.getByRole("button", { name: "Back", exact: true }).click();
    assert.equal(await settings.getByRole("combobox", { name: "Cleanup prompt note" }).inputValue(), "_supernote/Prompts/Fixture cleanup.md", `${viewport.platform}: global cleanup default did not return to Settings`);

    await settings.getByRole("tab", { name: "Connection" }).click();
    const outputBefore = await page.evaluate(() => window.__streamlinedFixture.controller.config.rules.map(rule => rule.output));
    await settings.getByRole("textbox", { name: "Default transcript folder" }).fill("New Default Output");
    await settings.getByRole("button", { name: "Save" }).click();
    await page.waitForFunction(() => window.__streamlinedFixture.controller.actionCounters.saveConfig === 1);
    const saved = await page.evaluate(() => ({ defaultOutput: window.__streamlinedFixture.controller.config.defaultOutput, digestWorkflow: window.__streamlinedFixture.controller.digestWorkflowSettings, promptFiles: window.__streamlinedFixture.controller.config.promptFiles, outputs: window.__streamlinedFixture.controller.config.rules.map(rule => rule.output), saves: window.__streamlinedFixture.controller.actionCounters.saveConfig }));
    assert.equal(saved.defaultOutput, "New Default Output", `${viewport.platform}: default output did not save`);
    assert.equal(saved.digestWorkflow.schedule.enabled, true, `${viewport.platform}: schedule enable did not save through Settings`);
    assert.equal(saved.digestWorkflow.schedule.hour, 6, `${viewport.platform}: schedule hour did not save through Settings`);
    assert.equal(saved.digestWorkflow.schedule.minute, 30, `${viewport.platform}: schedule minute did not save through Settings`);
    assert.equal(saved.digestWorkflow.schedule.missed, "skip", `${viewport.platform}: missed-run behavior did not save through Settings`);
    assert.equal(saved.promptFiles.cleanup.path, "_supernote/Prompts/Fixture cleanup.md", `${viewport.platform}: saving unrelated Settings replaced the Markdown prompt default`);
    assert.deepEqual(saved.outputs, outputBefore, `${viewport.platform}: existing source output changed`);
    assert.equal(saved.saves, 1, `${viewport.platform}: unexpected config save count`);
    assert.deepEqual(errors, [], `${viewport.platform}: runtime errors ${JSON.stringify(errors)}`);
    reports.push({ ...viewport, geometry, saved, errors });
    await page.close();
  }
} finally { await browser.close(); }
console.log(JSON.stringify({ passed: reports.length, reports }, null, 2));
