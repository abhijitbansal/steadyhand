// The package ships no types and @types/react-dom is not a dependency; the bank page needs flushSync and the shared info drawer needs createPortal.
declare module "react-dom" {
  export function flushSync(callback: () => void): void;
  export function createPortal(children: import("react").ReactNode, container: Element | DocumentFragment, key?: string | null): import("react").ReactPortal;
}
