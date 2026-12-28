import { afterAll, afterEach, beforeAll } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const originalGlobals = Object.getOwnPropertyDescriptors(globalThis);
GlobalRegistrator.register();
const domGlobals = Object.getOwnPropertyDescriptors(globalThis);

// Testing Library reads the document when it loads. Static imports would load
// it before the document exists.
export const { cleanup, render, screen, waitFor, within } =
  await import("@testing-library/react");
export const { userEvent } = await import("@testing-library/user-event");

const setGlobals = (descriptors: PropertyDescriptorMap) => {
  for (const key of Object.keys(domGlobals)) {
    const descriptor = descriptors[key];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
};

setGlobals(originalGlobals);

/**
 * Gives a test file the browser globals. `bun test` runs all files in one
 * process, so tests of other packages must not see them.
 */
export const setupDom = (): void => {
  beforeAll(() => setGlobals(domGlobals));
  afterEach(cleanup);
  afterAll(() => setGlobals(originalGlobals));
};
