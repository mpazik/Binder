import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type PlaywrightTestConfig } from "@playwright/test";
import { serverEnvironment } from "./vite.ts";

export interface VisualOptions {
  /** Directory of the Playwright configuration file, usually `import.meta.dirname`. */
  root: string;
  /** Test file that calls `defineVisualTests`, relative to `root`. */
  spec: string;
  /** Workbench name the shared server reports; the CLI refuses a server with another name. */
  name: string;
  /** Port of the shared visual server, separate from the ordinary development port. */
  port: number;
  /** Command that starts the development server on `port`. */
  command: string;
  locale?: string;
}

/** Settings the CLI reads from the configuration file. */
export interface VisualMetadata {
  name: string;
  url: string;
  command: string;
  /** Committed screenshots of every case. */
  snapshots: string;
  /** Mobile and dark screenshots, which are not committed. */
  previews: string;
  /** Server log and Playwright run output, which are not committed. */
  logs: string;
  log: string;
}

export const desktop = { width: 1440, height: 900 };
export const mobile = { width: 390, height: 844 };

export function visualConfig(options: VisualOptions): PlaywrightTestConfig {
  const spec = resolve(options.root, options.spec);
  const snapshots = join(options.root, "snapshots");
  const logs = join(snapshots, "logs");
  const url = `http://127.0.0.1:${options.port}`;
  const visual: VisualMetadata = {
    name: options.name,
    url,
    command: options.command,
    snapshots,
    previews: join(snapshots, "previews"),
    logs,
    log: join(logs, "server.log"),
  };
  return defineConfig({
    testDir: dirname(spec),
    testMatch: basename(spec),
    outputDir: join(logs, "playwright"),
    snapshotPathTemplate: join(snapshots, "{arg}{ext}"),
    // Rewrite a snapshot only when it differs visually, so rendering noise does not change files.
    updateSnapshots: "changed",
    fullyParallel: true,
    reporter: [
      ["line"],
      [fileURLToPath(new URL("reporter.ts", import.meta.url)), { visual }],
    ],
    metadata: { visual },
    // The CLI normally starts the shared server; this covers direct `playwright test` runs.
    webServer: {
      command: options.command,
      url: `${url}/ui`,
      reuseExistingServer: true,
      env: { [serverEnvironment]: options.name },
    },
    expect: {
      // The default threshold hides faint changes, such as a light grey
      // highlight on white. This one still accepts a colour step of noise.
      toHaveScreenshot: {
        animations: "disabled",
        caret: "hide",
        scale: "css",
        threshold: 0.01,
      },
    },
    use: {
      baseURL: url,
      viewport: desktop,
      deviceScaleFactor: 1,
      colorScheme: "light",
      locale: options.locale ?? "en-GB",
      timezoneId: "UTC",
      reducedMotion: "reduce",
    },
  });
}
