import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root=fileURLToPath(new URL("../",import.meta.url));
await mkdir(`${root}test-artifacts`,{recursive:true});
await build({stdin:{contents:"export * from './src/extensions';",resolveDir:root},outfile:`${root}test-artifacts/extensions-test.mjs`,bundle:true,format:"esm",platform:"browser"});
const {ExtensionRegistry,extensionSettings,checkedProcessorText,checkedProcessorImage}=await import("../test-artifacts/extensions-test.mjs");

const page=(id,extra={})=>({id,version:"1.0.0",name:id,kind:"page",prepare:()=>({}),...extra});
const source=(id,extra={})=>({id,version:"1.0.0",name:id,kind:"source",output:"copy",prepare:()=>"prompt",...extra});
const input=(id,extensions,platforms,extra={})=>({id,version:"1.0.0",name:id,kind:"input",extensions,platforms,preview:"none",createReader:()=>({}),...extra});

test("registration rejects duplicate ids and only conflicts suffix ownership on overlapping platforms",()=>{
  const r=new ExtensionRegistry();r.register(input("one",[".foo"],["desktop"]));
  assert.throws(()=>r.register(input("one",[".bar"],["nomad"])),/already owns id/);
  r.register(input("nomad-owner",[".foo"],["nomad"]));
  assert.throws(()=>r.register(input("both",[".foo"],["desktop","nomad"])),/already owns this suffix/);
  assert.throws(()=>r.register(input("bad-suffix",["FOO"],["desktop"])),/Invalid file input/);
});

test("manifest metadata and processor shape are validated before registration",()=>{
  const r=new ExtensionRegistry();
  for(const d of [page("Upper"),page("bad id"),page("version",{version:""}),page("name",{name:" "}),page("description",{description:"x".repeat(2001)}),page("order",{order:1.5}),page("hook",{prepare:3}),source("output",{output:"replace"}),{...source("kind"),kind:"other"}])
    assert.throws(()=>r.register(d));
  assert.deepEqual(r.list(),[]);
});

test("registration disposer removes only its own registration after replacement",()=>{
  const r=new ExtensionRegistry(),old=page("worker",{version:"1"}),disposeOld=r.register(old);
  disposeOld();disposeOld();
  const newer=page("worker",{version:"2"}),disposeNew=r.register(newer);
  disposeOld();assert.equal(r.definition("worker").version,"2");
  disposeNew();assert.throws(()=>r.definition("worker"),/unavailable/);
});

test("configuration merges defaults and source overrides into frozen canonical snapshots",async()=>{
  const r=new ExtensionRegistry(),defaults={base:1,arr:[1]},global={global:2},local={local:3},override={run:4};
  r.register(source("writer",{defaults}));
  const resolved=await r.source("writer",{writer:{settings:global}},{writer:{settings:local}},{settings:override},async()=>"");
  assert.deepEqual(resolved.settings,{arr:[1],base:1,global:2,local:3,run:4});
  assert.deepEqual(Object.keys(resolved.settings),["arr","base","global","local","run"]);
  assert.ok(Object.isFrozen(resolved.settings)&&Object.isFrozen(resolved.settings.arr));
  assert.throws(()=>{resolved.settings.run=99;},TypeError);
  global.global=88;assert.equal(resolved.settings.global,2);
  assert.deepEqual(resolved.identity,{id:"writer",version:"1.0.0",settings:resolved.settings});
});

test("page processors use deterministic order then id and resolve per-source prompt identity",async()=>{
  const r=new ExtensionRegistry();
  r.register(page("zeta",{order:5,enabledByDefault:true,defaults:{x:0}}));
  r.register(page("alpha",{order:5,enabledByDefault:true}));
  r.register(page("first",{order:-1,enabledByDefault:true}));
  r.register(source("writer"));
  const got=await r.pages({alpha:{settings:{g:1}}},{alpha:{settings:{l:2}}},async ref=>`prompt:${ref.id}`);
  assert.deepEqual(got.map(x=>x.definition.id),["first","alpha","zeta"]);
  assert.deepEqual(got[1].settings,{g:1,l:2});
  assert.deepEqual(got[1].identity,{id:"alpha",version:"1.0.0",settings:got[1].settings});
  const ref={id:"special",path:"Prompts/special.md"};
  const resolved=await r.source("writer",{writer:{settings:{tone:"global"}}},{writer:{settings:{tone:"local"}}},{settings:{tone:"run"},promptFile:ref},async value=>`${value.id}:${value.path}`);
  assert.equal(resolved.prompt,"special:Prompts/special.md");
  assert.equal(resolved.settings.tone,"run");assert.equal(resolved.identity.prompt,resolved.prompt);
});

test("removal or host disposal invalidates a resolved in-flight snapshot",async()=>{
  const r=new ExtensionRegistry(),dispose=r.register(source("worker"));
  const snapshot=await r.source("worker",{},{},{},async()=>"");dispose();
  assert.throws(()=>snapshot.assertCurrent(),/removed or replaced/);
  r.register(source("worker"));const second=await r.source("worker",{},{},{},async()=>"");r.dispose();
  assert.throws(()=>second.assertCurrent(),/host has closed/);
  assert.throws(()=>r.register(source("other")),/host has closed/);
});

test("unknown ids fail closed with an actionable unavailable message",async()=>{
  const r=new ExtensionRegistry();
  assert.throws(()=>r.definition("provider-extension"),/unavailable.*Enable its provider and retry/);
  await assert.rejects(r.source("provider-extension",{},{},{},async()=>""),/unavailable/);
});

test("settings accept finite JSON only and reject unsafe keys, nesting, and size",()=>{
  assert.throws(()=>extensionSettings({nested:{value:NaN}}),/finite JSON/);
  assert.throws(()=>extensionSettings({nested:{value:Infinity}}),/finite JSON/);
  assert.throws(()=>extensionSettings(JSON.parse('{"__proto__":{"polluted":true}}')),/Invalid extension option key/);
  assert.throws(()=>extensionSettings({constructor:1}),/Invalid extension option key/);
  let nested=1;for(let i=0;i<13;i++)nested={child:nested};
  assert.throws(()=>extensionSettings({deep:nested}),/deeply nested/);
  assert.throws(()=>extensionSettings({many:Array.from({length:2001},()=>0)}),/deeply nested or too large/);
  assert.throws(()=>extensionSettings({text:"x".repeat(20001)}),/finite JSON/);
  assert.throws(()=>extensionSettings({a:"x".repeat(15000),b:"y".repeat(15000),c:"z".repeat(15000)}),/within 40,000/);
});

test("processor output cannot inject transcript markers or oversized Markdown",()=>{
  assert.equal(checkedProcessorText("A safe note"),"A safe note");
  for(const marker of ["<!-- supernote:managed -->","<!--NOMAD managed-->" ])assert.throws(()=>checkedProcessorText(marker),/reserved transcript markers/);
  assert.throws(()=>checkedProcessorText("x".repeat(10),5),/invalid or oversized Markdown/);
  assert.throws(()=>checkedProcessorText("bad\u0000text"),/invalid or oversized Markdown/);
});

test("processor images require bounded supported base64 data URLs",()=>{
  assert.equal(checkedProcessorImage("data:image/png;base64,YQ=="),"data:image/png;base64,YQ==");
  for(const value of ["https://example.test/a.png","data:image/svg+xml;base64,PHN2Zz4=","data:image/gif;base64,YQ==","data:image/png;base64,not!base64",null])
    assert.throws(()=>checkedProcessorImage(value),/invalid page image/);
  assert.throws(()=>checkedProcessorImage(`data:image/png;base64,${"A".repeat(24*1024*1024)}`),/invalid page image/);
});
