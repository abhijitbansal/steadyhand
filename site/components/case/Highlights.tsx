// The tailored resume's Highlights bullets. Each bullet ends with its employer tag, e.g. "(Acme)"; plain text only, escaped by React.
export function Highlights({ items }: { items: string[] }) {
  return (
    <ul className="highlights" data-testid="highlights">
      {items.map((text, i) => (
        <li key={i}>{text}</li>
      ))}
    </ul>
  );
}
