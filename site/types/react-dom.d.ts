// react-dom ships no types and @types/react-dom is not a dependency; the info drawer only needs this one function.
declare module "react-dom" {
  export function createPortal(children: import("react").ReactNode, container: Element | DocumentFragment, key?: string | null): import("react").ReactPortal;
}
