/**
 * Parse Git's --name-only result without confusing stderr diagnostics for paths.
 * Path strings are preserved verbatim; whitespace can be part of a valid filename.
 */
export function parseGitNameOnlyResult(result: { stdout: string; stderr: string }): {
  files: string[];
  diagnostics?: string;
} {
  return {
    files: result.stdout.split(/\r?\n/).filter(name => name.length > 0),
    ...(result.stderr ? { diagnostics: result.stderr } : {})
  };
}
