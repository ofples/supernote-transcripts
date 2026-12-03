import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const root=fileURLToPath(new URL("../",import.meta.url));
await mkdir(`${root}test-artifacts`,{recursive:true});
await build({stdin:{contents:"export * from './src/digest-inputs'; export * from './src/digest-state'; export * from './src/digest-source-refresh'; export {sharedHash} from './src/shared'; export {remapSupportReferences} from './src/support-storage';",resolveDir:root},
  outfile:`${root}test-artifacts/digest-adapters-test.mjs`,bundle:true,format:"esm",platform:"browser"});
const {DigestInputJournal,DigestStateFile,sharedHash,refreshDigestSources,digestRefreshOptions,remapSupportReferences}=await import("../test-artifacts/digest-adapters-test.mjs");
function fixture(){
  const files=new Map(),folders=new Set();
  const io={exists:async p=>files.has(p)||folders.has(p),read:async p=>{if(!files.has(p))throw Error("missing");return files.get(p);},
    write:async(p,t)=>files.set(p,t),create:async(p,t)=>{if(files.has(p))throw Error("exists");files.set(p,t);},mkdir:async p=>folders.add(p),
    list:async p=>{const prefix=p+"/",direct=v=>v.startsWith(prefix)&&!v.slice(prefix.length).includes("/");return {files:[...files.keys()].filter(direct),folders:[...folders].filter(direct)};}};
  return {io,files,folders};
}
test("digest state survives checked saves and refuses damaged or deleted dispatch evidence",async()=>{
  const f=fixture(),state=new DigestStateFile(f.io,"config");assert.equal(await state.load(),undefined);
  await state.save({version:1,runs:[{stage:"ready"}]});await state.save({version:1,runs:[{stage:"requesting"}]});
  assert.equal((await new DigestStateFile(f.io,"config").load()).runs[0].stage,"requesting");
  const saved=f.files.get("config/digests-b.json");f.files.set("config/digests-b.json","corrupt");
  await assert.rejects(new DigestStateFile(f.io,"config").load(),/incomplete or damaged/);
  f.files.set("config/digests-b.json",saved);f.files.delete("config/digests-a.json");
  await assert.rejects(new DigestStateFile(f.io,"config").load(),/incomplete or damaged/);
});
test("digest state write verification does not report a damaged save as complete",async()=>{
  const f=fixture(),state=new DigestStateFile(f.io,"config");await state.save({version:1,runs:[]});
  f.io.write=async(p)=>f.files.set(p,"short write");
  await assert.rejects(state.save({version:1,runs:[{stage:"requesting"}]}),/could not be verified/);
  assert.equal(JSON.parse(f.files.get("config/digests-a.json")).generation,1);
});
test("digest source journal freezes full text, selects latest in window and validates identity",async()=>{
  const f=fixture(),journal=new DigestInputJournal(f.io,"Support/Digest Inputs"),id=await sharedHash("source");
  const base={notebookId:id,path:"Transcripts/Reflection.md",day:"2026-12-01",changedAt:"2026-12-01T10:00:00Z",text:"Original complete transcript"};
  await journal.save(base);await journal.save({...base,changedAt:"2026-12-01T11:00:00Z",text:"Later transcript",incomplete:true});
  assert.equal((await journal.list(base.day,base.day,new Set([id])))[0].text,"Later transcript");
  assert.equal((await journal.list(base.day,base.day,new Set([id]),{through:"2026-12-01T10:30:00Z"}))[0].text,base.text);
  assert.deepEqual(await journal.list(base.day,base.day,new Set([await sharedHash("other")])),[]);
  const path=[...f.files.keys()][0];f.files.set(path,f.files.get(path).replace("Original complete transcript","edited snapshot"));
  await assert.rejects(journal.list(base.day,base.day,new Set([id])),/invalid/);
});
test("digest snapshot contains only vault-relative source paths and safe whitelisted fields",async()=>{
  const f=fixture(),journal=new DigestInputJournal(f.io,"Support/Digest Inputs"),id=await sharedHash("source");
  await assert.rejects(journal.save({notebookId:id,path:"C:/private.note",day:"2026-12-01",changedAt:"2026-12-01T10:00:00Z",text:"note"}),/invalid/);
  await journal.save({notebookId:id,path:"Notes/a.md",day:"2026-12-01",changedAt:"2026-12-01T10:00:00Z",text:"note",token:"must not serialize"});
  assert.ok(![...f.files.values()][0].includes("must not serialize"));
});
test("Cloud refresh is awaited and incomplete outcomes are disclosed",async()=>{
  let finished=false;const bridge={refreshForTranscripts:async()=>{await Promise.resolve();finished=true;return {complete:true};}};
  assert.deepEqual(await refreshDigestSources("cloud",bridge),[]);assert.equal(finished,true);
  bridge.refreshForTranscripts=async()=>({complete:true,warnings:["One source needs attention"]});
  assert.match((await refreshDigestSources("cloud",bridge))[0],/needs attention/);
  bridge.refreshForTranscripts=async()=>({complete:false});await assert.rejects(refreshDigestSources("cloud",bridge),/did not complete/);
  bridge.refreshForTranscripts=async()=>({complete:false,warnings:["Journal changed remotely; sync it before retrying."]});
  await assert.rejects(refreshDigestSources("cloud",bridge),/Journal changed remotely/);
  await assert.rejects(refreshDigestSources("cloud",{...bridge,isSyncRunning:true}),/already running/);
  let fullSync=false;await assert.rejects(refreshDigestSources("cloud",{syncMirroredNotebooks:async()=>{fullSync=true;return true;}}),/no download-only/);
  assert.equal(fullSync,false,"digest source refresh must never upload or delete paired files via full sync");
});
test("interactive-only Wi-Fi is unavailable and a future awaited hook fails closed",async()=>{
  const option=digestRefreshOptions({}).find(option=>option.value==="wifi");assert.equal(option.available,false);
  await assert.rejects(refreshDigestSources("wifi",{}),/Unattended Wi-Fi/);
  await assert.rejects(refreshDigestSources("wifi",{refreshForTranscripts:async()=>({complete:false})}),/did not complete/);
  assert.deepEqual(await refreshDigestSources("wifi",{refreshForTranscripts:async()=>({complete:true,warnings:["One source is excluded"]})}),["One source is excluded"]);
});

test("digest source snapshots accept valid escaped text without contradicting the write limit",async()=>{
  const f=fixture(),journal=new DigestInputJournal(f.io,"Support/Digest Inputs"),id=await sharedHash("escaped");
  const text='\\\n\t'.repeat(60000);
  await journal.save({notebookId:id,path:"Notes/Escaped.md",day:"2026-12-01",changedAt:"2026-12-01T10:00:00Z",text});
  assert.equal((await journal.list("2026-12-01","2026-12-01",new Set([id])))[0].text,text);
});

test("moving support data remaps only the mutable digest prompt reference",()=>{
  const ref={path:"_supernote/Prompts/Evening.md",id:"evening"};
  const config={profiles:[],rules:[{id:"source",extensions:{processor:{promptFile:{path:"_supernote/Prompts/Source.md",id:"source"}}}}],
    extensions:{processor:{promptFile:{...ref},settings:{mode:"local"}}},digestWorkflow:{promptFile:{...ref}},sharedPreferencesBaseline:{promptFiles:{digest:{...ref}}}};
  const job={path:"_supernote/Prompts/Job snapshot.md",text:"frozen"};
  const store={history:[],notebooks:{},diagramJobs:{one:{prompt:job}}};
  remapSupportReferences(config,store,"_supernote","Custom Support");
  assert.equal(config.digestWorkflow.promptFile.path,"Custom Support/Prompts/Evening.md");
  assert.equal(config.digestWorkflow.promptFile.id,"evening");
  assert.equal(config.extensions.processor.promptFile.path,"Custom Support/Prompts/Evening.md");
  assert.equal(config.rules[0].extensions.processor.promptFile.path,"Custom Support/Prompts/Source.md");
  assert.deepEqual(config.extensions.processor.settings,{mode:"local"});
  assert.deepEqual(store.diagramJobs.one.prompt,job,"frozen job prompt provenance stays unchanged");
  assert.deepEqual(config.sharedPreferencesBaseline.promptFiles.digest,ref);
});
