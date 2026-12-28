import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();

// Testing Library reads the document when it loads. Static imports would load
// it before the document exists.
export const { cleanup, render, screen, within } =
  await import("@testing-library/react");
export const { userEvent } = await import("@testing-library/user-event");

/** Call in `afterAll`, because `bun test` shares one global scope. */
export const unregisterDom = (): Promise<void> =>
  GlobalRegistrator.unregister();
