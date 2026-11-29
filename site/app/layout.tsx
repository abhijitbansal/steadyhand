import type { Metadata } from "next";
import "./globals.css";
import { titleFor } from "@/lib/contact";
import { displayName } from "@/lib/identity";
import { THEME_INIT } from "@/lib/theme";

export const metadata: Metadata = {
  title: titleFor(displayName),
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
        {children}
      </body>
    </html>
  );
}
