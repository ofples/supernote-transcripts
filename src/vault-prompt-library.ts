import { isDataPath } from "./storage-paths";
import type { App } from "obsidian";
import { PromptFiles, type PromptFileEntry, type PromptFilesPort, type PromptFileRef, type PromptFileKind } from "./prompt-files";
import type { ConfigV1 } from "./types";
import { validPromptBindings, validPromptFileRef, ordinaryVaultPath } from "./prompt-diagram-contracts.mjs";

/** Obsidian file operations are kept outside the reusable prompt resolver. */
export class VaultPromptLibrary implements PromptFilesPort {
  folder: string;
  private moving = false;
  private migration?: Promise<void>;
  constructor(private app: App, private config: () => ConfigV1, defaultFolder: string,
    private save: () => Promise<void>, private parseYaml: (value:string)=>unknown, private supportRoot=defaultFolder.split("/").slice(0,-1).join("/")) {
    this.folder = config().promptFolder ?? defaultFolder;
  }
  private async ensureFolder(folder: string) {
    if (!ordinaryVaultPath(folder)) throw Error("Choose a normal vault folder for prompts.");
    const parts = folder.split("/");
    for (let i=1;i<=parts.length;i++) {
      const path = parts.slice(0,i).join("/");
      if (!await this.app.vault.adapter.exists(path)) {
        try { await this.app.vault.createFolder(path); }
        catch(error) { if (!await this.app.vault.adapter.exists(path)) throw error; }
      }
    }
  }
  private backend(folder=this.folder) {
    const vault=this.app.vault;
    return new PromptFiles({
      list:path=>vault.adapter.list(path),
      exists:path=>vault.adapter.exists(path),
      read:async path=>await vault.adapter.exists(path) ? vault.adapter.read(path) : null,
      create:async(path,text)=>{await this.ensureFolder(path.slice(0,path.lastIndexOf("/")));await vault.create(path,text);},
      write:(path,text)=>vault.adapter.write(path,text),
    },{root:folder,parseYaml:this.parseYaml});
  }
  private async migrate() {
    if (this.migration) return this.migration;
    this.migration=(async()=>{
      await this.ensureFolder(this.folder);
      const config=this.config();
      if (!config.promptLibrary?.length) return;
      const mapping=await this.backend().migrate(config.promptLibrary);
      const before=JSON.stringify(config.promptFiles);
      for (const scope of ["recognition","cleanup"] as const) {
        const legacy=config.promptDefaults?.[scope]?.ref;
        const file=legacy && mapping[`${legacy.id}@${legacy.revision}`];
        if (file && !config.promptFiles?.[scope]) config.promptFiles={...config.promptFiles,[scope]:file};
      }
      if (JSON.stringify(config.promptFiles)!==before && !this.moving) await this.save();
    })().catch(error=>{this.migration=undefined;throw error;});
    return this.migration;
  }
  async resolve(ref: PromptFileRef, scope?: PromptFileKind): Promise<PromptFileEntry> {
    if (!validPromptFileRef(ref)) throw Error("Choose a Markdown prompt note.");
    return this.backend().resolve(ref,scope);
  }
  async getSnapshot() {
    await this.migrate();
    const backend=this.backend(),files=await backend.index();
    return {folder:this.folder,files,issues:[...backend.issues],
      allFiles:(this.app.vault.getMarkdownFiles?.()??[]).filter(file=>file.path.startsWith(this.folder+"/")||!isDataPath(file.path,this.supportRoot)).map(file=>({path:file.path,name:file.basename})),
      defaults:{...this.config().promptFiles}};
  }
  async create(scope: PromptFileKind, name=`New ${scope} prompt`) {
    await this.migrate();
    const templates={recognition:"Preserve the writer’s wording and meaningful structure. Mark unreadable words with [...].",
      cleanup:"Correct recognition mistakes using the transcript context while preserving wording, meaning and uncertainty.",
      diagram:"Refine this diagram for readability. Preserve its labels, connections, directions and meaning. Add no new facts.",
      digest:"Create a concise Daily Digest using only the supplied transcript excerpts and metadata. Summarize what changed while preserving important distinctions, quotations, questions, and uncertainty. Do not add facts, interpretations, dates, or causes that the supplied material does not state. Keep each source link supplied by the app with its relevant summary; do not create or alter links or guess source paths. If the excerpts are unclear or incomplete, state that instead of filling the gaps."};
    const backend=this.backend(), entries=await backend.index();
    const base=name;let suffix=2;
    while(entries.some(entry=>entry.name.toLocaleLowerCase()===name.toLocaleLowerCase())||
      await this.app.vault.adapter.exists(`${this.folder}/${name}.md`))name=`${base} ${suffix++}`;
    const created=await backend.create({name,kind:scope,text:templates[scope]});
    return {path:created.path,...(created.id?{id:created.id}:{})};
  }
  async choose(scope: PromptFileKind, path: string, ruleId?: string) {
    const resolved=await this.resolve({path},scope);
    const config=this.config();
    if (ruleId) {
      if (scope === "digest") throw Error("Digest prompts are global. Choose the default in the Digest prompt settings.");
      const target=config.rules.find(rule=>rule.id===ruleId);
      if (!target) throw Error("The source was removed. Reopen its settings.");
      const before=target.promptFiles;
      target.promptFiles={...before,[scope]:{path:resolved.path,...(resolved.id?{id:resolved.id}:{})}};
      try { await this.save(); }
      catch(error) {target.promptFiles=before;throw error;}
      return;
    }
    const before=config.promptFiles;
    config.promptFiles={...before,[scope]:{path:resolved.path,...(resolved.id?{id:resolved.id}:{})}};
    try { await this.save(); }
    catch(error) {config.promptFiles=before;throw error;}
  }
  async open(path: string) {
    if (!validPromptFileRef({path}) || !await this.app.vault.adapter.exists(path)) throw Error("This prompt note is unavailable.");
    await this.app.workspace.openLinkText(path,"",true);
  }
  private remap(from: string,to: string) {
    const replace=(path:string)=>path===from||path.startsWith(from+"/") ? to+path.slice(from.length) : path;
    const config=this.config();
    for(const scope of ["recognition","cleanup","diagram","digest"] as const) {
      const ref=config.promptFiles?.[scope];
      if(ref)config.promptFiles![scope]={...ref,path:replace(ref.path)};
    }
    if(config.extensions)for(const [id,configuration] of Object.entries(config.extensions))if(configuration.promptFile)
      config.extensions[id]={...configuration,promptFile:{...configuration.promptFile,path:replace(configuration.promptFile.path)}};
    const workflowPrompt=config.digestWorkflow?.promptFile;
    if(workflowPrompt)config.digestWorkflow!.promptFile={...workflowPrompt,path:replace(workflowPrompt.path)};
    for(const rule of config.rules)for(const scope of ["recognition","cleanup","diagram"] as const) {
      const ref=rule.promptFiles?.[scope];
      if(ref)rule.promptFiles![scope]={...ref,path:replace(ref.path)};
    }
    for(const rule of config.rules)if(rule.extensions)for(const [id,configuration] of Object.entries(rule.extensions))if(configuration.promptFile)
      rule.extensions[id]={...configuration,promptFile:{...configuration.promptFile,path:replace(configuration.promptFile.path)}};
    this.folder=replace(this.folder);
    if (this.config().promptFolder) this.config().promptFolder=replace(this.config().promptFolder!);
  }
  async handleRename(from: string,to: string) {
    if (this.moving) return;
    const before=JSON.stringify([this.folder,this.config().promptFiles,this.config().digestWorkflow,this.config().extensions,this.config().rules.map(r=>[r.promptFiles,r.extensions])]);
    this.remap(from,to);
    if (before!==JSON.stringify([this.folder,this.config().promptFiles,this.config().digestWorkflow,this.config().extensions,this.config().rules.map(r=>[r.promptFiles,r.extensions])])) await this.save();
  }
  /** The support-storage transaction has already moved these files and saved
   * their configuration. Refresh this adapter without starting a second save. */
  remapForStorageMove(from:string,to:string){this.remap(from,to);this.migration=undefined;}
  async moveLibrary(folder: string) {
    if (!ordinaryVaultPath(folder) || folder.includes(":")) throw Error("Choose a normal vault folder for prompts.");
    if (folder===this.folder) {this.config().promptFolder=folder;await this.save();return;}
    if (this.moving) throw Error("Wait for the current prompt folder move to finish.");
    const original=this.folder;
    if (folder.startsWith(original+"/")||original.startsWith(folder+"/")) throw Error("Choose a prompt folder outside the current library.");
    const before={folder:original,defaults:structuredClone(this.config().promptFiles),digestWorkflow:structuredClone(this.config().digestWorkflow),
      extensions:structuredClone(this.config().extensions),sources:this.config().rules.map(r=>({id:r.id,refs:structuredClone(r.promptFiles),extensions:structuredClone(r.extensions)}))};
    this.moving=true;
    let moved=false;
    const movedChildren:Array<{from:string;to:string}>=[];
    try {
      await this.migrate();
      const source=this.app.vault.getAbstractFileByPath(original);
      if (!source) throw Error("The current prompt folder is unavailable.");
      const existingTarget=await this.app.vault.adapter.exists(folder);
      if(existingTarget){
        const target=await this.app.vault.adapter.list(folder);
        if(target.files.length||target.folders?.length)throw Error("Choose a new or empty prompt folder. Existing vault contents are preserved.");
      }
      const separator=folder.lastIndexOf("/");
      if(separator>=0)await this.ensureFolder(folder.slice(0,separator));
      if(existingTarget){
        // The folder picker can create an empty destination. Move its children
        // without deleting the destination or any contents arriving through Sync.
        const contents=await this.app.vault.adapter.list(original);
        for(const from of [...contents.files,...(contents.folders??[])]){
          if(!from.startsWith(original+"/")||from.slice(original.length+1).includes("/"))throw Error("The prompt folder returned an invalid child path.");
          const to=folder+from.slice(original.length),child=this.app.vault.getAbstractFileByPath(from);
          if(!child||await this.app.vault.adapter.exists(to))throw Error("A prompt destination changed during the move. Existing notes were preserved.");
          await this.app.fileManager.renameFile(child,to);movedChildren.push({from,to});
        }
      }else{await this.app.fileManager.renameFile(source,folder);moved=true;}
      this.remap(original,folder);this.config().promptFolder=folder;
      if (this.config().promptFiles&&!validPromptBindings(this.config().promptFiles,true))throw Error("A prompt binding was damaged during the folder move.");
      await this.save();
      this.migration=undefined;
      if(existingTarget)try{await this.app.vault.adapter.rmdir(original,false);}catch{/* Preserve a folder if new files arrived or empty removal is unavailable. */}
    } catch(error) {
      if(moved){const current=this.app.vault.getAbstractFileByPath(folder);if(current)await this.app.fileManager.renameFile(current,original);}
      for(const move of movedChildren.reverse()){
        const current=this.app.vault.getAbstractFileByPath(move.to);
        if(current&&!await this.app.vault.adapter.exists(move.from))await this.app.fileManager.renameFile(current,move.from);
      }
      this.folder=original;this.config().promptFolder=before.folder;this.config().promptFiles=before.defaults;
      this.config().digestWorkflow=before.digestWorkflow;
      this.config().extensions=before.extensions;
      for(const rule of this.config().rules){const previous=before.sources.find(r=>r.id===rule.id);if(previous){rule.promptFiles=previous.refs;rule.extensions=previous.extensions;}}
      throw error;
    } finally {this.moving=false;this.migration=undefined;}
  }
}
