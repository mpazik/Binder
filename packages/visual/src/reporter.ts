import { existsSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import type {
  FullResult,
  Reporter,
  TestCase,
  TestResult,
} from "@playwright/test/reporter";
import { caseIdOfFile } from "./case.ts";
import type { VisualMetadata } from "./config.ts";
import { casesAnnotation, runEnvironment } from "./run.ts";

/** Committed snapshot files below the snapshots directory, as case-relative paths. */
export function snapshotFiles(visual: VisualMetadata): string[] {
  if (!existsSync(visual.snapshots)) return [];
  const skipped = [visual.previews, visual.logs].map(
    (directory) => directory + sep,
  );
  return readdirSync(visual.snapshots, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".png"))
    .filter(
      (file) =>
        !skipped.some((prefix) =>
          join(visual.snapshots, file).startsWith(prefix),
        ),
    );
}

/**
 * After an unfiltered run in which every page passed, deletes snapshots whose case no page
 * reported, and variant files, which are never committed.
 */
export default class SnapshotCleanup implements Reporter {
  private readonly visual: VisualMetadata;
  private readonly seen = new Set<string>();
  private failed = false;

  constructor({ visual }: { visual: VisualMetadata }) {
    this.visual = visual;
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    if (result.status !== "passed") this.failed = true;
    for (const { type, description } of [
      ...test.annotations,
      ...result.annotations,
    ]) {
      if (type !== casesAnnotation || !description) continue;
      for (const id of JSON.parse(description) as string[]) this.seen.add(id);
    }
  }

  onEnd(result: FullResult): void {
    if (process.env[runEnvironment.filter] || process.env[runEnvironment.out])
      return;
    if (this.failed || result.status !== "passed") return;
    for (const file of snapshotFiles(this.visual)) {
      const name = file.split(sep).join("/");
      const id = caseIdOfFile(name);
      if (id === name.replace(/\.png$/, "") && this.seen.has(id)) continue;
      rmSync(join(this.visual.snapshots, file));
      let directory = dirname(join(this.visual.snapshots, file));
      while (
        directory !== this.visual.snapshots &&
        readdirSync(directory).length === 0
      ) {
        rmSync(directory, { recursive: true });
        directory = dirname(directory);
      }
    }
  }

  printsToStdio(): boolean {
    return false;
  }
}
