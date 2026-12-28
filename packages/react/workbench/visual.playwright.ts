// Not named *.spec.ts, because `bun test` would run it.
import { defineVisualTests } from "ui-visual/runner";
import { workbenchPages } from "./registry.ts";

defineVisualTests({ pages: workbenchPages.map(({ path }) => path) });
