#!/usr/bin/env node
// Captures the cases of a UI workbench into the snapshots directory.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import type { PlaywrightTestConfig } from "@playwright/test";
import { caseId } from "./case.ts";
import type { VisualMetadata } from "./config.ts";
import { snapshotFiles } from "./reporter.ts";
import { runEnvironment } from "./run.ts";
import { ensureServer, stopServer } from "./server.ts";

const help = `Usage: ui-visual <command> [filter] [options]

Commands:
  capture [filter]  Capture the desktop light view of workbench cases into the snapshots
                    directory and list the changed, new, and deleted snapshots. Without a
                    filter, also delete snapshots of cases that no longer exist. Mobile and
                    dark variants go to snapshots/previews.
  stop              Stop the shared visual server.

A filter is a case ID prefix: "components", "components/forms",
or "components/forms/inputs-and-labels". A workbench path such as /ui/components/forms also works.

Options:
  --mobile          Capture mobile screenshots of every selected case, not only cases with that variant
  --dark            Capture dark screenshots of every selected case, not only cases with that variant
  --out <dir>       Write all screenshots to this directory; leaves the snapshots unchanged
  --headed          Show the browser window
  --config <file>   Playwright configuration (default: playwright.visual.config.ts)
  -h, --help        Show this help`;

function pngFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, encoding: "utf8" }).filter(
    (file) => file.endsWith(".png"),
  );
}

/** Content hash of each committed snapshot, to list what a capture changed. */
function contents(visual: VisualMetadata): Map<string, string> {
  return new Map(
    snapshotFiles(visual).map((file) => [
      file,
      createHash("sha1")
        .update(readFileSync(join(visual.snapshots, file)))
        .digest("hex"),
    ]),
  );
}

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      mobile: { type: "boolean" },
      dark: { type: "boolean" },
      out: { type: "string" },
      headed: { type: "boolean" },
      config: { type: "string", default: "playwright.visual.config.ts" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, rawFilter, ...rest] = positionals;
  if (values.help || !command) {
    console.log(help);
    return values.help ? 0 : 2;
  }
  const commands = ["capture", "stop"];
  if (!commands.includes(command) || rest.length > 0) {
    console.error(`Invalid arguments: ${positionals.join(" ")}\n\n${help}`);
    return 2;
  }
  if (
    command === "stop" &&
    (values.mobile || values.dark || values.out || rawFilter)
  ) {
    console.error("--mobile, --dark, and --out apply only to capture.");
    return 2;
  }

  const configPath = resolve(values.config);
  const root = dirname(configPath);
  const config = (await import(pathToFileURL(configPath).href)) as {
    default: PlaywrightTestConfig;
  };
  const visual = config.default.metadata?.visual as VisualMetadata | undefined;
  if (!visual) throw new Error(`${configPath} does not use visualConfig().`);
  const playwright = createRequire(configPath).resolve("@playwright/test/cli");

  if (command === "stop") {
    console.error(
      (await stopServer(visual))
        ? "Stopped the visual server."
        : "No visual server is running.",
    );
    return 0;
  }
  const filter = caseId(rawFilter ?? "").replace(/^\//, "");
  // Package scripts run in the application directory; resolve against the caller's directory.
  const out = values.out
    ? resolve(
        process.env.INIT_CWD ?? process.env.PWD ?? process.cwd(),
        values.out,
      )
    : undefined;
  if (!out) rmSync(visual.previews, { recursive: true, force: true });
  const before = out ? new Map<string, string>() : contents(visual);

  if (await ensureServer(visual, root)) {
    console.error(
      `Started the visual server at ${visual.url}. It stops after 15 idle minutes.`,
    );
  }
  const result = spawnSync(
    process.execPath,
    [
      playwright,
      "test",
      "--config",
      configPath,
      ...(values.headed ? ["--headed"] : []),
    ],
    {
      cwd: root,
      stdio: "inherit",
      env: {
        ...process.env,
        [runEnvironment.filter]: filter,
        [runEnvironment.variants]: [
          values.mobile && "mobile",
          values.dark && "dark",
        ]
          .filter(Boolean)
          .join(","),
        ...(out ? { [runEnvironment.out]: out } : {}),
      },
    },
  );
  const status = result.status ?? 1;

  if (out) {
    for (const file of pngFiles(out).toSorted()) console.log(join(out, file));
    return status;
  }
  // The reporter deletes snapshots of removed cases after an unfiltered run.
  const after = contents(visual);
  const deleted = [...before.keys()].filter((file) => !after.has(file));
  const sections: [string, string[]][] = [
    [
      "Changed",
      [...after]
        .filter(([file, hash]) => before.has(file) && before.get(file) !== hash)
        .map(([file]) => file),
    ],
    ["New", [...after.keys()].filter((file) => !before.has(file))],
    ["Deleted", deleted],
  ];
  for (const [title, files] of sections) {
    if (files.length === 0) continue;
    console.log(`${title}:`);
    for (const file of files.toSorted()) console.log(`  ${file}`);
  }
  // Paths relative to the caller's directory; realpath resolves symlinks such as /tmp on macOS.
  const caller = realpathSync(process.env.PWD ?? root);
  const snapshots = relative(caller, visual.snapshots) || ".";
  if (sections.every(([, files]) => files.length === 0))
    console.log("No snapshot changes.");
  else console.log(`Review: git status -- ${snapshots}`);
  const variants = pngFiles(visual.previews).length;
  if (variants > 0) {
    console.log(
      `Mobile and dark previews: ${variants} ${variants === 1 ? "screenshot" : "screenshots"} in ${relative(caller, visual.previews)}`,
    );
  }
  return status;
}

main().then(
  (status) => (process.exitCode = status),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  },
);
