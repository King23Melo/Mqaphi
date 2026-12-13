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
