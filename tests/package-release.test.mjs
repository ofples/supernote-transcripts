import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";

const sourceScript = await fs.readFile(new URL("../scripts/package-release.mjs", import.meta.url));
const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
async function fixture(t) {
  const root = await fs.mkdtemp(join(tmpdir(), "supernote-release-"));
  t.after(async () => {
    const actual = await fs.realpath(root), parent = await fs.realpath(tmpdir());
    assert(actual.startsWith(parent + sep) && basename(actual).startsWith("supernote-release-"));
    await fs.rm(actual, { recursive: true, force: true });
  });
  const put = async (name, text) => {
    await fs.mkdir(resolve(root, name, ".."), { recursive: true });
    await fs.writeFile(join(root, name), text);
  };
  await put("scripts/package-release.mjs", sourceScript);
  await put(".gitignore", "main.js\ntest-artifacts/\nprivate/\n");
  await put("package.json", JSON.stringify({ version: "0.18.0" }));
  await put("manifest.json", JSON.stringify({ id: "nomad-transcripts", version: "0.18.0" }));
  await put("package-lock.json", JSON.stringify({ version: "0.18.0", packages: { "": { version: "0.18.0" } } }));
  for (const name of ["styles.css", "LICENSE", "NOTICE.md", "THIRD-PARTY-LICENSES/example/LICENSE"])
    await put(name, "Synthetic release fixture\n");
  // These are deliberately present and must never become public assets.
  await put("private/data.json", '{"secret":"synthetic-secret"}');
  await put("private/notebook.note", "synthetic private notebook");
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe", encoding: "utf8" });
  git("init", "-q");
  const commit = () => {
    git("add", ".");
    git("-c", "user.name=Release fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Fixture");
  };
  commit();
  await put("main.js", "module.exports = {}; // synthetic generated runtime\n");
  const run = () => execFileSync(process.execPath, ["scripts/package-release.mjs"], { cwd: root, encoding: "utf8", stdio: "pipe" });
  return { root, put, commit, run };
}

test("release ZIP contains only the runtime and licensing allowlist, with verified hashes", async t => {
  const f = await fixture(t);
  const result = JSON.parse(f.run());
  const names = JSON.parse(execFileSync(python, ["-c", "import json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps(z.namelist()))", join(result.output, "supernote-transcripts-0.18.0.zip")], { encoding: "utf8" }));
  assert.deepEqual(names, ["LICENSE", "NOTICE.md", "THIRD-PARTY-LICENSES/example/LICENSE", "main.js", "manifest.json", "styles.css"].sort().map(name => "nomad-transcripts/" + name));
  assert(!names.some(name => /private|\.note|data\.json/.test(name)));
  const zip = await fs.readFile(join(result.output, "supernote-transcripts-0.18.0.zip"));
  const hash = createHash("sha256").update(zip).digest("hex");
  assert((await fs.readFile(join(result.output, "SHA256SUMS"), "utf8")).includes(hash + "  supernote-transcripts-0.18.0.zip"));
  const again = JSON.parse(f.run());
  assert.equal(createHash("sha256").update(await fs.readFile(join(again.output, "supernote-transcripts-0.18.0.zip"))).digest("hex"), hash);
});

test("packaging refuses an uncommitted release tree", async t => {
  const f = await fixture(t);
  await f.put("NOTICE.md", "Uncommitted change");
  assert.throws(f.run, error => String(error.stderr).includes("Commit the validated release tree"));
});

test("packaging refuses mismatched package metadata", async t => {
  const f = await fixture(t);
  await f.put("manifest.json", JSON.stringify({ id: "nomad-transcripts", version: "0.17.1" }));
  f.commit();
  assert.throws(f.run, error => String(error.stderr).includes("same release version"));
});
