export interface CompleteLines {
  lines: string[];
  remainder: string;
}

/** Split complete child-process stdout lines while preserving a partial final line. */
export function splitCompleteLines(buffer: string): CompleteLines {
  const parts = buffer.split(/\r?\n/);
  return {
    lines: parts.slice(0, -1),
    remainder: parts.at(-1) ?? ""
  };
}
