import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root=fileURLToPath(new URL("../",import.meta.url));
await mkdir(`${root}test-artifacts`,{recursive:true});
await build({entryPoints:[`${root}src/extension-input.ts`,`${root}src/page-processing.ts`,`${root}src/extensions.ts`],outdir:`${root}test-artifacts/extension-pipelines`,bundle:true,format:"esm",platform:"node"});
const {guardedInput}=await import("../test-artifacts/extension-pipelines/extension-input.js");
const {preparePage,processPage}=await import("../test-artifacts/extension-pipelines/page-processing.js");
const {ExtensionRegistry}=await import("../test-artifacts/extension-pipelines/extensions.js");

const input=(id="reader",version="1.0.0",extra={})=>({id,version,name:id,kind:"input",extensions:[".foo"],platforms:["desktop"],preview:"none",createReader:()=>({}),...extra});
const fingerprint="a".repeat(64);
const notebook=(overrides={})=>({descriptor:{path:"Notes/book.foo",revision:"source-r1",pages:[{id:"p1",number:1,fingerprint}],width:100,height:200},render:async()=>"image",close(){},...overrides});
const reader=(opened=notebook(),extra={})=>({list:async()=>[{path:"Notes/book.foo"}],revision:async()=>"source-r1",open:async()=>opened,...extra});

test("guarded custom input validates inventory and namespaces revision and page identity by adapter version",async()=>{
  const registry=new ExtensionRegistry(),dispose=registry.register(input()),definition=registry.definition("reader");
  const guarded=guardedInput(registry,definition,reader());
  const adapterRevision="input-v1:reader:1.0.0:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a:source-r1";
  assert.equal(await guarded.revision("Notes/book.foo"),adapterRevision);
  const opened=await guarded.open("Notes/book.foo");
  assert.equal(opened.descriptor.revision,adapterRevision);
  assert.notEqual(opened.descriptor.pages[0].fingerprint,fingerprint);
  dispose();
  assert.throws(()=>guardedInput(registry,definition,reader()),/unavailable/);
  const newer=registry.register(input("reader","2.0.0"));
  const next=guardedInput(registry,registry.definition("reader"),reader());
  const upgraded=await next.open("Notes/book.foo");
  assert.notEqual(upgraded.descriptor.pages[0].fingerprint,opened.descriptor.pages[0].fingerprint,"provider upgrades force page re-inventory");
  dispose();newer();
});

test("guarded custom input rejects malformed descriptors and closes rejected opens",async()=>{
  const registry=new ExtensionRegistry();registry.register(input());const definition=registry.definition("reader");
  for(const descriptor of [
    {...notebook().descriptor,pages:[]},
    {...notebook().descriptor,pages:[{id:"",number:1,fingerprint}]},
    {...notebook().descriptor,pages:[{id:"p1",number:2,fingerprint}]},
    {...notebook().descriptor,pages:[{id:"p1",number:1,fingerprint:"bad"}]},
    {...notebook().descriptor,pages:[{id:"p1",number:1,fingerprint},{id:"p1",number:2,fingerprint}]},
    {...notebook().descriptor,width:0},
  ]){
    let closed=false;
    const opened=notebook({descriptor,close(){closed=true;}});
    await assert.rejects(guardedInput(registry,definition,reader(opened)).open("Notes/book.foo"),/invalid page inventory/);
    assert.equal(closed,true);
  }
});

test("a provider removed during asynchronous open has its late handle closed",async()=>{
  const registry=new ExtensionRegistry(),remove=registry.register(input()),definition=registry.definition("reader");
  let resolveOpen,closed=false;
  const pending=new Promise(resolve=>resolveOpen=resolve);
  const guarded=guardedInput(registry,definition,reader(undefined,{open:()=>pending}));
  const opening=guarded.open("Notes/book.foo");remove();resolveOpen(notebook({close(){closed=true;}}));
  await assert.rejects(opening,/unavailable/);assert.equal(closed,true);
});

test("builtin readers retain their native revisions and page fingerprints",async()=>{
  const registry=new ExtensionRegistry();registry.register(input("builtin"),true);const definition=registry.definition("builtin");
  const original=notebook(),guarded=guardedInput(registry,definition,reader(original));
  const result=await guarded.open("Notes/book.foo");
  assert.equal(await guarded.revision("Notes/book.foo"),"source-r1");
  assert.equal(result.descriptor.revision,"source-r1");assert.equal(result.descriptor.pages[0].fingerprint,fingerprint);
  assert.equal(result.descriptor,original.descriptor);
  assert.equal(guarded.preview,undefined,"preview none does not add an image preview capability");
});

test("detached input providers cannot finish reader operations",async()=>{
  const registry=new ExtensionRegistry(),remove=registry.register(input()),definition=registry.definition("reader");
  let finish;const wait=new Promise(resolve=>finish=resolve);
  const guarded=guardedInput(registry,definition,reader(undefined,{list:()=>wait,revision:()=>wait,preview:()=>wait}));
  const listing=guarded.list("Notes",false,[]);remove();finish([]);
  await assert.rejects(listing,/unavailable/);
});

function resolved(id,definition,extra={}){
  return {definition,settings:Object.freeze({safe:true}),assertCurrent(){if(extra.removed)throw Error("provider removed");},...extra};
}
function context(overrides={}){
  return {source:"Notes/a.note",format:"note",page:Object.freeze({id:"p1",number:1,fingerprint}),image:"data:image/png;base64,YQ==",signal:new AbortController().signal,...overrides};
}

test("page preparation is ordered, threads transformed images, and scopes prompt/instructions to the page",async()=>{
  const seen=[];
  const first=resolved("first",{id:"first",name:"First",prepare:async ctx=>{assert.ok(Object.isFrozen(ctx.page));assert.ok(Object.isFrozen(ctx.settings));
    assert.throws(()=>{ctx.page.number=99;},TypeError);assert.throws(()=>{ctx.settings.safe=false;},TypeError);
    seen.push(["first",ctx.image,ctx.settings.safe]);return {image:"data:image/png;base64,Yg==",instructions:"Use the chart.",};}},{prompt:"Prefer concise labels."});
  const second=resolved("second",{id:"second",name:"Second",prepare:ctx=>{seen.push(["second",ctx.image]);return {instructions:"Check axes."};}});
  const result=await preparePage([first,second],context());
  assert.deepEqual(seen,[["first","data:image/png;base64,YQ==",true],["second","data:image/png;base64,Yg=="]]);
  assert.equal(result.image,"data:image/png;base64,Yg==");
  assert.match(result.instructions,/PAGE 1 · First:\nUse the chart\./);
  assert.match(result.instructions,/PAGE 1 · First prompt:\nPrefer concise labels\./);
  assert.match(result.instructions,/PAGE 1 · Second:\nCheck axes\./);
});

test("page processors apply in order and preserve protected manual tokens",async()=>{
  const calls=[];
  const first=resolved("one",{id:"one",name:"One",process:ctx=>{calls.push(["one",ctx.text,ctx.variant,ctx.page.number]);return `${ctx.text}!`;}});
  const second=resolved("two",{id:"two",name:"Two",process:ctx=>{calls.push(["two",ctx.text]);return ctx.text.replace("body","BODY");}});
  const token="[[[SUPERNOTE_MANUAL_SECTION_private]]]";
  assert.equal(await processPage([first,second],context(),`body ${token}`,"reconciled"),`BODY ${token}!`);
  assert.deepEqual(calls,[["one",`body ${token}`,"reconciled",1],["two",`body ${token}!`]]);
});

test("page hooks fail after provider removal or abort, including while an async hook is pending",async()=>{
  const removed=resolved("gone",{id:"gone",name:"Gone",process:()=>"changed"},{removed:true});
  await assert.rejects(processPage([removed],context(),"original","recognized"),/provider removed/);
  const controller=new AbortController();let release;
  const pending=new Promise(resolve=>release=resolve);
  const slow=resolved("slow",{id:"slow",name:"Slow",process:()=>pending});
  const operation=processPage([slow],context({signal:controller.signal}),"original","recognized");
  controller.abort();
  await assert.rejects(operation,/cancelled/);
  release("changed");
  const alreadyAborted=new AbortController();alreadyAborted.abort();
  await assert.rejects(preparePage([slow],context({signal:alreadyAborted.signal})),/cancelled/);
});

test("page preparation and transforms reject oversized or reserved output and invalid images",async()=>{
  const badImage=resolved("image",{id:"image",name:"Image",prepare:()=>({image:"data:image/svg+xml;base64,PHN2Zz4="})});
  await assert.rejects(preparePage([badImage],context()),/invalid page image/);
  for(const instructions of ["<!-- supernote managed -->","x".repeat(20001)]){
    const bad=resolved("bad",{id:"bad",name:"Bad",prepare:()=>({instructions})});
    await assert.rejects(preparePage([bad],context()),instructions.length>20000 ? /invalid or oversized Markdown/ : /reserved transcript markers/);
  }
  const badMarkdown=resolved("bad-text",{id:"bad-text",name:"Bad Text",process:()=>"<!-- nomad:managed -->"});
  await assert.rejects(processPage([badMarkdown],context(),"plain","recognized"),/reserved transcript markers/);
  const tooLong=resolved("long",{id:"long",name:"Long",process:()=>"x".repeat(250001)});
  await assert.rejects(processPage([tooLong],context(),"plain","recognized"),/invalid or oversized Markdown/);
  const drops=resolved("drops",{id:"drops",name:"Drops",process:ctx=>ctx.text.replace(/\[\[\[SUPERNOTE_MANUAL_SECTION_[^\]]+\]\]\]/g,"")});
  await assert.rejects(processPage([drops],context(),"keep [[[SUPERNOTE_MANUAL_SECTION_1]]]","recognized"),/protected manual text markers/);
});
