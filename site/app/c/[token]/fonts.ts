import { Familjen_Grotesk, JetBrains_Mono } from "next/font/google";

// Self-hosted by next/font at build time: the page never requests Google at runtime (the bypass e2e asserts this).
export const sans = Familjen_Grotesk({ subsets: ["latin"], variable: "--case-sans", display: "swap" });
export const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--case-mono", display: "swap" });
