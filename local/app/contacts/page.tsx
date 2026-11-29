import { Contacts } from "@/components/mc/Contacts";
import { Page } from "@local/components/Shell";
import { getData } from "@local/lib/data";
import { explain } from "@local/lib/explainers";

export const dynamic = "force-dynamic";

export default async function ContactsPage() {
  const { contacts } = await getData();
  return (
    <Page title="Contacts" info={explain("contacts")} byline={`${contacts.length} on file`}>
      <Contacts contacts={contacts} />
    </Page>
  );
}
