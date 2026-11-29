// The package ships no types and @types/react-dom is not a dependency; component tests only need this one function.
declare module "react-dom/server" {
  import type { ReactNode } from "react";
  export function renderToStaticMarkup(node: ReactNode): string;
}
