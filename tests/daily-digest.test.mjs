import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

await build({ entryPoints: ["src/daily-digest.ts"], outfile: "test-artifacts/daily-digest-test.mjs", bundle: true, format: "esm", platform: "browser" });
const { enableDailyDigest, runDailyDigest, retryDailyDigest } = await import("../test-artifacts/daily-digest-test.mjs");

const calendar = {
  localDay: iso => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(iso)).map(x => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}`;
  },
  localHour: iso => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23" }).format(new Date(iso))),
};
function fixture(now = "2026-11-17T01:30:00.000Z") {
  let state;
  let writes = 0;
  const files = new Map();
  const store = { async load() { return structuredClone(state); }, async save(next) { state = structuredClone(next); } };
  const notes = {
    async read(path) { return files.has(path) ? files.get(path) : null; },
    async create(path, content) { if (files.has(path)) throw Error("already exists"); writes++; files.set(path, content); },
  };
  const snapshots = {};
  const listSnapshots = async day => snapshots[day] ?? [];
  const args = (iso = now, enabled = true, hour = 7) => ({ settings: { enabled, folder: "Transcripts/Daily Digest", hour }, now: iso, calendar, stateStore: store, listSnapshots, notes });
  return { args, files, snapshots, get state() { return state; }, get writes() { return writes; }, store, notes, listSnapshots };
}
const snap = (path, changedAt, excerpt = "A changed transcript excerpt.", hash = "a".repeat(64)) => ({ outputPath: path, changedAt, contentHash: hash, excerpt });

test("opt-in watermark excludes earlier days and same-day earlier changes; closes only completed local days", async () => {
  const f = fixture();
  await enableDailyDigest({ now: "2026-11-17T01:30:00.000Z", calendar, stateStore: f.store }); // 07:00 local
  assert.equal(f.state.processedThrough, "2026-11-16");
  f.snapshots["2026-11-17"] = [
    snap("Transcripts/Before.md", "2026-11-17T01:00:00.000Z"),
    snap("Transcripts/After.md", "2026-11-17T02:00:00.000Z", "# A useful <script>excerpt</script>"),
  ];
  const early = await runDailyDigest(f.args("2026-11-17T01:45:00.000Z")); // 07:15 local, previous day is already watermarked
  assert.deepEqual(early.outcomes, []);
  const next = await runDailyDigest(f.args("2026-11-18T01:30:00.000Z")); // 07:00 local, closes Nov 17
  assert.equal(next.outcomes[0].status, "created");
  assert.equal(next.outcomes[0].date, "2026-11-17");
  const text = f.files.get("Transcripts/Daily Digest/2026-11-17.md");
  assert.match(text, /\[After\]\(\.\.\/After\.md\)/);
  assert.doesNotMatch(text, /Before|<script>/);
  assert.equal(f.writes, 1);
});

test("restart after note creation but before state acknowledgment reconciles exact content without a duplicate", async () => {
  const f = fixture();
  await enableDailyDigest({ now: "2026-11-16T01:30:00.000Z", calendar, stateStore: f.store });
  f.snapshots["2026-11-16"] = [snap("Transcripts/One.md", "2026-11-16T04:00:00.000Z")];
  // Simulate a process crash after create, before the scheduler can save completion.
  const originalSave = f.store.save.bind(f.store);
  let failAck = true;
  f.store.save = async next => {
    if (failAck && !next.pending && next.processedThrough === "2026-11-16") { failAck = false; throw Error("simulated crash before acknowledgment"); }
    await originalSave(next);
  };
  const first = await runDailyDigest(f.args("2026-11-17T01:30:00.000Z"));
  assert.ok(first.state.pending);
  assert.equal(f.writes, 1);
  f.store.save = originalSave;
  const restarted = await runDailyDigest(f.args("2026-11-17T01:31:00.000Z"));
  assert.equal(restarted.outcomes[0].status, "reconciled");
  assert.equal(f.writes, 1);
  assert.equal(restarted.state.processedThrough, "2026-11-16");
});

test("existing user note is never overwritten and conflict remains actionable", async () => {
  const f = fixture();
  await enableDailyDigest({ now: "2026-11-16T01:30:00.000Z", calendar, stateStore: f.store });
  f.snapshots["2026-11-16"] = [snap("Transcripts/One.md", "2026-11-16T04:00:00.000Z")];
  f.files.set("Transcripts/Daily Digest/2026-11-16.md", "User's note");
  const result = await runDailyDigest(f.args("2026-11-17T01:30:00.000Z"));
  assert.equal(result.outcomes[0].status, "conflict");
  assert.equal(f.files.get("Transcripts/Daily Digest/2026-11-16.md"), "User's note");
  assert.equal(f.writes, 0);
  assert.equal(result.state.issue.kind, "conflict");
  assert.match(result.nextAction, /Retry/);
});

test("write failure is persisted and retried only by explicit action", async () => {
  const f = fixture();
  await enableDailyDigest({ now: "2026-11-16T01:30:00.000Z", calendar, stateStore: f.store });
  f.snapshots["2026-11-16"] = [snap("Transcripts/One.md", "2026-11-16T04:00:00.000Z")];
  const create = f.notes.create.bind(f.notes);
  let fail = true;
  f.notes.create = async (...args) => { if (fail) { fail = false; throw Error("disk unavailable"); } return create(...args); };
  const failed = await runDailyDigest(f.args("2026-11-17T01:30:00.000Z"));
  assert.equal(failed.state.issue.kind, "write");
  assert.equal(failed.outcomes[0].status, "failed");
  const idle = await runDailyDigest(f.args("2026-11-17T02:00:00.000Z"));
  assert.equal(idle.outcomes[0].status, "pending");
  const retried = await retryDailyDigest(f.args("2026-11-17T02:00:00.000Z"));
  assert.equal(retried.outcomes[0].status, "created");
  assert.equal(retried.state.issue, undefined);
});

test("disabled scheduling skips elapsed days, preventing cumulative catch-up", async () => {
  const f = fixture();
  await enableDailyDigest({ now: "2026-11-16T01:00:00.000Z", calendar, stateStore: f.store });
  const paused = await runDailyDigest(f.args("2026-11-20T03:00:00.000Z", false));
  assert.equal(paused.state.processedThrough, "2026-11-19");
  const resumed = await runDailyDigest(f.args("2026-11-21T01:00:00.000Z", true));
  assert.equal(resumed.state.processedThrough, "2026-11-20");
  assert.deepEqual(resumed.outcomes, []);
});

test("re-enabling the digest uses the new opt-in watermark and preserves unresolved note intents", async () => {
  const f = fixture();
  await enableDailyDigest({ now: "2026-11-16T01:00:00.000Z", calendar, stateStore: f.store });
  f.snapshots["2026-11-16"] = [snap("Transcripts/Previous.md", "2026-11-16T02:00:00.000Z")];
  const path = "Transcripts/Daily Digest/2026-11-16.md";
  f.files.set(path, "User's note");
  await runDailyDigest(f.args("2026-11-17T01:30:00.000Z"));
  const pending = f.state.pending;

  await runDailyDigest(f.args("2026-11-17T02:00:00.000Z", false));
  f.snapshots["2026-11-17"] = [
    snap("Transcripts/While disabled.md", "2026-11-17T03:00:00.000Z"),
    snap("Transcripts/After opting in.md", "2026-11-17T05:00:00.000Z"),
  ];
  await runDailyDigest(f.args("2026-11-17T04:00:00.000Z"));
  assert.equal(f.state.enabledAt,"2026-11-17T04:00:00.000Z");
  assert.deepEqual(f.state.pending,pending);
  assert.equal(f.files.get(path),"User's note");
  f.files.delete(path);
  await retryDailyDigest(f.args("2026-11-18T01:30:00.000Z"));
  assert.equal(f.files.get(path),pending.content);
  const digest = f.files.get("Transcripts/Daily Digest/2026-11-17.md");
  assert.match(digest,/After opting in/);
  assert.doesNotMatch(digest,/While disabled/);
});

test("catch-up is bounded per run and does not include the incomplete current day", async () => {
  const f = fixture();
  await enableDailyDigest({ now: "2026-11-15T01:30:00.000Z", calendar, stateStore: f.store });
  const first = await runDailyDigest({ ...f.args("2026-11-20T01:30:00.000Z"), maxCatchUpDays: 2 });
  assert.deepEqual(first.outcomes.map(x => x.date), ["2026-11-15", "2026-11-16"]);
  assert.equal(first.state.processedThrough, "2026-11-16");
  assert.ok(first.state.processedThrough < "2026-11-19");
});

test("untrusted excerpts cannot create embeds or links, and unusual paths are URI-encoded", async () => {
  const f = fixture();
  await enableDailyDigest({ now: "2026-11-16T01:30:00.000Z", calendar, stateStore: f.store });
  f.snapshots["2026-11-16"] = [snap("Transcripts/A [B]#|.md", "2026-11-16T04:00:00.000Z", "![remote](https://example.com/pixel.png)")];
  await runDailyDigest(f.args("2026-11-17T01:30:00.000Z"));
  const content = f.files.get("Transcripts/Daily Digest/2026-11-16.md");
  assert.match(content, /A%20%5BB%5D%23%7C/);
  assert.doesNotMatch(content, /!\[remote\]\(https:/);
});

test("malformed persisted retry intents are rejected before touching notes", async () => {
  const f = fixture();
  await enableDailyDigest({ now: "2026-11-16T01:30:00.000Z", calendar, stateStore: f.store });
  f.store.save({ ...f.state, pending: { date: "2026-11-16", path: "../Daily/2026-11-16.md", marker: "mine", content: "unsafe", sourceCount: 1 } });
  await assert.rejects(() => runDailyDigest(f.args("2026-11-17T01:30:00.000Z")), /retry intent is invalid/);
  assert.equal(f.writes, 0);
});

test("migration retries only the legacy pending digest without starting a second catch-up schedule",async()=>{
  const f=fixture();await enableDailyDigest({now:"2026-11-16T01:30:00.000Z",calendar,stateStore:f.store});
  f.snapshots["2026-11-16"]=[snap("Transcripts/A.md","2026-11-16T04:00:00.000Z")];
  f.snapshots["2026-11-17"]=[snap("Transcripts/B.md","2026-11-17T04:00:00.000Z")];
  const create=f.notes.create;f.notes.create=async()=>{throw Error("disk unavailable");};
  await runDailyDigest(f.args("2026-11-17T01:30:00.000Z"));assert.equal(f.state.pending.date,"2026-11-16");
  f.notes.create=create;const result=await retryDailyDigest({...f.args("2026-11-19T01:30:00.000Z"),pendingOnly:true});
  assert.equal(result.outcomes.length,1);assert.equal(result.outcomes[0].date,"2026-11-16");
  assert.equal(f.files.size,1);assert.equal(f.state.processedThrough,"2026-11-16");
});
