import chrome from "@/content/chrome.json";

// One line at the foot of every page. The text lives in site/content/chrome.json so CI guards it like other outbound text.
export function Footer() {
  return (
    <footer className="site-footer" data-testid="site-footer">
      {chrome.footer}
    </footer>
  );
}
