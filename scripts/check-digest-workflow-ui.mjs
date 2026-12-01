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
catch (error) {
  const moduleRoot = process.env.PLAYWRIGHT_MODULE_ROOT;
  if (!moduleRoot) throw new Error("Playwright is not resolvable; set PLAYWRIGHT_MODULE_ROOT", { cause: error });
  ({ chromium } = require(join(resolve(moduleRoot), "playwright")));
}
const output = resolve(root, "test-artifacts/digest-workflow-ui");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_EXECUTABLE_PATH ? { executablePath: resolve(process.env.CHROME_EXECUTABLE_PATH) } : {}) });
const reports = [];
try {
  for (const platform of ["desktop", "nomad"]) {
    execFileSync(process.execPath, ["scripts/build-streamlined-ui-fixture.mjs", `--platform=${platform}`], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
    const page = await browser.newPage({ viewport: { width: 1080, height: 800 }, colorScheme: "light" });
    page.setDefaultTimeout(7000);
    const errors = [];
    const external = [];
    page.on("pageerror", error => errors.push(String(error)));
    page.on("request", request => { if (/^https?:/i.test(request.url())) external.push(request.url()); });
    await page.goto(pathToFileURL(resolve(root, `private/ux-streamline/build/${platform}/index.html`)).href);
    await page.locator(".st-fullscreen-modal").waitFor();
    await page.evaluate(() => {
      // The fixture has no live provider. The UI can exercise its AI path only
      // through the synthetic generateDigest port below.
      window.__streamlinedFixture.controller.aiEnabled = true;
      window.__streamlinedFixture.commands.get("open-digests")?.callback();
    });
    const modal = page.locator(".st-fullscreen-modal");
    const screen = modal.locator(".st-digest-screen");
    await screen.waitFor();
    const refreshSelect = screen.getByRole("combobox", { name: "Refresh sources first" });
    assert.equal(await refreshSelect.locator('option[value="cloud"]').isDisabled(), true, `${platform}: unsafe full Cloud Sync fallback was offered`);
    assert.equal(await refreshSelect.locator('option[value="wifi"]').isDisabled(), true, `${platform}: unsafe full Wi-Fi sync fallback was offered`);
    assert.equal(await screen.getByText("Previous daily digest needs attention", { exact: true }).count(), 1, `${platform}: legacy excerpt digest issue disappeared from history`);
    await modal.getByRole("button", { name: "Retry previous digest" }).click();
    await page.waitForFunction(() => window.__streamlinedFixture.controller.actionCounters.retryDailyDigest === 1);
    const sourceLabels = await screen.locator(".st-digest-source-option").allTextContents();
    assert(sourceLabels.some(text => text.includes("Journal")) && sourceLabels.some(text => text.includes("Research")), `${platform}: digest source choices have no readable labels (${JSON.stringify(sourceLabels)})`);
    const format = screen.getByRole("combobox", { name: "Digest format" });
    const prompt = screen.getByRole("combobox", { name: "Digest prompt note" });
    await page.waitForFunction(() => [...document.querySelectorAll(".st-digest-prompt-field select")].some(select => select.options.length >= 6));
    assert.equal(await format.inputValue(), "ai", `${platform}: AI summary format did not load`);
    assert.equal(await prompt.inputValue(), "", `${platform}: manual prompt did not begin with profile/default instructions`);
    assert.doesNotMatch(await prompt.locator('option[value=""]').textContent() ?? "", /profile/i, `${platform}: empty Digest prompt override misstates its fallback`);
    await modal.getByRole("button", { name: "Open prompt library" }).click();
    const library = modal.locator(".st-prompt-library");
    await library.waitFor();
    await library.getByRole("tab", { name: "Digest" }).click();
    assert.equal(await library.getByText("Fixture digest", { exact: true }).count(), 1, `${platform}: prompt library Digest scope is missing`);
    assert.equal(await library.getByText("Default", { exact: true }).count(), 1, `${platform}: current global Digest prompt is not identified`);
    await library.locator(".st-prompt-file-row").filter({ hasText: "Alternate digest" }).getByRole("button", { name: "Set as default" }).click();
    await page.waitForFunction(() => window.__streamlinedFixture.controller.actionCounters.promptChoices === 1);
    assert.equal(await page.evaluate(() => window.__streamlinedFixture.controller.config.promptFiles.digest.path), "Reference/Alternate digest.md", `${platform}: Digest default choice was not saved`);
    await modal.locator(".st-back").click();
    await screen.waitFor();
    const generate = modal.getByRole("button", { name: "Generate now" });
    assert.equal(await generate.isEnabled(), true, `${platform}: manual generation is unavailable while schedule is off`);

    await format.selectOption("ai");
    await prompt.selectOption("Reference/Formatting conventions.md");
    await screen.getByRole("combobox", { name: "Period" }).selectOption("custom");
    await screen.getByLabel("From", { exact: true }).fill("2026-11-20");
    await screen.getByLabel("Through", { exact: true }).fill("2026-11-29");
    const wideGeometry = await modal.evaluate(element => ({
      overflow: element.scrollWidth > element.clientWidth + 1,
      footerBottom: element.querySelector(".st-footer")?.getBoundingClientRect().bottom ?? Infinity,
      viewportBottom: window.innerHeight,
    }));
    assert.equal(wideGeometry.overflow, false, `${platform}: wide digest view overflows`);
    assert(wideGeometry.footerBottom <= wideGeometry.viewportBottom + 1, `${platform}: wide digest actions are unreachable`);
    await page.screenshot({ path: join(output, `${platform}-manual-wide.png`), fullPage: false });
    await generate.click();
    await page.waitForFunction(() => window.__streamlinedFixture.controller.actionCounters.generateDigest.length === 1);
    const aiCall = await page.evaluate(() => window.__streamlinedFixture.controller.actionCounters.generateDigest[0]);
    assert.equal(aiCall.mode, "ai", `${platform}: manual request did not use AI format`);
    assert.equal(aiCall.schedule.enabled, false, `${platform}: manual request unexpectedly required an enabled schedule`);
    assert.equal(aiCall.promptFile.path, "Reference/Formatting conventions.md", `${platform}: selected one-time Digest prompt was not passed to the controller`);
    assert.deepEqual({ from: aiCall.from, to: aiCall.to }, { from: "2026-11-20", to: "2026-11-29" }, `${platform}: custom date range was not passed`);
    assert.equal(await screen.getByText("2026-11-20 – 2026-11-29 · complete", { exact: true }).count(), 1, `${platform}: generated run is missing from history`);
    const runSummary = await page.evaluate(() => window.__streamlinedFixture.controller.digestWorkflowStatus.runs[0]);
    assert.equal(runSummary.sourceCount, 1, `${platform}: run summary omitted its source count`);
    assert.equal(runSummary.hasGenerated, true, `${platform}: run summary omitted generated-output status`);
    assert(runSummary.warnings.includes("Synthetic coverage warning."), `${platform}: coverage warning is not shown in history`);
    assert.equal(Object.hasOwn(runSummary, "input"), false, `${platform}: run status retained full transcript input`);
    assert.equal(Object.hasOwn(runSummary, "generated"), false, `${platform}: run status retained generated full text`);

    await page.setViewportSize({ width: 420, height: 560 });
    const scheduleEnabled = screen.getByRole("checkbox", { name: "Run digests on a schedule" });
    await scheduleEnabled.check();
    await screen.getByRole("combobox", { name: "If a scheduled run was missed" }).selectOption("run");
    await screen.getByRole("combobox", { name: "Digest format" }).selectOption("excerpts");
    await screen.getByRole("combobox", { name: "Period" }).selectOption("yesterday");
    const narrowGeometry = await modal.evaluate(element => ({
      overflow: element.scrollWidth > element.clientWidth + 1,
      footerBottom: element.querySelector(".st-footer")?.getBoundingClientRect().bottom ?? Infinity,
      viewportBottom: window.innerHeight,
      contentScrolls: (element.querySelector(".st-body")?.scrollHeight ?? 0) > (element.querySelector(".st-body")?.clientHeight ?? 0),
    }));
    assert.equal(narrowGeometry.overflow, false, `${platform}: narrow digest view overflows`);
    assert(narrowGeometry.footerBottom <= narrowGeometry.viewportBottom + 1, `${platform}: narrow Save and Generate actions are unreachable`);
    assert.equal(narrowGeometry.contentScrolls, true, `${platform}: narrow digest settings cannot scroll`);
    await page.screenshot({ path: join(output, `${platform}-narrow-schedule.png`), fullPage: false });
    await modal.getByRole("button", { name: "Save digest settings" }).click();
    await page.waitForFunction(() => window.__streamlinedFixture.controller.actionCounters.saveDigestWorkflowSettings === 1);
    const saved = await page.evaluate(() => window.__streamlinedFixture.controller.digestWorkflowSettings);
    assert.equal(saved.schedule.enabled, true, `${platform}: schedule enable did not save`);
    assert.equal(saved.schedule.missed, "run", `${platform}: missed-run preference did not save`);
    assert.equal(saved.mode, "excerpts", `${platform}: no-AI excerpt mode did not save`);
    assert.equal(await page.evaluate(() => window.__streamlinedFixture.controller.actionCounters.generateDigest.length), 1, `${platform}: saving settings started a digest unexpectedly`);
    await modal.getByRole("button", { name: "Generate now" }).click();
    await page.waitForFunction(() => window.__streamlinedFixture.controller.actionCounters.generateDigest.length === 2);
    const excerptCall = await page.evaluate(() => window.__streamlinedFixture.controller.actionCounters.generateDigest[1]);
    assert.equal(excerptCall.mode, "excerpts", `${platform}: manual excerpt mode did not reach the controller`);
    assert.equal(excerptCall.schedule.enabled, true, `${platform}: schedule-enabled settings no longer support manual generation`);
    assert.deepEqual(errors, [], `${platform}: browser runtime errors ${JSON.stringify(errors)}`);
    assert.deepEqual(external, [], `${platform}: fixture made external requests ${JSON.stringify(external)}`);
    reports.push({ platform, wideGeometry, narrowGeometry, aiCall, excerptCall, saved });
    await page.close();
  }
} finally { await browser.close(); }

console.log(JSON.stringify({ syntheticOnly: true, externalRequests: 0, reports, screenshots: output }, null, 2));
