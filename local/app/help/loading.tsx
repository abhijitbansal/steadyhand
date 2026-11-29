import { Page } from "@local/components/Shell";

/** The free checks can take up to 20 seconds on a slow network, and this page is where `/jf-help` sends a new user. */
export default function HelpLoading() {
  return (
    <Page title="Help" byline="What is missing on this machine, how to get going, and what every command does.">
      <p role="status">Running the checks. This can take a few seconds.</p>
    </Page>
  );
}
