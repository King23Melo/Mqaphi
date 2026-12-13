/**
 * Parse only Git's --name-only stdout. Warnings and diagnostics belong to stderr
 * and must never be interpreted as repository paths.
 */
export function parseGitNameOnlyOutput(stdout: string): string[] {
  return stdout.split(/\r?\n/).map(name => name.trim()).filter(Boolean);
}
