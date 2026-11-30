import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
if (git("status", "--porcelain", "--untracked-files=normal"))
  throw Error("Commit the validated release tree before packaging it. Private evidence and build outputs must stay ignored.");
const commit = git("rev-parse", "HEAD");
const json = async (name) => JSON.parse(await readFile(join(root, name), "utf8"));
const [manifest, pkg, lock] = await Promise.all([json("manifest.json"), json("package.json"), json("package-lock.json")]);
const version = manifest.version;
if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version) || manifest.id !== "nomad-transcripts" ||
    pkg.version !== version || lock.version !== version || lock.packages?.[""]?.version !== version)
  throw Error("Manifest, package and lockfile must identify the same release version.");

const licenses = "THIRD-PARTY-LICENSES";
async function collect(folder) {
  const result = [];
  for (const name of (await readdir(join(root, folder))).sort()) {
    const relative = folder + "/" + name;
    const info = await lstat(join(root, relative));
    if (info.isSymbolicLink()) throw Error("Release license files cannot be symlinks.");
    if (info.isDirectory()) result.push(...await collect(relative));
    else if (info.isFile()) result.push(relative);
    else throw Error("Unexpected release license file type.");
  }
  return result;
}
// Do not expand this to a repository/vault glob: this is the publication boundary.
const loose = ["main.js", "manifest.json", "styles.css", "LICENSE", "NOTICE.md"];
const selected = [...loose, ...await collect(licenses)].sort();
for (const relative of selected) {
  const info = await lstat(join(root, relative));
  if (!info.isFile() || info.isSymbolicLink() || info.size === 0)
    throw Error("Missing or invalid release input: " + relative);
}
if (!selected.some(name => name.startsWith(licenses + "/"))) throw Error("Include bundled third-party license texts.");
const output = join(root, "test-artifacts", "releases", version);
await mkdir(output, { recursive: true });
for (const name of loose) await copyFile(join(root, name), join(output, name));
const archiveName = `supernote-transcripts-${version}.zip`;
const archive = join(output, archiveName);
const entries = selected.map(name => ({ source: join(root, name), entry: manifest.id + "/" + name }));
const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const result = spawnSync(python, ["-c", `
import json, sys, zipfile
entries = json.load(sys.stdin)
with zipfile.ZipFile(sys.argv[1], 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    for item in entries:
        info = zipfile.ZipInfo(item['entry'], (1980, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.create_system = 3
        info.external_attr = 0o100644 << 16
        with open(item['source'], 'rb') as source:
            archive.writestr(info, source.read())
with zipfile.ZipFile(sys.argv[1]) as archive:
    assert archive.namelist() == [item['entry'] for item in entries]
    assert archive.testzip() is None
`, archive], { input: JSON.stringify(entries), encoding: "utf8" });
if (result.error || result.status !== 0)
  throw Error("Python 3 ZIP creation/verification failed: " + (result.error?.message ?? result.stderr));
const assets = [...loose, archiveName];
const digests = [];
for (const name of assets) {
  const bytes = await readFile(join(output, name));
  digests.push({ name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
}
await writeFile(join(output, "SHA256SUMS"), digests.map(file => `${file.sha256}  ${file.name}\n`).join(""));
await writeFile(join(output, "release-metadata.json"), JSON.stringify({ version, commit, archiveEntries: entries.map(item => item.entry), assets: digests }, null, 2) + "\n");
console.log(JSON.stringify({ version, commit, archiveEntries: selected.length, output, assets: [...assets, "SHA256SUMS"] }, null, 2));
