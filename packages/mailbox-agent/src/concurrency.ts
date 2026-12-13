export class AssignmentSlots {
  private readonly active = new Set<symbol>();
  constructor(readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 3) throw new Error("Assignment limit must be between 1 and 3.");
  }
  get size(): number { return this.active.size; }
  acquire(): (() => void) | undefined {
    if (this.active.size >= this.limit) return undefined;
    const token = Symbol("assignment");
    this.active.add(token);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active.delete(token);
    };
  }
}

export class MutationLock {
  private queue: Promise<void> = Promise.resolve();
  async run<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.queue;
    let release!: () => void;
    this.queue = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try { return await work(); }
    finally { release(); }
  }
}

export class ApprovalRegistry {
  private readonly pending = new Map<string, (approved: boolean) => void>();
  request(id: string, timeoutMs: number): Promise<boolean> {
    if (this.pending.has(id)) throw new Error("Approval ID is already pending.");
    return new Promise<boolean>(resolve => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        resolve(false);
      }, timeoutMs);
      this.pending.set(id, approved => {
        clearTimeout(timeout);
        resolve(approved);
      });
    });
  }
  resolve(id: string, approved: boolean): boolean {
    const complete = this.pending.get(id);
    if (!complete) return false;
    this.pending.delete(id);
    complete(approved);
    return true;
  }
  get size(): number { return this.pending.size; }
}

export async function runSequentially<T>(
  items: readonly T[],
  execute: (item: T, index: number) => Promise<boolean>
): Promise<number> {
  for (let index = 0; index < items.length; index++) {
    if (!await execute(items[index]!, index)) return index;
  }
  return -1;
}
