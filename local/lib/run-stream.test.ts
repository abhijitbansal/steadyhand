import { describe, expect, it } from "vitest";
import { MAX_LINE_BYTES, createLineReader } from "./run-stream";

const collect = (maxLineBytes?: number) => {
  const lines: string[] = [];
  const reader = createLineReader((line) => lines.push(line), maxLineBytes);
  return { lines, reader };
};

describe("createLineReader", () => {
  it("joins a line split across chunks, at any byte including inside a multi-byte character", () => {
    const text = `{"a":"café \u{1F600} 中"}\n{"b":2}\n`;
    const bytes = Buffer.from(text, "utf8");
    for (let cut = 1; cut < bytes.length; cut += 1) {
      const { lines, reader } = collect();
      reader.push(bytes.subarray(0, cut));
      reader.push(bytes.subarray(cut));
      reader.end();
      expect(lines, `cut at byte ${cut}`).toEqual(['{"a":"café \u{1F600} 中"}', '{"b":2}']);
    }
    const { lines, reader } = collect();
    for (const byte of bytes) reader.push(Buffer.from([byte])); // one byte at a time
    reader.end();
    expect(lines).toEqual(['{"a":"café \u{1F600} 中"}', '{"b":2}']);
  });

  it("drops a line longer than the cap without buffering it, and still delivers the next line", () => {
    const { lines, reader } = collect();
    const chunk = Buffer.alloc(1024 * 1024, 0x61); // 1 MiB of "a"
    for (let i = 0; i < 8; i += 1) reader.push(chunk); // an 8 MiB line with no newline yet
    reader.push(Buffer.from("tail of the long line\n"));
    reader.push(Buffer.from('{"type":"result"}\n'));
    reader.end();
    expect(lines).toEqual(['{"type":"result"}']);
  });

  it("holds at most the cap while a long line streams in", () => {
    const cap = 1000;
    const { lines, reader } = collect(cap);
    reader.push(Buffer.alloc(cap, 0x62)); // exactly the cap: still a line
    reader.push(Buffer.from("\n"));
    reader.push(Buffer.alloc(cap + 1, 0x63)); // one over: dropped
    reader.push(Buffer.from("\nok\n"));
    reader.end();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toHaveLength(cap);
    expect(lines[1]).toBe("ok");
  });

  it("the default cap is 2 MiB", () => {
    expect(MAX_LINE_BYTES).toBe(2 * 1024 * 1024);
  });

  it("end() delivers a last line that has no newline, and nothing when the last line was dropped", () => {
    const { lines, reader } = collect();
    reader.push(Buffer.from('{"type":"result"}'));
    reader.end();
    expect(lines).toEqual(['{"type":"result"}']);

    const dropped = collect(10);
    dropped.reader.push(Buffer.from("x".repeat(50)));
    dropped.reader.end();
    expect(dropped.lines).toEqual([]);
  });

  it("skips empty lines and a trailing carriage return", () => {
    const { lines, reader } = collect();
    reader.push(Buffer.from('\n{"a":1}\r\n\r\n\n{"b":2}\n'));
    reader.end();
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
  });

  it("a reader is reusable after end() and never delivers a line twice", () => {
    const { lines, reader } = collect();
    reader.push(Buffer.from("one\ntw"));
    reader.push(Buffer.from("o"));
    reader.end();
    reader.end();
    expect(lines).toEqual(["one", "two"]);
  });
});
