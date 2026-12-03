import type { FileInputExtension } from "./extension-api";
import type { ExtensionSettings } from "./extension-api";
import type { ExtensionRegistry } from "./extensions";
import type { OpenNotebook, ReadOnlySource } from "./types";
import { sharedHash } from "./shared";

/** Keep a detached provider from supplying a half-read inventory or late result. */
export function guardedInput(registry:ExtensionRegistry,definition:FileInputExtension,reader:ReadOnlySource,settings:Readonly<ExtensionSettings>={}):ReadOnlySource {
  const check=()=>registry.assertRegistered(definition);
  const builtin=registry.isBuiltin(definition.id);
  if(builtin)return reader;
  const settingsHash=sharedHash(JSON.stringify(settings));
  const revision=async(value:string)=>builtin?value:`input-v1:${definition.id}:${definition.version}:${await settingsHash}:${value}`;
  const run=async<T>(operation:()=>Promise<T>)=>{check();const result=await operation();check();return result;};
  const wrap=async(opened:OpenNotebook):Promise<OpenNotebook>=>{
    let descriptor=opened.descriptor;
    if(!builtin){
      if(!descriptor||typeof descriptor.path!=="string"||typeof descriptor.revision!=="string"||!descriptor.revision||
        !Array.isArray(descriptor.pages)||!descriptor.pages.length||descriptor.pages.length>100000||
        descriptor.pages.some((page,index)=>!page||page.number!==index+1||typeof page.id!=="string"||!page.id||page.id.length>256||/[\u0000-\u001f\u007f]/.test(page.id)||!/^[a-f0-9]{64}$/.test(page.fingerprint))||
        new Set(descriptor.pages.map(p=>p.id)).size!==descriptor.pages.length||
        !Number.isFinite(descriptor.width)||descriptor.width<1||!Number.isFinite(descriptor.height)||descriptor.height<1){
        throw Error(`File input ${definition.name} returned an invalid page inventory.`);
      }
      descriptor={...descriptor,revision:await revision(descriptor.revision),pages:await Promise.all(descriptor.pages.map(async page=>({...page,
        fingerprint:await sharedHash(JSON.stringify(["file-input-v1",definition.id,definition.version,await settingsHash,page.fingerprint]))})))};
      check();
    }
    return {descriptor,
      render:page=>run(()=>opened.render(page)),close:()=>opened.close(),
      ...(opened.fork?{fork:async()=>{
        check();const fork=await opened.fork!();try{check();return await wrap(fork);}catch(error){fork.close();throw error;}
      }}:{}),
      ...(opened.renderMany?{renderMany:(pages:number[])=>run(()=>opened.renderMany!(pages))}:{}),
      ...(opened.readText?{readText:(page:number)=>run(()=>opened.readText!(page))}:{}),
      ...(opened.readOcr?{readOcr:(page:number)=>run(()=>opened.readOcr!(page))}:{}),
      ...(opened.readOcrMany?{readOcrMany:(pages:number[])=>run(()=>opened.readOcrMany!(pages))}:{}),
    };
  };
  if(!reader||typeof reader.list!=="function"||typeof reader.revision!=="function"||typeof reader.open!=="function")throw Error(`File input ${definition.name} returned an invalid reader.`);
  return {list:(...args)=>run(()=>reader.list(...args)),revision:async path=>revision(await run(()=>reader.revision(path))),
    open:async(path,options)=>{
      check();const opened=await reader.open(path,options);
      try{check();if(opened.descriptor.path!==path)throw Error(`File input ${definition.name} opened a different source.`);return await wrap(opened);}catch(error){try{opened.close();}catch{}throw error;}
    },...(reader.preview?{preview:(path:string,page:number)=>run(()=>reader.preview!(path,page))}:{})};
}
