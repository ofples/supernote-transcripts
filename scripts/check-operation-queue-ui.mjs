import assert from "node:assert/strict";
import {mkdir} from "node:fs/promises";
import {createRequire} from "node:module";
import {execFileSync} from "node:child_process";
import {resolve,dirname,join} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const require=createRequire(import.meta.url);
let chromium;
try{({chromium}=require("playwright"));}
catch{({chromium}=require(join(process.env.PLAYWRIGHT_MODULE_ROOT,"playwright")));}
execFileSync(process.execPath,["scripts/build-streamlined-ui-fixture.mjs","--platform=desktop"],{cwd:root,stdio:"inherit"});
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe"});
try{
 const page=await browser.newPage({viewport:{width:1000,height:800}});
 const errors=[],requests=[];
 page.on("pageerror",e=>errors.push(String(e)));
 page.on("request",r=>{if(/^https?:/.test(r.url()))requests.push(r.url());});
 await page.goto(pathToFileURL(resolve(root,"private/ux-streamline/build/desktop/index.html")).href+"?extensions=1");
 await page.locator(".st-fullscreen-modal").waitFor();
 await page.evaluate(()=>{
  const f=window.__streamlinedFixture,c=f.controller;
  window.queueCalls=[];
  for(const state of Object.values(c.store.notebooks)){
    if(state.desired.length>1)delete state.pages[state.desired.at(-1).id];
  }
  c.progress.running=true;
  c.progress.stage="Recognizing";
  c.progress.activeSource=f.paths.working;
  c.operationQueue=[];
  c.queueOperation=op=>{window.queueCalls.push(op); c.operationQueue.push({id:"queued",label:"Cleanup",source:op.source,status:"waiting"});return true;};
  c.cancelOperation=id=>{c.operationQueue=c.operationQueue.filter(x=>x.id!==id);};
  c.resumeOperation=id=>{c.operationQueue.find(x=>x.id===id).status="waiting";};
 });
 await page.getByRole("button",{name:"Expand Journal"}).click().catch(()=>{});
 await page.getByRole("button",{name:/^Notebook details:/}).first().click();
 await page.getByRole("button",{name:"Clean up transcript",exact:true}).click();
 await page.locator(".st-cleanup-run").waitFor();
 assert.equal(await page.evaluate(()=>{
   const c=window.__streamlinedFixture.controller;
   return Object.values(c.store.notebooks).some(state=>state.desired.some(page=>!state.pages[page.id]));
 }),true);
 assert.equal(await page.locator(".st-cleanup-run").textContent(),"Add to queue");
 assert.equal(await page.locator(".st-cleanup-run").isEnabled(),true);
 await page.locator(".st-cleanup-run").click();
 assert.equal(await page.evaluate(()=>window.queueCalls[0]?.kind),"cleanup");
 await page.locator(".st-back").click();
 await page.getByRole("button",{name:"Queue",exact:true}).click();
 await page.locator(".st-operation-row").waitFor();
 assert.match(await page.locator(".st-operation-row").innerText(),/Cleanup[\s\S]*Waiting/);
 await page.evaluate(()=>{
  const c=window.__streamlinedFixture.controller;
  c.operationQueue.push({id:"bad",label:"Summary",status:"failed",error:"The destination already exists. Choose another name."},{id:"paused",label:"Digest",status:"paused"});
  c.progress.detail="Fixture refresh";
  window.__streamlinedFixture.commands.get("open")?.callback();
 });
 // Reopen the queue to read new rows after a fixture update.
 await page.getByRole("button",{name:"Sources",exact:true}).click();
 await page.getByRole("button",{name:"Queue",exact:true}).click();
 await mkdir(resolve(root,"test-artifacts/operation-queue-ui"),{recursive:true});
 await page.locator(".st-operation-queue").scrollIntoViewIfNeeded();
 for(const width of [400,1000]){
   await page.setViewportSize({width,height:width===400?680:1030});
   await page.locator(".st-operation-queue").evaluate(el=>el.scrollIntoView({block:"start"}));
   const [primary,update]=await Promise.all([".st-update",".st-queue-update"].map(selector=>page.locator(".st-footer "+selector).boundingBox()));
   assert(Math.abs(primary.y-update.y)<3 && update.x+update.width<=primary.x);
   assert.equal(await page.locator(".st-operation-queue").evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
   await page.screenshot({path:resolve(root,"test-artifacts/operation-queue-ui/queued-actions"+(width===400?"-narrow":"")+".png")});
 }
 await page.locator(".st-operation-row").filter({hasText:"Summary"}).getByRole("button",{name:"Dismiss"}).click();
 await page.locator(".st-operation-row").filter({hasText:"Digest"}).getByRole("button",{name:"Resume"}).click();
 await page.getByRole("button",{name:"Sources",exact:true}).click();
 await page.getByRole("button",{name:"Queue",exact:true}).click();
 assert.match(await page.locator(".st-operation-row").filter({hasText:"Digest"}).innerText(),/Waiting/);
 assert.equal(await page.locator(".st-operation-row").filter({hasText:"Summary"}).count(),0);
 assert.deepEqual(errors,[]);
 assert.deepEqual(requests,[]);
 console.log("Queue UI passed");
}finally{await browser.close();}
