import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { build } from "esbuild";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); }
catch (error) {
  const moduleRoot = process.env.PLAYWRIGHT_MODULE_ROOT;
  if (!moduleRoot) throw new Error("Playwright is not resolvable; install it locally or set PLAYWRIGHT_MODULE_ROOT", { cause: error });
  ({ chromium } = require(join(resolve(moduleRoot), "playwright")));
}
const output = resolve(root, "test-artifacts/prompt-diagram-ui");
await mkdir(output, { recursive: true });
const cropBundle = await build({ entryPoints: [resolve(root, "src/diagrams.ts")], bundle: true, write: false, platform: "browser", format: "iife", globalName: "DiagramSmoke", target: "chrome120" });
execFileSync(process.execPath, ["scripts/build-streamlined-ui-fixture.mjs", "--platform=desktop"], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });

const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_EXECUTABLE_PATH ? { executablePath: resolve(process.env.CHROME_EXECUTABLE_PATH) } : {}) });
const reports = [];
try {
  const page = await browser.newPage({ viewport: { width: 1040, height: 700 } });
  await page.addScriptTag({ content: cropBundle.outputFiles[0].text });
  const cropSmoke = await page.evaluate(async () => {
    const source = document.createElement("canvas"); source.width = 100; source.height = 80;
    const context = source.getContext("2d");
    context.fillStyle = "red"; context.fillRect(0, 0, 50, 80);
    context.fillStyle = "blue"; context.fillRect(50, 0, 50, 80);
    const original = source.toDataURL("image/png");
    const output = await window.DiagramSmoke.cropDiagram(original, [0.5, 0, 0.5, 1], { padding: 0 });
    const cropped = await createImageBitmap(await (await fetch(output)).blob());
    const result = document.createElement("canvas"); result.width = cropped.width; result.height = cropped.height;
    const outputContext = result.getContext("2d"); outputContext.drawImage(cropped, 0, 0);
    const pixel = [...outputContext.getImageData(Math.floor(cropped.width / 2), Math.floor(cropped.height / 2), 1, 1).data];
    cropped.close();
    return { width: result.width, height: result.height, pixel, originalUnchanged: source.toDataURL("image/png") === original };
  });
  assert.deepEqual(cropSmoke, { width: 50, height: 80, pixel: [0, 0, 255, 255], originalUnchanged: true }, "real browser canvas crop pipeline failed");
  page.setDefaultTimeout(7000);
  const errors = [];
  const external = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("request", (request) => { if (/^https?:/i.test(request.url()) && !request.url().startsWith("http://127.0.0.1")) external.push(request.url()); });
  await page.goto(pathToFileURL(resolve(root, "private/ux-streamline/build/desktop/index.html")).href);
  await page.locator(".st-fullscreen-modal").waitFor();
  const viewportStates = [
    { width: 400, height: 360 },
    { width: 760, height: 560 },
    { width: 1040, height: 440 },
  ];

  // Exercise the detail evidence card and the crop editor at narrow, medium,
  // and short desktop heights before visiting the native settings view.
  for (const size of viewportStates) {
    await page.setViewportSize(size);
    if (!await page.locator(".st-notebook-details-action").count()) await page.getByRole("button", { name: "Expand Journal" }).click();
    await page.locator(".st-notebook-details-action").first().click();
    const evidence = page.locator(".st-diagram-evidence");
    await evidence.waitFor();
    await evidence.scrollIntoViewIfNeeded();
    assert.equal(await evidence.locator(".st-diagram-evidence-version img").count(), 2, `diagram preview pair missing at ${size.width}px`);
    assert.equal(await evidence.getByText("Page 2: Synthetic evidence could not be cropped; review the page and adjust the crop.", { exact: true }).count(), 1, `page-level diagram issue missing at ${size.width}px`);
    await page.screenshot({ path: join(output, `diagram-evidence-${size.width}x${size.height}.png`) });
    const refine = evidence.getByRole("button", {name:"Refine with AI"});
    const editor = page.locator(".st-diagram-refine-modal");
    await refine.click();
    await editor.getByRole("button",{name:"Cancel"}).click();
    assert.equal(await page.evaluate(()=>window.__streamlinedFixture.controller.actionCounters.diagramRetries ?? 0),reports.length);
    await refine.click();
    await editor.getByLabel("Additional instructions (optional)").fill("Increase label size.");
    assert.ok(await editor.evaluate(m=>m.scrollWidth<=m.clientWidth), "diagram editor overflows horizontally");
    assert.ok(await editor.evaluate(m=>m.querySelector(".st-diagram-refine-footer").getBoundingClientRect().bottom<=m.getBoundingClientRect().bottom+1), "diagram footer is clipped");
    await page.screenshot({ path: join(output, `diagram-refine-${size.width}x${size.height}.png`) });
    await editor.getByRole("button",{name:"Generate",exact:true}).click();
    assert.equal(await page.evaluate(()=>window.__streamlinedFixture.controller.actionCounters.diagramRetries),reports.length+1);
    await evidence.getByRole("button",{name:"Use generated"}).click();
    await evidence.getByRole("button",{name:"Use original"}).click();
    assert.equal(await page.evaluate(()=>window.__streamlinedFixture.controller.actionCounters.diagramVersionSelections),2*(reports.length+1));
    await evidence.getByRole("button", { name: "Adjust crop" }).click();
    const crop = page.locator(".st-diagram-crop-modal");
    await crop.waitFor();
    const cropGeometry = await crop.evaluate((element) => ({
      overflow: element.scrollWidth > element.clientWidth + 1,
      image: !!element.querySelector(".st-diagram-crop-preview img")?.naturalWidth,
      previewHeight: element.querySelector(".st-diagram-crop-preview")?.getBoundingClientRect().height ?? 0,
      outline: (() => {
        const rect = element.querySelector(".st-diagram-crop-outline")?.getBoundingClientRect();
        return !!rect && rect.width > 0 && rect.height > 0;
      })(),
      footerVisible: element.querySelector(".st-actions")?.getBoundingClientRect().bottom <= window.innerHeight + 1,
      scrollAvailable: element.querySelector(".modal-content")?.scrollHeight > element.querySelector(".modal-content")?.clientHeight,
    }));
    assert.equal(cropGeometry.overflow, false, `crop editor overflow at ${size.width}px`);
    assert.equal(cropGeometry.image, true, `page preview missing at ${size.width}px`);
    assert(cropGeometry.previewHeight >= 96, `crop preview collapsed below 96px at ${size.width}x${size.height}`);
    assert.equal(cropGeometry.outline, true, `crop outline is not visible at ${size.width}x${size.height}`);
    assert.equal(cropGeometry.footerVisible, true, `crop actions are below viewport at ${size.width}x${size.height}`);
    if (size.width === 400) assert.equal(cropGeometry.scrollAvailable, true, `crop fields cannot scroll into view at ${size.width}x${size.height}`);
    await crop.locator(".st-diagram-crop-preview").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, `diagram-crop-${size.width}x${size.height}.png`) });
    await crop.getByRole("spinbutton", { name: "Left percent" }).fill("0");
    assert.equal(await crop.getByRole("spinbutton", { name: "Left percent" }).inputValue(), "0", "zero crop position was clamped away");
    const widthInput = crop.getByRole("spinbutton", { name: "Width percent" });
    await widthInput.fill("150");
    assert.equal(await widthInput.inputValue(), "100", "crop size did not reflect its clamped value");
    await crop.getByRole("spinbutton", { name: "Top percent" }).fill("");
    await crop.getByRole("spinbutton", { name: "Height percent" }).click();
    await crop.getByRole("spinbutton", { name: "Height percent" }).scrollIntoViewIfNeeded();
    const lastFieldBottom = await crop.getByRole("spinbutton", { name: "Height percent" }).evaluate((field) => field.getBoundingClientRect().bottom);
    const actionTop = await crop.locator(".st-actions").evaluate((actions) => actions.getBoundingClientRect().top);
    assert(lastFieldBottom <= actionTop, `last crop field is hidden behind actions at ${size.width}x${size.height}`);
    assert.notEqual(await crop.getByRole("spinbutton", { name: "Top percent" }).inputValue(), "", "empty crop value was silently treated as zero");
    await crop.getByRole("button", { name: "Apply crop" }).click();
    await crop.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.__streamlinedFixture.controller.actionCounters.diagramCropAdjustments), reports.length + 1, "crop apply did not call the synthetic controller");
    reports.push({ size, cropGeometry });
    await page.locator(".st-fullscreen-modal .st-back").click();
  }

  // Mount native Settings to verify editable global prompt defaults, diagram
  // mode and key controls, plus the standalone Markdown library and footer.
  await page.locator(".st-fullscreen-modal .st-close").click();
  await page.evaluate(() => {
    const { settingTab } = window.__streamlinedFixture;
    window.__promptFilesFailure = true;
    document.body.append(settingTab.containerEl);
    settingTab.display();
  });
  const settings = page.locator(".st-fullscreen-modal.st-native-settings");
  await settings.waitFor();
  let createdPrompts = 0;
  for (const size of viewportStates) {
    await page.setViewportSize(size);
    await settings.getByRole("tab", { name: "Recognition" }).click();
    const recognitionPrompt = settings.getByRole("combobox", { name: "Recognition prompt note" });
    if (size.width === 400) {
      const promptPicker = recognitionPrompt.locator('xpath=ancestor::*[contains(@class,"st-prompt-file-picker")][1]');
      await promptPicker.getByText("Prompt notes could not be loaded.", { exact: true }).waitFor();
      const retry = promptPicker.getByRole("button", { name: "Retry" });
      assert.equal(await retry.isVisible(), true, "failed Markdown listing did not expose Retry");
      await page.evaluate(() => { window.__promptFilesFailure = false; });
      await retry.click();
    }
    await page.waitForFunction(() => [...document.querySelectorAll(".st-fullscreen-modal.st-native-settings select")].some((select) => select.options.length >= 6));
    assert(await recognitionPrompt.locator("option").count() >= 6, `any-Markdown prompt options missing at ${size.width}px`);
    assert.equal(await recognitionPrompt.locator('option[value="Reference/Formatting conventions.md"]').count(), 1, `an arbitrary Markdown note was not selectable at ${size.width}px`);
    assert.equal(await recognitionPrompt.locator("option").filter({ hasText: /^Fixture glossary · / }).count(), 2, `same-name vault notes are not disambiguated at ${size.width}px`);
    await settings.getByRole("button", { name: "Search notes" }).first().click();
    const promptSearch = settings.getByRole("searchbox", { name: "Search Markdown notes for Recognition prompt note" });
    await promptSearch.fill("Formatting conventions");
    assert.equal(await recognitionPrompt.locator("option").filter({ hasText: "Formatting conventions" }).count(), 1, `vault note search failed at ${size.width}px`);
    await promptSearch.fill("");
    const diagrams = settings.locator(".st-diagram-settings");
    assert.equal(await diagrams.getByRole("combobox", { name: "Diagram handling" }).inputValue(), "generate", `diagram mode did not load at ${size.width}px`);
    const imageDetails = diagrams.locator("details");
    if (!await imageDetails.evaluate((element) => element.open)) await imageDetails.locator("summary").click();
    assert.equal(await diagrams.getByRole("textbox", { name: "Image endpoint" }).inputValue(), "https://fixture.invalid/images", `image endpoint missing at ${size.width}px`);
    const settingsGeometry = await settings.evaluate((element) => ({
      overflow: element.scrollWidth > element.clientWidth + 1,
      saveVisible: element.querySelector(".st-footer .st-primary")?.getBoundingClientRect().bottom <= window.innerHeight + 1,
    }));
    assert.equal(settingsGeometry.overflow, false, `settings overflow at ${size.width}px`);
    assert.equal(settingsGeometry.saveVisible, true, `settings Save footer is below viewport at ${size.width}x${size.height}`);
    await page.screenshot({ path: join(output, `diagram-settings-${size.width}x${size.height}.png`) });
    await settings.getByRole("button", { name: "Open prompt library" }).click();
    const library = settings.locator(".st-prompt-library");
    await library.waitFor();
    if (size.width === 400) {
      await library.getByText("Prompt notes need attention (1)", { exact: true }).click();
      assert(await library.getByText("Broken note.md", { exact: false }).count(), "library did not surface malformed prompt notes");
      await library.getByRole("button", { name: "Edit note" }).click();
      await library.getByText("Opened prompt note in Obsidian.", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__streamlinedFixture.controller.actionCounters.openedOutputs.includes("_supernote/Prompts/Broken note.md")), true, "diagnostic Edit note did not open the note");
    }
    const promptRows = await library.locator(".st-prompt-file-row").allTextContents();
    assert(promptRows.length >= 1 && promptRows.every((text) => /recognition/i.test(text)), `prompt scope list was not filtered at ${size.width}px`);
    await library.getByRole("tab", { name: "Digest", exact: true }).click();
    const digestPromptRows = await library.locator(".st-prompt-file-row").allTextContents();
    assert(digestPromptRows.some((text) => text.includes("Fixture digest")), `Digest prompt scope is missing at ${size.width}px`);
    assert(digestPromptRows.every((text) => /digest/i.test(text)), `Digest prompt list contains another scope at ${size.width}px`);
    await library.getByRole("tab", { name: "Recognition", exact: true }).click();
    const libraryGeometry = await settings.evaluate((element) => ({
      overflow: element.scrollWidth > element.clientWidth + 1,
      footerVisible: element.querySelector(".st-prompt-footer")?.getBoundingClientRect().bottom <= window.innerHeight + 1,
      content: element.querySelector(".st-body")?.getBoundingClientRect(),
    }));
    assert.equal(libraryGeometry.overflow, false, `prompt library overflow at ${size.width}px`);
    assert.equal(libraryGeometry.footerVisible, true, `prompt library actions are below viewport at ${size.width}x${size.height}`);
    await page.screenshot({ path: join(output, `prompt-library-${size.width}x${size.height}.png`) });
    await settings.getByRole("button", { name: "New prompt" }).click();
    createdPrompts++;
    await page.waitForFunction((expected) => window.__streamlinedFixture.controller.actionCounters.promptCreated === expected, createdPrompts);
    await settings.getByRole("button", { name: "Back" }).click();
    reports.push({ size, settingsGeometry, libraryGeometry });
  }

  await page.locator(".st-native-settings-toolbar").getByRole("button", { name: "Open Sources" }).click();
  await settings.locator(".st-edit").first().click();
  const sourcePromptOverrides = settings.locator(".st-source-prompts");
  await sourcePromptOverrides.waitFor();
  if (!await sourcePromptOverrides.evaluate((element) => element.open)) await sourcePromptOverrides.locator("summary").click();
  for (const size of viewportStates) {
    await page.setViewportSize(size);
    const sourcePrompt = sourcePromptOverrides.getByRole("combobox", { name: "Recognition prompt note" });
    await page.waitForFunction(() => [...document.querySelectorAll(".st-source-prompts select")].some((select) => select.options.length >= 6));
    assert.equal(await sourcePrompt.inputValue(), "", `source prompt override did not inherit at ${size.width}px`);
    assert.equal(await sourcePromptOverrides.getByRole("combobox", { name: "Source diagram handling" }).inputValue(), "extract", `source diagram mode missing at ${size.width}px`);
    const sourceGeometry = await settings.evaluate((element) => ({ overflow: element.scrollWidth > element.clientWidth + 1 }));
    assert.equal(sourceGeometry.overflow, false, `source prompt settings overflow at ${size.width}px`);
    await page.screenshot({ path: join(output, `source-prompts-${size.width}x${size.height}.png`) });
    if (size.width === 400) {
      await sourcePrompt.selectOption("Reference/Formatting conventions.md");
      assert.equal(await sourcePrompt.inputValue(), "Reference/Formatting conventions.md", "source prompt could not select any Markdown note");
      await sourcePrompt.selectOption("");
    }
  }

  assert.deepEqual(errors, [], `browser runtime errors: ${JSON.stringify(errors)}`);
  assert.deepEqual(external, [], `fixture unexpectedly requested external URLs: ${JSON.stringify(external)}`);
  await page.close();
} finally { await browser.close(); }

console.log(JSON.stringify({ syntheticOnly: true, externalRequests: 0, reports, screenshots: output }, null, 2));
