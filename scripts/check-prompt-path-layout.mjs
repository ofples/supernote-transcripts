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
const output = resolve(root, "test-artifacts/prompt-path-layout");
await mkdir(output, { recursive: true });

const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_EXECUTABLE_PATH ? { executablePath: resolve(process.env.CHROME_EXECUTABLE_PATH) } : {}) });
const reports = [];
try {
  for (const platform of ["desktop", "nomad"]) {
    execFileSync(process.execPath, ["scripts/build-streamlined-ui-fixture.mjs", `--platform=${platform}`], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
    const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, colorScheme: "light" });
    page.setDefaultTimeout(7000);
    const errors = [];
    const external = [];
    page.on("pageerror", error => errors.push(String(error)));
    page.on("request", request => { if (/^https?:/i.test(request.url())) external.push(request.url()); });
    await page.goto(pathToFileURL(resolve(root, `private/ux-streamline/build/${platform}/index.html`)).href);
    await page.locator(".st-fullscreen-modal").waitFor();
    const modal = page.locator(".st-fullscreen-modal:not(.st-native-settings)");
    await modal.getByRole("button", { name: "Settings" }).click();
    await modal.getByRole("tab", { name: "Recognition" }).click();
    const modalPrompt = modal.getByRole("combobox", { name: "Recognition prompt note" });
    await page.waitForFunction(() => [...document.querySelectorAll(".st-fullscreen-modal:not(.st-native-settings) select")].some(select => select.options.length >= 6));
    const modalGeometry = await modalPrompt.evaluate(select => {
      const field = select.closest(".st-prompt-file-field");
      const picker = field?.querySelector(".st-prompt-file-picker");
      const button = picker?.querySelector(".st-prompt-file-controls button");
      const label = field?.querySelector(".st-prompt-file-label");
      return { overflow: !!field && field.scrollWidth > field.clientWidth + 1,
        buttonWidth: button?.getBoundingClientRect().width ?? 0,
        labelLeft: label?.getBoundingClientRect().left ?? 0,
        pickerLeft: picker?.getBoundingClientRect().left ?? 0 };
    });
    assert.equal(modalGeometry.overflow, false, `${platform}: modal prompt field overflows`);
    assert(modalGeometry.buttonWidth > 0 && modalGeometry.buttonWidth < 180, `${platform}: modal Search notes is not compact`);
    assert(modalGeometry.labelLeft <= modalGeometry.pickerLeft + 4, `${platform}: modal prompt label is unexpectedly indented`);
    await page.screenshot({ path: join(output, `${platform}-modal-settings.png`), fullPage: false });
    await page.locator(".st-fullscreen-modal .st-close").click();
    await page.evaluate(() => {
      // Obsidian's native settings rules are deliberately present in the
      // fixture, since plugin selectors must beat these flex host defaults.
      const host = document.createElement("style");
      host.textContent = `.setting-item-control{display:flex;flex:1;justify-content:flex-end;align-items:center;min-width:0}.setting-item-name{flex:1;min-width:0}`;
      document.head.append(host);
      const { settingTab } = window.__streamlinedFixture;
      document.body.append(settingTab.containerEl);
      settingTab.display();
    });
    const settings = page.locator(".st-fullscreen-modal.st-native-settings");
    await settings.waitFor();

    for (const theme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate(themeName => {
        document.documentElement.classList.toggle("theme-dark", themeName === "dark");
        document.documentElement.classList.toggle("theme-light", themeName === "light");
        if (themeName === "dark") document.documentElement.style.cssText += ";--background-primary:#202124;--background-secondary:#292a2d;--background-modifier-border:#45474b;--text-normal:#e7e7e7;--text-muted:#b2b2b2;--text-faint:#888;--interactive-accent:#83b5a4;--background-modifier-form-field:#292a2d";
        else document.documentElement.style.cssText = "";
        document.body.style.backgroundColor = "var(--background-primary)";
      }, theme);
      for (const size of [{ width: 1100, height: 760 }, { width: 420, height: 510 }]) {
        await page.setViewportSize(size);
        // Force a distinct available settings host width in the wide case;
        // narrow acceptance follows the viewport and must never escape it.
        await page.evaluate(width => {
          const host = document.querySelector(".st-native-settings-host");
          if (host) host.style.width = width > 600 ? "760px" : "100%";
        }, size.width);
        await settings.getByRole("tab", { name: "Recognition" }).click();
        const prompt = settings.getByRole("combobox", { name: "Recognition prompt note" });
        await page.waitForFunction(() => [...document.querySelectorAll(".st-native-settings select")].some(select => select.options.length >= 6));
        const geometry = await prompt.evaluate(select => {
          const field = select.closest(".st-prompt-file-field");
          const label = field?.querySelector(".st-prompt-file-label");
          const picker = field?.querySelector(".st-prompt-file-picker");
          const button = picker?.querySelector(".st-prompt-file-controls button");
          const status = picker?.querySelector(".st-prompt-file-status");
          const r = (el) => el?.getBoundingClientRect();
          const sr = r(select), br = r(button), lr = r(label), cr = r(field), pr = r(picker), tr = r(status);
          return {
            fieldClass: field?.className ?? "",
            overflow: !!field && (field.scrollWidth > field.clientWidth + 1 || cr.right > window.innerWidth + 1),
            labelLeft: lr?.left ?? null,
            pickerLeft: pr?.left ?? null,
            selectWidth: sr?.width ?? 0,
            pickerWidth: pr?.width ?? 0,
            buttonWidth: br?.width ?? 0,
            buttonHeight: br?.height ?? 0,
            buttonTop: br?.top ?? 0,
            selectHeight: sr?.height ?? 0,
            selectTop: sr?.top ?? 0,
            statusText: status?.textContent ?? null,
            statusHeight: tr?.height ?? 0,
            controlHeight: cr?.height ?? 0,
          };
        });
        await page.screenshot({ path: join(output, `${platform}-${theme}-${size.width}x${size.height}.png`), fullPage: false });
        if (theme === "dark" && size.width < 600)
          await page.screenshot({ path: join(output, `${platform}-narrow-footer.png`), fullPage: false });
        assert.equal(geometry.overflow, false, `${platform}/${theme}/${size.width}: prompt control overflows`);
        assert(geometry.selectWidth > 0, `${platform}/${theme}/${size.width}: prompt select is missing`);
        assert(geometry.buttonWidth > 0 && geometry.buttonWidth < 180, `${platform}/${theme}/${size.width}: Search notes button is not compact (${geometry.buttonWidth}px)`);
        if (geometry.selectWidth + geometry.buttonWidth <= geometry.pickerWidth + 1)
          assert(Math.abs(geometry.buttonHeight - geometry.selectHeight) <= 1 && Math.abs(geometry.buttonTop - geometry.selectTop) <= 1, `${platform}/${theme}/${size.width}: prompt select and Search notes are not aligned when they fit`);
        assert.equal(geometry.statusText, "", `${platform}/${theme}/${size.width}: idle prompt status is not empty`);
        assert(geometry.statusHeight < 4, `${platform}/${theme}/${size.width}: idle status reserves a blank row (${geometry.statusHeight}px)`);
        assert(geometry.labelLeft <= geometry.pickerLeft + 4, `${platform}/${theme}/${size.width}: field label is unexpectedly right-aligned`);

        const outer = await settings.evaluate(el => ({
          overflow: el.scrollWidth > el.clientWidth + 1,
          footerReachable: !!el.querySelector(".st-footer .st-primary"),
          footerBottom: el.querySelector(".st-footer")?.getBoundingClientRect().bottom ?? Infinity,
          viewportBottom: window.innerHeight,
        }));
        assert.equal(outer.overflow, false, `${platform}/${theme}/${size.width}: settings surface overflows`);
        assert(outer.footerReachable && outer.footerBottom <= outer.viewportBottom + 1, `${platform}/${theme}/${size.width}: settings footer is not reachable`);
        reports.push({ platform, theme, size, geometry, footer: outer });
      }
    }

    // Check prompts and the main output path. Digest destinations now live in
    // the Digests workflow and are exercised by check-digest-workflow-ui.mjs.
    await page.setViewportSize({ width: 1100, height: 760 });
    await page.emulateMedia({ colorScheme: "dark" });
    await settings.getByRole("tab", { name: "Recognition" }).click();
    const promptsCard = settings.locator(".st-settings-prompts");
    await promptsCard.screenshot({ path: join(output, `${platform}-dark-prompts-card.png`) });
    await settings.getByRole("tab", { name: "Connection" }).click();
    const outputCard = settings.locator(".st-configuration-card").filter({ hasText: "Transcript output" }).first();
    await outputCard.screenshot({ path: join(output, `${platform}-dark-output-card.png`) });
    const outputPath = settings.getByRole("textbox", { name: "Default transcript folder" });
    await outputPath.fill("Supernote Transcripts/2026/November/Long nested destination path");
    const outputPathGeometry = await outputPath.evaluate(input => {
      const row = input.closest(".st-setting-row");
      return { overflow: !!row && row.scrollWidth > row.clientWidth + 1 };
    });
    assert.equal(outputPathGeometry.overflow, false, `${platform}: long transcript path overflows its settings row`);

    // Source-specific prompt overrides use the same picker under a details
    // panel. Exercise selection and search there as a regression guard.
    await page.setViewportSize({ width: 1100, height: 760 });
    await page.locator(".st-native-settings-toolbar").getByRole("button", { name: "Open Sources" }).click();
    await settings.locator(".st-edit").first().click();
    const overrides = settings.locator(".st-source-prompts");
    await overrides.waitFor();
    if (!await overrides.evaluate(el => el.open)) await overrides.locator("summary").click();
    const sourceSelect = overrides.getByRole("combobox", { name: "Recognition prompt note" });
    await page.waitForFunction(() => [...document.querySelectorAll(".st-source-prompts select")].some(select => select.options.length >= 6));
    await sourceSelect.selectOption("Reference/Formatting conventions.md");
    assert.equal(await sourceSelect.inputValue(), "Reference/Formatting conventions.md", `${platform}: source prompt note could not be selected`);
    await overrides.getByRole("button", { name: "Search notes" }).first().click();
    const search = overrides.getByRole("searchbox", { name: "Search Markdown notes for Recognition prompt note" });
    await search.fill("Formatting conventions");
    assert.equal(await sourceSelect.locator("option").filter({ hasText: "Formatting conventions" }).count(), 1, `${platform}: source prompt search failed`);
    await page.screenshot({ path: join(output, `${platform}-source-override.png`) });
    assert.deepEqual(errors, [], `${platform}: browser runtime errors ${JSON.stringify(errors)}`);
    assert.deepEqual(external, [], `${platform}: fixture requested external URLs ${JSON.stringify(external)}`);
    await page.close();
  }
} finally { await browser.close(); }

console.log(JSON.stringify({ syntheticOnly: true, networkRequests: 0, reports, screenshots: output }, null, 2));
