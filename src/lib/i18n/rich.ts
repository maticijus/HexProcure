import { createElement, Fragment, type ReactNode } from "react";
import { t, type MessageKey } from "./index";

/** Like t(), but each {slot} becomes a React node (for markup inside one sentence). */
export function tRich(key: MessageKey, slots: Record<string, ReactNode>): ReactNode[] {
  const echo = Object.fromEntries(Object.keys(slots).map((k) => [k, `{${k}}`]));
  const text = (t as (k: MessageKey, vars: Record<string, string>) => string)(key, echo);
  return text.split(/(\{\w+\})/).map((part, i) => {
    const slot = part.match(/^\{(\w+)\}$/)?.[1];
    return createElement(Fragment, { key: i }, slot && slot in slots ? slots[slot] : part);
  });
}
