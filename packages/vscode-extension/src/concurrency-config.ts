export function parseConfiguredConcurrencyLimit(value: unknown, settingName: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 3) {
    throw new Error(`${settingName} must be an integer from 1 to 3.`);
  }
  return value;
}
