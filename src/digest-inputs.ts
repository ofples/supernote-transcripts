import { sharedHash, type SharedIO } from "./shared";

/** Immutable published text, separate from mutable notebook state. No local
 * filesystem paths, provider sessions or credentials enter this vault journal. */
export interface DigestPublicationInput {
  version: 1; notebookId: string; path: string; day: string;
  changedAt: string; text: string; hash: string; incomplete?: boolean;
}
const HEADER = "<!-- supernote-digest-input-v1 -->\n```json\n";
const FOOTER = "\n```\n";
const HASH = /^[a-f0-9]{64}$/;
const MAX_TEXT = 400_000;
const validDay = (day: string) => /^\d{4}-\d\d-\d\d$/.test(day) &&
  Number.isFinite(Date.parse(`${day}T00:00:00Z`)) && new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day;
const validPath = (path: string) => typeof path === "string" && path.length < 1024 && /\.md$/i.test(path) &&
  !/[\\\u0000-\u001f]/.test(path) && !path.startsWith("/") && !/^[a-z]:/i.test(path) &&
  path.split("/").every(part => part && part !== "." && part !== ".." && !part.startsWith("."));

export class DigestInputJournal {
  constructor(private io: SharedIO, private root: string) {}
  private async validate(value: unknown): Promise<DigestPublicationInput> {
    const v = value as DigestPublicationInput;
    if (!v || v.version !== 1 || !HASH.test(v.notebookId) || !validPath(v.path) ||
        !validDay(v.day) || typeof v.changedAt !== "string" || !Number.isFinite(Date.parse(v.changedAt)) ||
        typeof v.text !== "string" || v.text.length > MAX_TEXT || !HASH.test(v.hash) || await sharedHash(v.text) !== v.hash ||
        (v.incomplete!==undefined&&typeof v.incomplete!=="boolean"))
      throw Error("A saved digest source snapshot is invalid. Its current transcript was preserved.");
    return { version: 1, notebookId: v.notebookId, path: v.path, day: v.day,
      changedAt: v.changedAt, text: v.text, hash: v.hash,...(v.incomplete?{incomplete:true}:{}) };
  }
  async save(input: Omit<DigestPublicationInput, "version" | "hash">): Promise<void> {
    const value = await this.validate({ ...input, version: 1, hash: await sharedHash(input.text) });
    const payload = JSON.stringify(value), id = await sharedHash(payload);
    const folder = `${this.root}/${value.day}/${value.notebookId}`;
    for (let n = 1, parts = folder.split("/"); n <= parts.length; n++) {
      const path = parts.slice(0, n).join("/");
      if (!await this.io.exists(path)) try { await this.io.mkdir(path); }
      catch (error) { if (!await this.io.exists(path)) throw error; }
    }
    const path = `${folder}/${id}.md`, text = HEADER + payload + FOOTER;
    try { await this.io.create(path, text); }
    catch (error) { if (!await this.io.exists(path) || await this.io.read(path) !== text) throw error; }
    if (await this.io.read(path) !== text) throw Error("The digest source snapshot could not be verified.");
  }
  async list(from: string, to: string, notebookIds: Set<string>, window: {after?: string; through?: string;fromTime?:string;untilTime?:string}={}): Promise<DigestPublicationInput[]> {
    if (!validDay(from) || !validDay(to) || from > to) throw Error("Choose a valid digest date range.");
    if (!await this.io.exists(this.root)) return [];
    const results = new Map<string,DigestPublicationInput>();
    const days = (await this.io.list(this.root)).folders.filter(path => path.startsWith(this.root + "/") &&
      validDay(path.slice(this.root.length + 1)) && path.slice(this.root.length + 1) >= from && path.slice(this.root.length + 1) <= to);
    if (days.length > 370) throw Error("Choose at most one year of digest history.");
    let readCount = 0,readBytes=0;
    for (const day of days.sort()) for (const folder of (await this.io.list(day)).folders) {
      const notebookId = folder.slice(day.length + 1);
      if (!folder.startsWith(day + "/") || !notebookIds.has(notebookId) || !HASH.test(notebookId)) continue;
      for (const path of (await this.io.list(folder)).files.sort()) {
        const name = path.slice(folder.length + 1);
        if (!path.startsWith(folder + "/") || !/^[a-f0-9]{64}\.md$/.test(name)) continue;
        if (++readCount > 10_000) throw Error("This digest history range is too large. Choose a shorter period.");
        const text = await this.io.read(path);
        if((readBytes+=text.length)>24_000_000)throw Error("This digest history exceeds the read limit. Choose a shorter period.");
        if (text.length > MAX_TEXT * 6 + 4000 || !text.startsWith(HEADER) || !text.endsWith(FOOTER))
          throw Error("A saved digest source snapshot is damaged. Review it before retrying.");
        const payload = text.slice(HEADER.length, -FOOTER.length);
        const value = await this.validate(JSON.parse(payload));
        if (value.notebookId !== notebookId || value.day !== day.slice(this.root.length + 1) || await sharedHash(payload) + ".md" !== name)
          throw Error("A saved digest source snapshot has inconsistent provenance.");
        const time=Date.parse(value.changedAt);
        if((!window.after||time>Date.parse(window.after))&&(!window.through||time<=Date.parse(window.through))&&
          (!window.fromTime||time>=Date.parse(window.fromTime))&&(!window.untilTime||time<Date.parse(window.untilTime))){
          const prior=results.get(notebookId);
          if(!prior||time>Date.parse(prior.changedAt)||time===Date.parse(prior.changedAt)&&value.hash>prior.hash)results.set(notebookId,value);
        }
      }
    }
    return [...results.values()];
  }
}
