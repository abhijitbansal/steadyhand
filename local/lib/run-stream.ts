/**
 * Splits a child's stdout into lines without ever holding more than one capped line. It buffers bytes, not strings, so a multi-byte
 * character cut by a chunk boundary is whole again before it is decoded. A line past the cap is dropped as it arrives (its bytes are
 * not kept) up to the next newline, and the line after it is delivered as normal. Pure: no process, no file.
 */
export const MAX_LINE_BYTES = 2 * 1024 * 1024;

const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;

export interface LineReader {
  push(chunk: Buffer): void;
  /** Delivers a last line that had no newline; the reader can then be reused. */
  end(): void;
}

export function createLineReader(onLine: (line: string) => void, maxLineBytes: number = MAX_LINE_BYTES): LineReader {
  let parts: Buffer[] = [];
  let size = 0;
  let discarding = false;

  const reset = (): void => {
    parts = [];
    size = 0;
  };

  const deliver = (): void => {
    if (size === 0) return;
    const joined = Buffer.concat(parts, size);
    reset();
    const text = joined.toString("utf8");
    const line = joined[joined.length - 1] === CARRIAGE_RETURN ? text.slice(0, -1) : text;
    if (line !== "") onLine(line);
  };

  return {
    push(chunk: Buffer): void {
      let start = 0;
      while (start < chunk.length) {
        const newline = chunk.indexOf(NEWLINE, start);
        const end = newline < 0 ? chunk.length : newline;
        const length = end - start;
        if (!discarding) {
          if (size + length > maxLineBytes) {
            discarding = true;
            reset();
          } else if (length > 0) {
            parts.push(Buffer.from(chunk.subarray(start, end))); // a copy: the chunk is not ours to keep
            size += length;
          }
        }
        if (newline < 0) return;
        if (!discarding) deliver();
        discarding = false;
        start = newline + 1;
      }
    },
    end(): void {
      if (!discarding) deliver();
      discarding = false;
      reset();
    },
  };
}
