import { sharedHash } from "./shared";

interface StateIO { exists(path: string): Promise<boolean>; read(path: string): Promise<string>; write(path: string, text: string): Promise<unknown> }
/** Two checked device-local slots. Never replace both recoverable copies in a
 * single save and never turn existing damaged state into an empty job history. */
export class DigestStateFile {
  private generation = 0;
  private initialized = false;
  constructor(private io: StateIO, private folder: string) {}
  async load(): Promise<unknown> {
    const slots = await Promise.all(["a", "b"].map(async suffix => {
      const path = `${this.folder}/digests-${suffix}.json`;
      try {
        if (!await this.io.exists(path)) return { missing: true };
        const value = JSON.parse(await this.io.read(path));
        if (!value || !Number.isSafeInteger(value.generation) || value.generation < 1 ||
            typeof value.checksum !== "string" || !value.state ||
            await sharedHash(JSON.stringify([value.generation, value.state])) !== value.checksum) throw Error("Invalid digest state slot.");
        return { value };
      } catch { return { damaged: true }; }
    }));
    const valid = slots.flatMap(slot => slot.value ? [slot.value] : []).sort((a, b) => b.generation - a.generation);
    // A damaged/deleted newest slot could have recorded dispatch. Falling back
    // to an older ready stage could charge again after an uncertain request.
    if (slots.some(slot => slot.damaged) || (valid[0]?.generation > 1 && slots.some(slot => slot.missing)))
      throw Error("Saved digest jobs are incomplete or damaged. Restore both digest state files from a plugin backup before retrying generation.");
    if (valid.length === 2 && valid[0].generation === valid[1].generation && valid[0].checksum !== valid[1].checksum)
      throw Error("Saved digest jobs conflict. Restore the digest state files from a plugin backup.");
    if (!valid.length && !slots.every(slot => slot.missing))
      throw Error("Saved digest jobs could not be loaded safely. Restore digests-a.json or digests-b.json from a plugin backup.");
    this.generation = valid[0]?.generation ?? 0;
    this.initialized = true;
    return valid[0]?.state;
  }
  async save(state: unknown): Promise<void> {
    if (!this.initialized) await this.load();
    const generation = this.generation + 1;
    const text = JSON.stringify({ generation, state, checksum: await sharedHash(JSON.stringify([generation, state])) });
    const path = `${this.folder}/digests-${generation % 2 ? "a" : "b"}.json`;
    await this.io.write(path, text);
    if (await this.io.read(path) !== text) throw Error("Digest jobs could not be verified after saving. Generation is stopped to protect paid results.");
    this.generation = generation;
  }
}
