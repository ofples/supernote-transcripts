import type { OperationRow, QueuedOperation } from "./types";

type Entry = {
  row: OperationRow;
  request?: QueuedOperation;
  binding?: string;
};
type Ports = {
  ready(): "busy" | "paused" | "ready";
  changed(): void;
  execute(request: QueuedOperation, binding: string): Promise<void>;
  save(rows: OperationRow[]): void;
};

/**
 * Serial tail of a recognition batch. The recognition queue still owns all page
 * selection, retries and budgets. Only receipts survive unload: a restored UI
 * must never turn an interrupted model request into a second charge.
 */
export class OperationQueue {
  private entries: Entry[] = [];
  private scheduled = false;
  private running = false;
  private closed = false;

  constructor(private ports: Ports) {}

  get rows(): OperationRow[] { return this.entries.map(({row})=>({...row})); }
  get pending() { return this.entries.filter(e=>e.row.status==="waiting").length; }
  get occupied() { return this.running || this.pending>0; }

  restore(saved: unknown) {
    if (!Array.isArray(saved)) return;
    for (const row of saved.slice(0,100)) {
      if (!row || typeof row.id!=="string" || typeof row.label!=="string" ||
          this.entries.some(e=>e.row.id===row.id)) continue;
      const error=row.status==="failed" && typeof row.error==="string" ? row.error :
        row.status==="running" ? "Interrupted. Check the result and history before submitting again." :
        "Obsidian closed before this could start. Submit it again when ready.";
      this.entries.push({row:{id:row.id,label:row.label,status:"failed",error,
        ...(typeof row.source==="string"?{source:row.source}:{})}});
    }
  }

  add(request: QueuedOperation, label: string, binding: string) {
    if (this.closed) throw Error("The queue has closed.");
    if (this.entries.length>=100) throw Error("The queue is full. Dismiss completed issues or wait for more space.");
    const frozen=JSON.parse(JSON.stringify(request)) as QueuedOperation;
    if (this.entries.some(e=>e.request && JSON.stringify(e.request)===JSON.stringify(frozen)))
      throw Error("This operation is already in the queue.");
    const row: OperationRow={id:crypto.randomUUID(),label,status:"waiting",
      ...("source" in request?{source:request.source}:request.kind==="transcribe"?{source:request.selection.path}:{})};
    this.entries.push({row,request:frozen,binding});
    try { this.ports.save(this.rows); }
    catch { this.entries.pop(); throw Error("Could not record this operation. Check local storage and try again."); }
    this.ports.changed();
    this.wake();
    return row.id;
  }

  cancel(id: string) {
    this.entries=this.entries.filter(e=>e.row.id!==id||e.row.status==="running");
    this.publish();
  }

  pause() {
    if (!this.pending) return;
    for (const e of this.entries) if(e.row.status==="waiting") e.row.status="paused";
    this.publish();
  }

  resume(id?: string) {
    for(const e of this.entries) if(e.row.status==="paused"&&(!id||e.row.id===id)) e.row.status="waiting";
    this.publish();
    this.wake();
  }

  close() { this.closed=true; }

  private publish() {
    if(this.closed)return;
    try { this.ports.save(this.rows); }
    catch {
      // No unrecorded operation may start. An older receipt is safe on reload.
      for(const e of this.entries) if(e.row.status==="waiting") e.row.status="paused";
    }
    this.ports.changed();
  }

  wake() {
    if(this.closed||this.running||this.scheduled||!this.pending||this.ports.ready()==="busy")return;
    this.scheduled=true;
    // Let the previous owner's finally blocks release locks and close readers.
    setTimeout(()=>{this.scheduled=false;void this.drain();},0);
  }

  private async drain() {
    if(this.closed||this.running)return;
    this.running=true;
    try {
      while(!this.closed && this.pending) {
        const ready=this.ports.ready();
        if(ready==="busy")break;
        if(ready==="paused"){this.pause();break;}
        const entry=this.entries.find(e=>e.row.status==="waiting")!;
        entry.row.status="running";
        try {
          this.ports.save(this.rows);
          this.ports.changed();
          await this.ports.execute(entry.request!,entry.binding!);
          this.entries=this.entries.filter(e=>e!==entry);
        } catch(error) {
          entry.row.status="failed";
          entry.row.error=error instanceof Error?error.message.slice(0,1000):"The operation could not finish.";
          delete entry.request;
          delete entry.binding;
        }
        this.publish();
      }
    } finally { this.running=false;this.wake(); }
  }
}
