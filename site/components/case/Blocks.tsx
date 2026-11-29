import type { Block } from "@/lib/types";

const HEADING: Record<number, "h3" | "h4" | "h5"> = { 1: "h3", 2: "h4", 3: "h5" };

// Plain elements only: blocks carry text, never markup, and nothing here uses dangerouslySetInnerHTML.
export function Blocks({ blocks }: { blocks: Block[] }) {
  const out: React.ReactNode[] = [];
  let items: string[] = [];
  const flush = () => {
    if (items.length === 0) return;
    out.push(<ul key={`list-${out.length}`}>{items.map((text, i) => <li key={i}>{text}</li>)}</ul>);
    items = [];
  };
  blocks.forEach((block, i) => {
    if (block.t === "li") {
      items.push(block.text);
      return;
    }
    flush();
    if (block.t === "h") {
      const Tag = HEADING[block.level] ?? "h5";
      out.push(<Tag key={i}>{block.text}</Tag>);
    } else {
      out.push(<p key={i}>{block.text}</p>);
    }
  });
  flush();
  return <>{out}</>;
}
