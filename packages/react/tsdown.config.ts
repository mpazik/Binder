import { defineConfig } from "tsdown";

export default defineConfig({
  entry: "./src/index.ts",
  format: "esm",
  platform: "browser",
  target: "es2023",
  fixedExtension: false,
  tsconfig: "./tsconfig.types.json",
  dts: { typecheck: true },
  // A declaration that TypeScript cannot resolve turns into `any` for the
  // consumer without an error.
  failOnWarn: true,
  // Otherwise the output imports packages that only unused code needs.
  treeshake: { moduleSideEffects: "no-external" },
  deps: {
    neverBundle: true,
    // These packages are not on npm.
    alwaysBundle: [/^@binder\//],
    onlyImport: ["react", "@base-ui/react", "zod"],
  },
});
