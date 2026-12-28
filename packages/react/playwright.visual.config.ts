import { visualConfig } from "ui-visual/config";

export default visualConfig({
  root: import.meta.dirname,
  spec: "workbench/visual.playwright.ts",
  name: "binder-react",
  port: 47120,
  // The lock would prevent captures while `bun run dev` is running.
  command:
    "node ../../node_modules/vite/bin/vite.js --host 127.0.0.1 --port 47120 --strictPort --bypass-lock",
});
