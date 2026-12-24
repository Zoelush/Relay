import { createElement, type ReactNode } from "react";
import type { Art } from "./launcher";

/** The launcher's nodes (lib/launcher.ts) as React elements, for Settings and the messenger's header. */
export const drawn = (
  [tag, { class: className, ...attributes }, ...children]: Art,
  key?: number,
): ReactNode =>
  createElement(tag, { ...attributes, className, key }, ...children.map(drawn));
