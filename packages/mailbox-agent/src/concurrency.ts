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
  /** Deny outstanding approvals during orderly shutdown so workers can unwind safely. */
  rejectAll(): void {
    for (const id of [...this.pending.keys()]) this.resolve(id, false);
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


export type CheckpointedStepResult<T, R> = {
  item: T;
  index: number;
  result: R;
};

export async function runCheckpointedSequentially<T, R>(
  items: readonly T[],
  startIndex: number,
  execute: (item: T, index: number) => Promise<R>,
  checkpoint: (item: T, index: number, result: R) => Promise<void>,
  onFailure: (item: T, index: number, error: unknown) => Promise<void>
): Promise<{ failedIndex: number; completed: Array<CheckpointedStepResult<T, R>> }> {
  if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex > items.length) {
    throw new Error("Checkpoint start index is outside the assignment step range.");
  }
  const completed: Array<CheckpointedStepResult<T, R>> = [];
  for (let index = startIndex; index < items.length; index++) {
    const item = items[index]!;
    try {
      const result = await execute(item, index);
      await checkpoint(item, index, result);
      completed.push({ item, index, result });
    } catch (error) {
      await onFailure(item, index, error);
      return { failedIndex: index, completed };
    }
  }
  return { failedIndex: -1, completed };
}

/**
 * Keeps dependent assignments blocked in-process while a rejection decision is
 * being persisted across multiple issue records. Durable invalidation remains
 * authoritative after persistence; this guard closes the partial-write window.
 */
export class PendingInvalidations {
  private readonly pending = new Set<string>();
  hold(assignmentIds: readonly string[]): void {
    for (const id of assignmentIds) this.pending.add(id);
  }
  has(assignmentId: string): boolean {
    return this.pending.has(assignmentId);
  }
  release(assignmentIds: readonly string[]): void {
    for (const id of assignmentIds) this.pending.delete(id);
  }
  get size(): number { return this.pending.size; }
}


/** Parse an agent concurrency limit without allowing NaN/fractional fail-open values. */
export function parseConcurrencyLimit(value: string | undefined, settingName: string): number {
  if (value === undefined || value.trim() === "") return 1;
  const normalized = value.trim();
  if (!/^[1-3]$/.test(normalized)) throw new Error(`${settingName} must be an integer from 1 to 3.`);
  return Number(normalized);
}
