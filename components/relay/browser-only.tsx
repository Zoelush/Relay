"use client";
import { useSyncExternalStore, type ComponentType } from "react";
/**
 * A page that reads the browser as it draws (its address, its storage). The host draws pages on the
 * server first, where there's no browser and it would fail with a 500 (hosting H1), so this one is drawn
 * once it's in the browser.
 */
const never = () => () => undefined;
export function browserOnly(Page: ComponentType) {
  return function BrowserOnly() {
    const here = useSyncExternalStore(never, () => true, () => false);
    return here ? <Page /> : null;
  };
}
