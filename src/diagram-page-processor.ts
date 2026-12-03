import type { DiagramExtractInput } from "./diagram-workflow";
import type { TranscriptDiagram } from "./types";
import { diagramBlock } from "./prompt-diagram-contracts.mjs";

/** Validated region interpretation, independent of the queue and Obsidian UI. */
export async function processDiagramPage(input:DiagramExtractInput & {reconciliationText?:string;issue?:string},
  extract:(input:DiagramExtractInput)=>Promise<{text:string;diagrams:TranscriptDiagram[]}>){
  try{
    const result=await extract(input);
    let reconciliationText=input.reconciliationText;
    if(reconciliationText)for(const diagram of result.diagrams)
      reconciliationText=reconciliationText.replace(`{{diagram:${diagram.id}}}`,diagramBlock(diagram,input.outputPath));
    return {...result,reconciliationText,issue:input.issue};
  }catch(error){
    return {text:input.text.replace(/\{\{diagram:[^}]+\}\}/g,"[Diagram extraction needs attention.]"),
      diagrams:undefined,reconciliationText:input.reconciliationText,
      issue:`Diagram extraction failed. ${error instanceof Error?error.message:String(error)}`.slice(0,4000)};
  }
}
