/** Validate user-facing concurrency settings before a child process is spawned. */
export function parseConfiguredConcurrencyLimit(value: unknown, settingName: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 3) {
    throw new Error(`Mqaphi setting "${settingName}" must be an integer from 1 to 3. Correct the setting before starting the mailbox agent.`);
  }
  return value;
}
