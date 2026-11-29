import type { Contact } from "@/lib/types";

export function Contacts({ contacts }: { contacts: Contact[] }) {
  if (contacts.length === 0) return <p className="muted">No contacts.</p>;
  return (
    <div className="table-wrap">
      <table className="stack">
        <thead>
          <tr><th>Name</th><th>Kind</th><th>Company</th><th>Channel</th><th>Email</th><th>Last touch</th><th>Next action</th></tr>
        </thead>
        <tbody>
          {contacts.map((c) => (
            <tr key={c.slug}>
              <td data-label="Name">{c.name}</td>
              <td data-label="Kind">{c.kind}</td>
              <td data-label="Company">{c.company ?? "–"}</td>
              <td data-label="Channel">{c.channel ?? "–"}</td>
              <td data-label="Email">{c.email ?? "–"}</td>
              <td data-label="Last touch">{c.last_touch ?? "–"}</td>
              <td data-label="Next action">{c.next_action ?? "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
