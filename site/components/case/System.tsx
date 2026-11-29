import diagram from "@/content/diagram/diagram.json";
import type { PublicBundle, StoryContent } from "@/lib/types";

// The diagram is a make-diagram page (content/diagram/how-it-works.html), framed from this link's own /diagram route.
// Scripts only: no same-origin access, no navigation, no forms.
// The heading is the caller's `<summary>` when the section sits in a closed row; `title` is only for a standalone section.
export function System({ title, story, counts, token }: { title?: string; story: StoryContent; counts: PublicBundle; token: string }) {
  const numbers: [string, number][] = [
    ["postings found", counts.jobs_found],
    ["scored with reasons", counts.scored],
    ["chosen by a human", counts.pursued],
    ["submitted by the agent", 0],
  ];
  return (
    <section className="system" data-testid="system">
      {title && <h2>{title}</h2>}
      <iframe
        className="diagram-frame"
        data-testid="diagram"
        src={`/c/${token}/diagram`}
        title={diagram.title}
        sandbox="allow-scripts"
        allow="fullscreen"
        allowFullScreen
        loading="lazy"
      />
      <ol className="sr-only" data-testid="diagram-steps">
        {diagram.nodes.map((node) => (
          <li key={node.id}><strong>{node.label}:</strong> {node.detail}</li>
        ))}
      </ol>
      <ul className="numbers" role="list">
        {numbers.map(([label, value]) => (
          <li key={label}>
            <strong>{value}</strong>
            <span>{label}</span>
          </li>
        ))}
      </ul>
      <ul className="rules" role="list">
        {story.rules.map((rule) => <li key={rule}>{rule}</li>)}
      </ul>
    </section>
  );
}
