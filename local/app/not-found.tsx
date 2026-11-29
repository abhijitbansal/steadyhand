import Link from "next/link";
import { Page } from "@local/components/Shell";

export default function NotFound() {
  return (
    <Page title="Not found">
      <p>There is nothing at this address. <Link href="/">Back to mission control</Link>.</p>
    </Page>
  );
}
