// react-dom ships no types and @types/react-dom is not a dependency; the view tests only need this one function.
declare module "react-dom/server" {
  export function renderToStaticMarkup(element: import("react").ReactNode): string;
}
