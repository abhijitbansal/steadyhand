import { isValidElement, type ReactElement, type ReactNode } from "react";

type AnyElement = ReactElement<Record<string, unknown>>;

/**
 * Every element in a React node tree that passes `test`, looking through children but not into function components.
 * Lets a test call a component that uses no hooks as a plain function and reach a handler (`onClick`, `onSubmit`) without a
 * DOM, so the node-only test environment can drive the interaction paths.
 */
export function findAll(node: ReactNode, test: (element: AnyElement) => boolean): AnyElement[] {
  if (Array.isArray(node)) return node.flatMap((child) => findAll(child, test));
  if (!isValidElement(node)) return [];
  const element = node as AnyElement;
  return [...(test(element) ? [element] : []), ...findAll(element.props.children as ReactNode, test)];
}

export function findOne(node: ReactNode, test: (element: AnyElement) => boolean): AnyElement {
  const found = findAll(node, test);
  if (found.length !== 1) throw new Error(`expected exactly one element, found ${found.length}`);
  return found[0];
}

/**
 * A stand-in for a submit event whose form holds `fields` (looked up by name, like `form.elements.namedItem`) and whose
 * pressed button carries `submitter` as its value (none when omitted). `prevented.count` is how often the page's own submit was stopped.
 */
export function fieldsSubmit(fields: Record<string, string>, submitter?: string) {
  const prevented = { count: 0 };
  const event = {
    preventDefault: () => { prevented.count += 1; },
    currentTarget: { elements: { namedItem: (name: string) => (Object.hasOwn(fields, name) ? { value: fields[name] } : null) } },
    nativeEvent: { submitter: submitter === undefined ? null : { value: submitter } },
  };
  return { event, prevented };
}

/** A stand-in for a submit event whose form has one `status` field holding `value`. */
export function statusSubmit(value: string) {
  const preventDefault = () => { prevented.count += 1; };
  const prevented = { count: 0 };
  const event = { preventDefault, currentTarget: { elements: { namedItem: (name: string) => (name === "status" ? { value } : null) } } };
  return { event, prevented };
}
