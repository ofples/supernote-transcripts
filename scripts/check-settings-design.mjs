import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); }
catch (error) {
  const moduleRoot = process.env.PLAYWRIGHT_MODULE_ROOT;
  if (!moduleRoot) throw new Error("Set PLAYWRIGHT_MODULE_ROOT to the existing Playwright install", { cause: error });
  ({ chromium } = require(join(resolve(moduleRoot), "playwright")));
}
const chrome = process.env.CHROME_EXECUTABLE_PATH ? resolve(process.env.CHROME_EXECUTABLE_PATH) : undefined;
const evidence = resolve(repo, "private/ux-streamline/evidence/settings-design");
await mkdir(evidence, { recursive: true });
for (const platform of ["desktop", "nomad"]) {
  const { execFileSync } = await import("node:child_process");
  execFileSync(process.execPath, ["scripts/build-streamlined-ui-fixture.mjs", `--platform=${platform}`], { cwd: repo, stdio: ["ignore", "ignore", "inherit"] });
}

const browser = await chromium.launch({ headless: true, ...(chrome ? { executablePath: chrome } : {}) });
const reports = [];
let assertionCount = 0;
const check = (condition, message) => { assertionCount++; assert.ok(condition, message); };
try {
  for (const viewport of [
    { platform: "desktop", width: 840, height: 930, theme: "dark" },
    { platform: "desktop", width: 840, height: 930, theme: "light" },
    { platform: "desktop", width: 390, height: 844, theme: "dark" },
    { platform: "nomad", width: 390, height: 844, theme: "dark" },
  ]) {
    const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(6000);
    const browserErrors = [], externalRequests = [];
    page.on("pageerror", error => browserErrors.push(String(error)));
    await page.route(/^https?:\/\//, async route => { externalRequests.push(route.request().url()); await route.abort(); });
    await page.goto(pathToFileURL(resolve(repo, `private/ux-streamline/build/${viewport.platform}/index.html`)).href);
    const root = page.locator(".st-fullscreen-modal");
    await root.waitFor();
    await page.addStyleTag({ content: `body.theme-dark{color-scheme:dark;--background-primary:#202020;--background-secondary:#292929;--background-modifier-border:#454545;--text-normal:#e6e6e6;--text-muted:#b3b3b3;--text-faint:#858585;--interactive-accent:#6da894;--interactive-accent-hover:#83b9a5;--background-modifier-form-field:#292929}` });
    if (viewport.theme === "dark") await page.evaluate(() => document.body.classList.add("theme-dark"));
    const prefix = `${viewport.platform}-${viewport.width}x${viewport.height}-${viewport.theme}`;
    const shot = async name => page.screenshot({ path: join(evidence, `${prefix}-${name}.png`), fullPage: false });
    const inspect = async (name) => {
      const result = await root.evaluate(element => {
        const visible = node => !!(node.getClientRects().length && getComputedStyle(node).visibility !== "hidden");
        const controls = [...element.querySelectorAll("input:not([type=checkbox]):not([type=radio]), select, textarea")].filter(visible).map(node => {
          const s = getComputedStyle(node), r = node.getBoundingClientRect();
          return { tag: node.tagName, type: node.type || "", fontFamily: s.fontFamily, fontSize: s.fontSize, height: Math.round(r.height), width: Math.round(r.width) };
        });
        const buttons = [...element.querySelectorAll("button")].filter(visible).map(node => {
          const s = getComputedStyle(node), r = node.getBoundingClientRect();
          return { label: (node.getAttribute("aria-label") || node.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 35), className: String(node.className), height: Math.round(r.height), minHeight: s.minHeight, radius: s.borderRadius, borderStyle: s.borderStyle, fontFamily: s.fontFamily, fontSize: s.fontSize };
        });
        const headings = [...element.querySelectorAll("h1,h2,h3,h4,.st-section-heading,summary")].filter(visible).map(node => {
          const s = getComputedStyle(node);
          return { text: node.textContent?.trim().replace(/\\s+/g, " ").slice(0, 70), tag: node.tagName, size: s.fontSize, weight: s.fontWeight, marginTop: s.marginTop, marginBottom: s.marginBottom };
        });
        const checks = [...element.querySelectorAll('input[type="checkbox"]')].filter(visible).map(node => { const r = node.getBoundingClientRect(); return { width: Math.round(r.width), height: Math.round(r.height), appearance: getComputedStyle(node).appearance }; });
        const rows = [...element.querySelectorAll(".st-field,.st-check-row,.st-setting-row,.st-form-row")].filter(visible).map(node => {
          const r = node.getBoundingClientRect();
          const label = node.querySelector(".st-setting-label,label");
          const lr = label?.getBoundingClientRect();
          const children = [...node.querySelectorAll("input,select,textarea,.st-quality-control")].filter(visible);
          const cr = children.map(control => control.getBoundingClientRect());
          return { className: String(node.className), width: Math.round(r.width), height: Math.round(r.height), labelCount: node.querySelectorAll("label,span").length, controlCount: node.querySelectorAll("input,select,textarea,button").length,
            labelTop: lr ? Math.round(lr.top) : null, firstControlTop: cr[0] ? Math.round(cr[0].top) : null,
            controlLeft: cr.length ? Math.round(Math.min(...cr.map(rect => rect.left))) : null,
            controlRight: cr.length ? Math.round(Math.max(...cr.map(rect => rect.right))) : null,
            controlWidth: cr.length === 1 ? Math.round(cr[0].width) : null };
        });
        const numberInputs = [...element.querySelectorAll('input[type="number"]')].filter(visible).map(node => Math.round(node.getBoundingClientRect().width));
        const modelSelect = element.querySelector(".st-settings-section .st-model-picker.st-setting-row select");
        const qualityField = element.querySelector(".st-settings-section .st-quality-control.st-setting-row");
        const bounds = node => { if (!node) return null; const r = node.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) }; };
        const alignment = modelSelect && qualityField ? { model: bounds(modelSelect), quality: bounds(qualityField.querySelector(".st-settings-choices") || qualityField) } : null;
        const promptTextButtons = [...element.querySelectorAll(".st-prompt-library .st-button.st-text-button")].filter(visible).map(node => {
          const s = getComputedStyle(node), r = node.getBoundingClientRect();
          return { height: Math.round(r.height), radius: s.borderRadius, fontFamily: s.fontFamily, fontSize: s.fontSize, className: String(node.className) };
        });
        const promptButtons = [...element.querySelectorAll(".st-prompt-library button")].filter(visible).map(node => ({ className: String(node.className), text: node.textContent?.trim() }));
        const rootRect = element.getBoundingClientRect();
        const layout = { rootLeft: Math.round(rootRect.left), rootRight: Math.round(rootRect.right), rootWidth: element.clientWidth, rootScrollWidth: element.scrollWidth,
          bodyClientWidth: element.querySelector(".st-body")?.clientWidth ?? null, bodyScrollWidth: element.querySelector(".st-body")?.scrollWidth ?? null,
          footerButtons: [...element.querySelectorAll(".st-footer button, .st-prompt-footer button")].filter(visible).map(node => { const r = node.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), text: node.textContent?.trim() }; }) };
        return { screen: element.querySelector("h1,h2")?.textContent?.trim() || "", controls, buttons, headings, checks, rows, numberInputs, alignment, promptTextButtons, promptButtons, layout };
      });
      const uniqueControlTypography = [...new Set(result.controls.map(control => `${control.fontFamily}|${control.fontSize}`))];
      check(uniqueControlTypography.length <= 1 && (!result.controls.length || result.controls.every(control => control.fontSize === "14px")), `${name}: form controls have inconsistent/non-14px typography: ${JSON.stringify(result.controls)}`);
      check(result.numberInputs.every(width => width <= 120), `${name}: numeric input exceeds 120px: ${JSON.stringify(result.numberInputs)}`);
      check(result.checks.every(item => item.width === 18 && item.height === 18), `${name}: checkbox geometry changed: ${JSON.stringify(result.checks)}`);
      check(result.layout.rootScrollWidth <= result.layout.rootWidth + 1 && (result.layout.bodyClientWidth === null || result.layout.bodyScrollWidth <= result.layout.bodyClientWidth + 1), `${name}: form content clips horizontally: ${JSON.stringify(result.layout)}`);
      check(result.layout.footerButtons.every(button => button.left >= result.layout.rootLeft - 1 && button.right <= result.layout.rootRight + 1 && button.top >= 0 && button.bottom <= viewport.height), `${name}: footer action is clipped by the viewport/modal: ${JSON.stringify(result.layout.footerButtons)}`);
      if (name === "settings-recognition") {
        check(!!result.alignment && Math.abs(result.alignment.model.left - result.alignment.quality.left) < 1 && Math.abs(result.alignment.model.right - result.alignment.quality.right) < 1, `${name}: model selector and quality segment edges do not align: ${JSON.stringify(result.alignment)}`);
      }
      if (name === "prompt-library") {
        check(result.promptButtons.length >= 2 && result.promptButtons.every(button => button.className.includes("st-button")), `${name}: buttons lack the shared button style: ${JSON.stringify(result.promptButtons)}`);
        const signatures = [...new Set(result.promptTextButtons.map(button => `${button.height}|${button.radius}|${button.fontFamily}|${button.fontSize}`))];
        check(signatures.length <= 1, `${name}: prompt action buttons have inconsistent dimensions/type: ${JSON.stringify(result.promptTextButtons)}`);
      }
      if (name === "prompt-library-saved-prompt") {
        check(result.promptTextButtons.length >= 4 && result.promptTextButtons.every(button => button.className.includes("st-button") && button.className.includes("st-text-button")), `${name}: the four prompt actions do not share the button style: ${JSON.stringify(result.promptTextButtons)}`);
        const signatures = [...new Set(result.promptTextButtons.map(button => `${button.height}|${button.radius}|${button.fontFamily}|${button.fontSize}`))];
        check(signatures.length === 1, `${name}: prompt actions differ in font/radius/height: ${JSON.stringify(result.promptTextButtons)}`);
      }
      if (name === "prompt-library-actions") {
        check(result.promptTextButtons.length >= 4 && result.promptTextButtons.every(button => button.className.includes("st-button") && button.className.includes("st-text-button")), `${name}: all prompt actions do not share the secondary button style: ${JSON.stringify(result.promptTextButtons)}`);
        check(result.layout.footerButtons.some(button => button.text?.includes("New prompt")), `${name}: new Markdown prompt action is not visible in its footer`);
      }
      reports.push({ viewport: prefix, name, ...result, uniqueControlTypography });
      await shot(name);
    };

    await root.locator('button[aria-label="Settings"]').click();
    await root.locator("h1").waitFor();
    await inspect("settings-connection");
    for (const tab of ["Recognition", "Automation (Updates)", "Storage"]) {
      await root.getByRole("tab", { name: tab, exact: true }).click();
      await inspect(`settings-${tab.toLowerCase()}`);
      if (tab === "Automation (Updates)") {
        await root.locator(".st-advanced-updates > summary").click();
        await inspect("settings-advanced-updates");
      }
    }
    await root.getByRole("tab", { name: "Recognition", exact: true }).click();
    // File-backed cleanup prompts replace the legacy inline textarea.
    check(await root.getByRole("combobox", { name: "Cleanup prompt note", exact: true }).count() === 1, `${prefix}: cleanup prompt note selector is missing`);
    await inspect("settings-cleanup-defaults");
    await root.locator('details:has(> summary:text-is("Advanced recognition")) > summary').click();
    await inspect("settings-advanced-recognition");
    await root.locator('details:has(> summary:text-is("Advanced recognition")) > summary').click();
    await root.getByRole("button", { name: "Open prompt library", exact: true }).click();
    await root.locator(".st-prompt-library").waitFor();
    await inspect("prompt-library");
    await root.getByRole("button", { name: "New prompt", exact: true }).click();
    await root.getByText("Created a Markdown prompt note.", { exact: true }).waitFor();
    await inspect("prompt-library-saved-prompt");
    await root.locator(".st-body").evaluate(element => { element.scrollTop = element.scrollHeight; });
    await inspect("prompt-library-actions");
    await root.getByRole("button", { name: "Back", exact: true }).click();

    await root.getByRole("tab", { name: "Connection", exact: true }).click();
    await root.getByLabel("Provider", { exact: true }).selectOption("subscription");
    if (viewport.platform === "desktop") {
      await page.evaluate(() => window.__streamlinedFixture.controller.setSubscriptionStatus({ connected: false, status: "Not connected" }));
      await root.getByRole("button", { name: "Connect ChatGPT account", exact: true }).waitFor();
      await inspect("chatgpt-connection-disconnected");
      check(await root.getByRole("button", { name: "Connect ChatGPT account", exact: true }).isVisible(), `${prefix}: synthetic disconnected ChatGPT state did not render Connect`);
      await page.evaluate(() => window.__streamlinedFixture.controller.setSubscriptionStatus({ connected: true, status: "Synthetic fixture account", email: "fixture@example.test" }));
      await root.getByRole("button", { name: "Disconnect ChatGPT account", exact: true }).waitFor();
      await inspect("chatgpt-connection-connected");
      check(await root.getByRole("button", { name: "Disconnect ChatGPT account", exact: true }).isVisible(), `${prefix}: synthetic connected ChatGPT state did not render Disconnect`);
    } else {
      await page.evaluate(() => window.__streamlinedFixture.controller.setSubscriptionStatus({ connected: false, status: "Not connected" }));
      await root.getByLabel("Desktop address", { exact: true }).waitFor();
      await inspect("nomad-disconnected-pairing");
      check(await root.getByLabel("Pairing code", { exact: true }).isVisible(), `${prefix}: disconnected Nomad state lacks pairing-code input`);
      check(await root.getByRole("button", { name: "Discover", exact: true }).isVisible(), `${prefix}: disconnected Nomad state lacks Discover`);
      await root.locator(".st-body").evaluate(element => { element.scrollTop = element.scrollHeight; });
      await inspect("nomad-disconnected-pairing-actions");
    }

    // Costs and budget form are synthetic fixture data only.
    const costsButton = root.locator('button[aria-label="Costs"]');
    if (await costsButton.count()) {
      await costsButton.click();
      await root.locator(".st-cost-settings").waitFor();
      await inspect("costs-budget");
      await root.locator(".st-cost-settings").evaluate(details => { details.open = true; });
      await root.locator(".st-cost-settings").scrollIntoViewIfNeeded();
      await inspect("costs-budget-expanded");
      await root.getByRole("button", { name: "Back", exact: true }).click();
    }

    await root.getByRole("button", { name: "Cancel", exact: true }).click();
    await root.locator('button[aria-label="Configure Research"]').click();
    await root.locator(".st-form").waitFor();
    await inspect("source-configuration");
    const sourceAdvanced = root.locator(".st-settings-disclosure").filter({ hasText: "Advanced recognition" }).first();
    if (await sourceAdvanced.count()) {
      await sourceAdvanced.locator("summary").click();
      await root.locator(".st-body").evaluate(body => { body.scrollTop = body.scrollHeight; });
      await inspect("source-advanced-settings");
      await root.locator(".st-body").evaluate(body => { body.scrollTop = 0; });
      await sourceAdvanced.locator("summary").click();
    }
    const sourcePicker = root.locator(".st-output-folder-field").getByRole("button", { name: "Choose folder", exact: true });
    if (await sourcePicker.count()) {
      await sourcePicker.click();
      await root.locator(".st-output-browser").waitFor();
      await inspect("source-output-folder-picker");
      await root.getByRole("button", { name: "Cancel", exact: true }).click();
    }
    await root.getByRole("button", { name: "Cancel", exact: true }).click();
    const expandJournal = root.getByRole("button", { name: "Expand Journal", exact: true });
    if (await expandJournal.count()) await expandJournal.click();
    const notebookDetails = root.getByRole("button", { name: "Notebook details: Reflection", exact: true }).first();
    if (await notebookDetails.count()) {
      await notebookDetails.click();
      await root.locator(".st-detail-controls").waitFor();
      await root.locator(".st-detail-controls").getByRole("button", { name: "Clean up document", exact: true }).click();
      await root.locator(".st-cleanup-workflow").waitFor();
      await inspect("cleanup-run-options");
      await root.getByRole("button", { name: "Cancel", exact: true }).click();
      await root.locator(".st-detail-controls").getByRole("button", { name: "Re-recognize pages", exact: true }).click();
      await root.locator(".st-reprocess-workflow").waitFor();
      await inspect("rerecognition-run-options");
    }

    assert.equal(browserErrors.length, 0, `${prefix}: browser errors: ${browserErrors.join("; ")}`);
    assert.equal(externalRequests.length, 0, `${prefix}: fixture made external requests: ${externalRequests.join(", ")}`);
    await page.close();
  }
} finally { await browser.close(); }

const report = { verification: "headless Chrome against local synthetic fixture", themes: ["desktop dark", "desktop light", "desktop narrow dark", "Nomad narrow dark"], providerCalls: 0, externalRequests: 0, assertions: assertionCount, reports: reports.map(({ viewport, name, uniqueControlTypography, numberInputs, checks, alignment, promptTextButtons, layout }) => ({ viewport, name, uniqueControlTypography, numberInputs, checks, alignment, promptTextButtons, layout })), evidence };
await writeFile(join(evidence, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
