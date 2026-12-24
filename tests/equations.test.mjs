import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
const bundle=await build({entryPoints:["src/builtins/equations.ts"],bundle:true,format:"esm",write:false,metafile:true});
const {normalizeEquations, equationsExtension}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

test("equations builds independently with no host dependency",()=>{
  assert.equal(Object.keys(bundle.metafile.inputs).length,1);
  assert.equal(equationsExtension.enabledByDefault,false);
  assert.throws(()=>equationsExtension.validateSettings({alignSteps:"yes"}));
});

test("equation conversion preserves code, links, dollar math, escapes and incomplete formulas",()=>{
  const latex=String.raw`\( x^2 \)`;
  for(const text of ["hello "+latex,"\\[\na=b\n\\]"]){
    const result=normalizeEquations(text);
    assert.equal(result,text.startsWith("hello")?"hello $x^2$":"$$\na=b\n$$");
    assert.equal(normalizeEquations(result),result);
  }
  for(const text of ["`"+latex+"`","```tex\n"+latex+"\n```","~~~\n"+latex,"[x]("+latex+")","[[a"+latex+"]]","$"+latex+"$","$$"+latex+"$$","\\(x", "\\"+latex,"$20 and $30", "a \\[x\\] b"])
    assert.equal(normalizeEquations(text),text);
});

test("an independently loaded math module can register, run and unload through the extension registry",async()=>{
  const host=await build({entryPoints:["src/extensions.ts"],bundle:true,format:"esm",write:false});
  const {ExtensionRegistry}=await import("data:text/javascript;base64,"+Buffer.from(host.outputFiles[0].contents).toString("base64"));
  const registry=new ExtensionRegistry();
  const remove=registry.register(equationsExtension);
  assert.equal(registry.isBuiltin("equations"),false);
  assert.deepEqual(await registry.pages({}, {}, async()=>""),[]);
  const [p]=await registry.pages({equations:{enabled:true}}, {}, async()=>"");
  assert.match(p.definition.prepare({settings:p.settings}).instructions,/MathJax/);
  assert.equal(p.definition.process({text:"\\(x\\)"}),"$x$");
  remove();
  assert.throws(()=>p.assertCurrent());
  assert.deepEqual(registry.list(),[]);
});
