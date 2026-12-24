import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const directory = fileURLToPath(new URL("../", import.meta.url));
await mkdir(`${directory}test-artifacts`, { recursive: true });
await build({ entryPoints: [`${directory}src/digest-workflow.ts`], outfile: `${directory}test-artifacts/digest-workflow-test.mjs`,
  bundle: true, format: "esm", platform: "browser" });
const { DigestWorkflowEngine, defaultDigestWorkflowSettings, digestWorkflowDue, digestWorkflowRange, normalizeDigestWorkflowSettings } =
  await import("../test-artifacts/digest-workflow-test.mjs");

const day = "2026-11-30"; // Monday in the device's local calendar.
const date = (hour, minute = 0, offset = 0) => new Date(2026, 10, 30 + offset, hour, minute);
const settings = (patch = {}) => ({ ...defaultDigestWorkflowSettings(), ruleIds: ["journal"], ...patch });
const source = (path, text, patch = {}) => ({ path, ruleId: "journal", day, text, changedAt: date(17).toISOString(), ...patch });
function fixture() {
  let state, now = date(18), calls = 0, saves = [];
  const notes = new Map();
  const ports = {
    now: () => now,
    load: async () => state,
    save: async (next) => { state = structuredClone(next); saves.push(state.runs.map(run => run.stage)); },
    read: async (path) => notes.get(path) ?? null,
    create: async (path, text) => {
      if (notes.has(path)) throw Error("Note already exists");
      assert(state.runs.some(run => run.path === path && run.stage === "publish" && run.generated));
      notes.set(path, text);
    },
    collect: async () => ({ sources: [source("Journal/A (notes).md", "Entire private transcript.")] }),
    prepare: async () => ({ prompt: "Summarize these transcripts.", recipe: "profile-v1", options: { temperature: 0 } }),
    generate: async (input, markDispatched) => {
      await markDispatched();
      assert(state.runs.some(run => run.stage === "requesting"));
      calls++;
      return `Summary of ${input.sources.length} transcript(s).`;
    },
  };
  return { ports, notes, saves, calls: () => calls, state: () => state, now: next => { now = next; },
    engine: () => new DigestWorkflowEngine(ports) };
}

test("digest settings validate days, vault folders and local schedule bounds", () => {
  assert.equal(defaultDigestWorkflowSettings().schedule.enabled, false);
  assert.deepEqual(normalizeDigestWorkflowSettings(settings({ ruleIds: ["other", "journal"] })).ruleIds, ["journal", "other"]);
  assert.deepEqual(digestWorkflowRange(settings({ period: "yesterday" }), "2026-03-01"), { from: "2026-02-28", to: "2026-02-28" });
  assert.deepEqual(digestWorkflowRange(settings({ period: "since-last" }), day, "2026-11-25"), { from: "2026-11-25", to: day });
  for (const patch of [{ folder: "../escape" }, { ruleIds: ["duplicate", "duplicate"] },
    { period: "custom", from: "2026-02-29", to: "2026-03-02" }, { period: "custom", from: day, to: "2026-11-01" }])
    assert.throws(() => normalizeDigestWorkflowSettings(settings(patch)));
  assert.throws(() => normalizeDigestWorkflowSettings(settings({ schedule: { ...settings().schedule, minute: 60 } })));
});

test("manual AI digests freeze full text and recipe before dispatch and reuse verified unchanged output", async () => {
  const f = fixture(), engine = f.engine();
  const run = await engine.run(settings());
  assert.equal(run.stage, "complete");
  assert.equal(run.input.sources[0].text, "Entire private transcript.");
  assert.equal(run.input.sources[0].hash.length, 64);
  assert.equal(run.input.prompt, "Summarize these transcripts.");
  assert.equal(run.input.recipe, "profile-v1");
  assert.deepEqual(run.input.options, { temperature: 0 });
  assert.match(f.notes.get(run.path), /\.\.\/Journal\/A%20%28notes%29\.md/);
  assert.match(f.notes.get(run.path), /Transcript Digest — 2026-11-30/);
  assert(f.saves.some(entries => entries.includes("generated")));
  f.now(date(18, 15));
  const again = await engine.run(settings());
  assert.equal(again.path, run.path);
  assert.equal(again.stage, "complete");
  assert.equal(f.calls(), 1);
  assert.equal(f.notes.size, 1);
});

test("identical input republishes a deleted digest from the saved response", async () => {
  const f = fixture(), engine = f.engine();
  const first = await engine.run(settings()), text = f.notes.get(first.path);
  f.notes.delete(first.path);
  const repaired = await f.engine().run(settings());
  assert.equal(repaired.stage, "complete");
  assert.equal(repaired.path, first.path);
  assert.equal(f.notes.get(first.path), text);
  assert.equal(f.calls(), 1);
});

test("identical input publishes a copy of an edited digest from the saved response", async () => {
  const f = fixture(), engine = f.engine();
  const first = await engine.run(settings()), text = f.notes.get(first.path);
  const edited = text + "\nHandwritten follow-up\n";
  f.notes.set(first.path, edited);
  const repaired = await f.engine().run(settings());
  assert.equal(repaired.stage, "complete");
  assert.notEqual(repaired.path, first.path);
  assert.equal(f.notes.get(first.path), edited);
  assert.equal(f.notes.get(repaired.path), text);
  assert.equal((await engine.run(settings())).path, repaired.path);
  assert.equal(f.calls(), 1);
});

test("without AI, await refresh and include same-day sources changed since the last successful window", async () => {
  const f = fixture(), engine = f.engine(), observed = [];
  let later = false;
  f.ports.refresh = async () => {
    if (later) f.now(date(18, 30));
    return ["A selected source could not be reached."];
  };
  f.ports.collect = async ({ range }) => {
    observed.push(range);
    return { sources: [
      source("Journal/Unchanged.md", "Taken into the earlier digest."),
      source("Journal/New.md", "Published during refresh.", { changedAt: date(18, 20).toISOString() }),
      source("Other/Excluded.md", "Private unrelated source.", { ruleId: "other" }),
    ] };
  };
  const config = settings({ mode: "excerpts", period: "since-last", refresh: "local" });
  const first = await engine.run(config);
  assert.deepEqual(first.input.sources.map(item => item.path), ["Journal/Unchanged.md"]);
  later = true;
  f.now(date(18, 15));
  const second = await engine.run(config);
  assert.equal(observed[1].after, date(18).toISOString());
  assert.equal(observed[1].through, date(18, 30).toISOString());
  assert.deepEqual(second.input.sources.map(item => item.path), ["Journal/New.md"]);
  assert.match(f.notes.get(second.path), /could not be reached/);
  assert.equal(f.calls(), 0);
});

test("coverage caps preserve entire included snapshots and warn without requesting empty input", async () => {
  const f = fixture(), engine = f.engine();
  f.ports.collect = async () => ({ sources: [
    source("Journal/A.md", "A".repeat(400_001)),
    source("Journal/B.md", "B"),
    source("Journal/C.md", ""),
  ] });
  const partial = await engine.run(settings({ mode: "excerpts" }));
  assert.deepEqual(partial.input.sources.map(item => item.text), ["B"]);
  assert.match(f.notes.get(partial.path), /2 source.* were omitted/);
  f.ports.collect = async () => ({ sources: [source("Journal/A.md", "")] });
  f.ports.prepare = async () => { throw Error("Empty input must not prepare a provider"); };
  const empty = await engine.run(settings());
  assert.equal(empty.stage, "empty");
  assert.equal(f.calls(), 0);
});

test("provider preflight failure can retry, with frozen input and no second refresh", async () => {
  const f = fixture(), engine = f.engine(), generate = f.ports.generate;
  f.ports.generate = async () => { throw Error("Sign-in required"); };
  const run = await engine.run(settings());
  assert.equal(run.stage, "failed");
  assert.equal(run.issues[0].stage, "ready");
  f.ports.collect = async () => { throw Error("Retry must use frozen snapshots"); };
  f.ports.generate = generate;
  const retried = await engine.retry(run.id);
  assert.equal(retried.stage, "complete");
  assert.equal(retried.input.hash, run.input.hash);
  assert.equal(retried.issues[0].message, "Sign-in required");
  assert.equal(f.calls(), 1);
});

test("post-dispatch crash restores as uncertain and blocks silent repeat", async () => {
  const f = fixture(), save = f.ports.save;
  let failSave = true;
  f.ports.save = async (state) => {
    if (failSave && state.runs.at(-1).stage === "generated") throw Error("Power lost before response save");
    await save(state);
  };
  await assert.rejects(f.engine().run(settings()), /Power lost/);
  assert.equal(f.state().runs[0].stage, "requesting");
  assert.equal(f.notes.size, 0);
  const restarted = f.engine();
  const [unknown] = await restarted.history();
  assert.equal(unknown.stage, "uncertain");
  await assert.rejects(restarted.retry(unknown.id), /Explicit authorization/);
  const duplicate = await restarted.run(settings());
  assert.equal(duplicate.stage, "failed");
  assert.match(duplicate.issues[0].message, /unknown provider outcome/);
  assert.equal(f.calls(), 1);
  failSave = false;
  const authorized = await restarted.retry(unknown.id, { allowRequest: true });
  assert.equal(authorized.stage, "complete");
  assert.equal(f.calls(), 2);
});

test("an active engine keeps a paid response through state write failures and retries without dispatch", async () => {
  const f = fixture(), engine = f.engine(), save = f.ports.save;
  let fail = true;
  f.ports.save = async (state) => {
    if (fail && state.runs.some(run => run.stage === "generated")) throw Error("Storage unavailable");
    await save(state);
  };
  await assert.rejects(engine.run(settings()), /Storage unavailable/);
  assert.equal(f.state().runs[0].stage, "requesting");
  const { id } = f.state().runs[0];
  await assert.rejects(engine.retry(id), /Storage unavailable/);
  assert.equal((await f.engine().history())[0].stage, "uncertain", "another window can observe the interrupted dispatch");
  assert.equal(f.notes.size, 0);
  assert.equal(f.calls(), 1);

  fail = false;
  const retry = await engine.retry(id);
  assert.equal(retry.stage, "complete");
  assert.match(retry.issues.at(-1).message, /Recovered the digest response/);
  assert.match(f.notes.get(retry.path), /Summary of 1 transcript/);
  assert.equal(f.calls(), 1);
});

test("an in-memory response only merges into its exact saved job", async () => {
  const f = fixture(), engine = f.engine(), save = f.ports.save;
  f.ports.save = async (state) => {
    if (state.runs.some(run => run.stage === "generated")) throw Error("Storage unavailable");
    await save(state);
  };
  await assert.rejects(engine.run(settings()), /Storage unavailable/);
  const original = structuredClone(f.state()), modified = structuredClone(original), { id } = original.runs[0];
  modified.runs[0].path = "Daily Digests/Different digest.md";
  f.ports.save = save;
  await save(modified);
  await assert.rejects(engine.retry(id), /no longer matches/);
  assert.equal(f.notes.size, 0);
  await save(original);
  assert.equal((await engine.retry(id)).stage, "complete");
  assert.equal(f.calls(), 1);
});

test("publication verifies ambiguous create acknowledgment without another provider call", async () => {
  const f = fixture(), create = f.ports.create;
  f.ports.create = async (...args) => { await create(...args); throw Error("Create acknowledgment lost"); };
  const run = await f.engine().run(settings());
  assert.equal(run.stage, "complete");
  assert.equal(f.calls(), 1);
});

test("publication conflict keeps the occupied note and a recovery copy reuses the saved response", async () => {
  const f = fixture(), path = `Daily Digests/${day} Digest.md`;
  f.notes.set(path, "User's note");
  const run = await f.engine().run(settings());
  assert.equal(run.stage, "failed");
  assert.equal(run.issues[0].stage, "publish");
  assert(run.generated);
  const retry = await f.engine().retry(run.id, { copy: true });
  assert.equal(retry.stage, "complete");
  assert.notEqual(retry.path, path);
  assert.equal(f.notes.get(path), "User's note");
  assert.match(f.notes.get(retry.path), /Summary of 1 transcript/);
  assert.equal(f.calls(), 1);
});

test("a failed completion save reconciles exact bytes after restart without rewriting", async () => {
  const f = fixture(), save = f.ports.save;
  let fail = true, creates = 0;
  const create = f.ports.create;
  f.ports.create = async (...args) => { creates++; await create(...args); };
  f.ports.save = async (state) => {
    if (fail && state.runs.at(-1).stage === "complete") throw Error("Lost final state save");
    await save(state);
  };
  await assert.rejects(f.engine().run(settings()), /Lost final state/);
  assert.equal(f.state().runs[0].stage, "publish");
  fail = false;
  const retry = await f.engine().retry(f.state().runs[0].id);
  assert.equal(retry.stage, "complete");
  assert.equal(f.calls(), 1);
  assert.equal(creates, 1);
});

test("a damaged cached response is rejected before publishing or paying again", async () => {
  const f = fixture(), create = f.ports.create;
  f.ports.create = async () => { throw Error("Storage unavailable"); };
  const run = await f.engine().run(settings());
  assert.equal(run.stage, "failed");
  const damaged = structuredClone(f.state());
  damaged.runs[0].generated = "Corrupted saved response";
  await f.ports.save(damaged);
  f.ports.create = create;
  const retried = await f.engine().retry(run.id);
  assert.equal(retried.stage, "failed");
  assert.match(retried.issues.at(-1).message, /fingerprint changed/);
  assert.equal(f.notes.size, 0);
  assert.equal(f.calls(), 1);
});

test("scheduler uses local weekdays, missed policy, opt-in cutoff and one key per local day", async () => {
  const schedule = { enabled: true, hour: 19, minute: 15, weekdays: [1, 2], missed: "run" };
  const cutoff = date(18).toISOString();
  assert.equal(digestWorkflowDue(schedule, cutoff, date(19, 14), []), undefined);
  assert.equal(digestWorkflowDue(schedule, cutoff, date(21), []), day);
  assert.equal(digestWorkflowDue({ ...schedule, missed: "skip" }, cutoff, date(21), []), undefined);
  assert.equal(digestWorkflowDue({ ...schedule, missed: "skip" }, cutoff, date(19, 15), []), day);
  assert.equal(digestWorkflowDue(schedule, date(20).toISOString(), date(21), []), undefined);
  assert.equal(digestWorkflowDue(schedule, cutoff, date(10, 0, 1), [day]), undefined);
  const f = fixture(), engine = f.engine(), config = settings({ schedule });
  assert.equal(await engine.tick(config), undefined);
  f.now(date(21));
  const runs = await Promise.all([engine.tick(config), engine.tick(config)]);
  assert.deepEqual(runs.map(run => run?.scheduleDay), [day, undefined]);
  assert.equal(f.calls(), 1);
  await engine.tick({ ...config, schedule: { ...schedule, enabled: false } });
  f.now(date(21, 0, 1));
  assert.equal(await f.engine().tick(config), undefined);
  assert.equal(f.calls(), 1);
});

test("configuring a schedule records timing changes without running a due job", async () => {
  const f = fixture(), engine = f.engine();
  const schedule = { enabled: true, hour: 19, minute: 0, weekdays: [1, 2], missed: "run" };
  await engine.configure(settings({ schedule }));
  const initialCutoff = f.state().scheduleEnabledAt;
  assert.equal(initialCutoff, date(18).toISOString());
  f.now(date(20));
  await engine.configure(settings({ schedule: { ...schedule, weekdays: [2, 1] } }));
  assert.equal(f.state().scheduleEnabledAt, initialCutoff, "saving the same timing keeps prior opt-in");
  assert.equal(f.calls(), 0, "saving after the due slot cannot generate a digest");
  const rescheduled = settings({ schedule: { ...schedule, hour: 18, minute: 30 } });
  await engine.configure(rescheduled);
  assert.equal(f.state().scheduleEnabledAt, date(20).toISOString());
  assert.equal(await f.engine().tick(rescheduled), undefined, "the newly configured past slot is before opt-in");

  await engine.configure(settings());
  assert.equal(f.state().scheduleEnabledAt, undefined);
  assert.equal(f.state().scheduleSignature, undefined);
});

test("an enabled schedule without a signature keeps its previous opt-in when restored", async () => {
  const f = fixture(), schedule = { enabled: true, hour: 19, minute: 0, weekdays: [1, 2], missed: "run" };
  await f.ports.save({ version: 1, scheduleEnabledAt: date(18).toISOString(), runs: [] });
  f.now(date(20));
  await f.engine().configure(settings({ schedule }));
  assert.equal(f.state().scheduleEnabledAt, date(18).toISOString());
  assert.match(f.state().scheduleSignature, /^[0-9a-f]{64}$/);
  assert.equal(f.calls(), 0);
  assert.equal((await f.engine().tick(settings({ schedule }))).scheduleDay, day);
  assert.equal(f.calls(), 1);
});

test("digest excerpts omit the managed header but retain source text and exact evidence",async()=>{
  const f=fixture(),text="---\nnomad_transcripts: true\nsupernote_transcripts_version: 1\n---\n\n# Energy balance.pdf\n\n<!-- page:1 -->\nActual work";
  f.ports.collect=async()=>({sources:[source("Journal/Energy.md",text)]});
  const result=await f.engine().run(settings({mode:"excerpts",refresh:"none"}));
  assert.match(result.generated,/Actual work/);
  assert.doesNotMatch(result.generated,/nomad_transcripts|Energy balance.pdf/);
  assert.equal(result.input.sources[0].text,text);
});
