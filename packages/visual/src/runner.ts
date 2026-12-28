import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  captureFile,
  caseAttribute,
  caseId,
  matchesFilter,
  variantsAttribute,
  variantsFor,
  type Variant,
} from "./case.ts";
import { desktop, mobile, type VisualMetadata } from "./config.ts";
import { casesAnnotation, runEnvironment } from "./run.ts";

export interface VisualTestOptions {
  /** Workbench page paths, such as `/ui/components/forms`. */
  pages: readonly string[];
  /** Fixed page time, so rendered dates do not change between runs. */
  clock?: Date;
}

interface FoundCase {
  id: string;
  variants: string[];
}

const passes: {
  variant?: Variant;
  viewport: typeof desktop;
  colorScheme: "light" | "dark";
}[] = [
  { viewport: desktop, colorScheme: "light" },
  { variant: "mobile", viewport: mobile, colorScheme: "light" },
  { variant: "dark", viewport: desktop, colorScheme: "dark" },
  { variant: "mobile-dark", viewport: mobile, colorScheme: "dark" },
];
const screenshotOptions = {
  animations: "disabled",
  caret: "hide",
  scale: "css",
} as const;

/**
 * Page area of a case, rounded to whole pixels. Element screenshots enclose fractional bounds,
 * so their size would change when content above moves a case by a fraction of a pixel.
 */
async function caseClip(
  target: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      x: rect.left + scrollX,
      y: rect.top + scrollY,
      width: rect.width,
      height: rect.height,
    };
  });
  return {
    x: Math.round(box.x),
    y: Math.round(box.y),
    width: Math.round(box.width),
    height: Math.round(box.height),
  };
}

/**
 * Rounds each case's height up to whole pixels, in document order. A fractional height change
 * inside one case then moves later cases by whole pixels, which does not change their rendering.
 */
async function snapCases(page: Page): Promise<void> {
  await page.locator(`[${caseAttribute}]`).evaluateAll((elements) => {
    for (const element of elements)
      if (element instanceof HTMLElement) element.style.minHeight = "";
    for (const element of elements) {
      if (!(element instanceof HTMLElement)) continue;
      element.style.minHeight = `${Math.ceil(element.getBoundingClientRect().height)}px`;
    }
  });
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    // Finish transitions before cases are measured; infinite animations stop at capture time.
    for (const animation of document.getAnimations()) {
      if (animation.effect?.getComputedTiming().endTime !== Infinity)
        animation.finish();
    }
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
  });
}

/**
 * Registers one test per workbench page. Each test captures every marked case on its page:
 * the default desktop light view goes to the snapshots directory, mobile and dark variants to
 * the ignored previews directory, and everything to `VISUAL_OUT` when it is set.
 * Adding cases or pages never changes the calling test file.
 */
export function defineVisualTests({
  pages,
  clock = new Date("2026-10-01T12:00:00Z"),
}: VisualTestOptions): void {
  const filter = process.env[runEnvironment.filter] ?? "";
  const extra = (process.env[runEnvironment.variants] ?? "").split(",");
  const out = process.env[runEnvironment.out];
  const selected = pages.filter(
    (path) =>
      matchesFilter(caseId(path), filter) ||
      matchesFilter(filter, caseId(path)),
  );
  if (selected.length === 0) {
    test(`filter ${filter}`, () => {
      throw new Error(`No workbench page matches "${filter}".`);
    });
  }

  for (const path of selected) {
    const pageId = caseId(path);
    test(pageId || "/", async ({ page }) => {
      const info = test.info();
      const visual = info.config.metadata.visual as VisualMetadata;
      await page.clock.setFixedTime(clock);
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await settle(page);
      const found: FoundCase[] = await page
        .locator(`[${caseAttribute}]`)
        .evaluateAll(
          (elements, [idName, variantsName]) =>
            elements.map((element) => ({
              id: element.getAttribute(idName) ?? "",
              variants: (element.getAttribute(variantsName) ?? "")
                .split(" ")
                .filter(Boolean),
            })),
          [caseAttribute, variantsAttribute] as const,
        );
      const ids = found.map(({ id }) => id);
      // The reporter deletes snapshots whose case no page reports.
      info.annotations.push({
        type: casesAnnotation,
        description: JSON.stringify(ids),
      });
      expect
        .soft(
          ids.filter((id, index) => ids.indexOf(id) !== index),
          "duplicate case IDs on this page",
        )
        .toEqual([]);

      const cases = found
        .filter(({ id }) => matchesFilter(id, filter))
        .map(({ id, variants }) => ({
          id,
          variants: variantsFor({
            mobile: variants.includes("mobile") || extra.includes("mobile"),
            dark: variants.includes("dark") || extra.includes("dark"),
          }),
        }));
      for (const { variant, viewport, colorScheme } of passes) {
        const targets = cases.filter(
          ({ variants }) => !variant || variants.includes(variant),
        );
        if (targets.length === 0) continue;
        await page.setViewportSize(viewport);
        await page.emulateMedia({ colorScheme });
        await settle(page);
        await snapCases(page);
        for (const { id } of targets) {
          const file = captureFile(id, variant);
          const target = page.locator(`[${caseAttribute}="${id}"]`);
          const shot = {
            ...screenshotOptions,
            fullPage: true,
            clip: await caseClip(target),
          };
          if (!out && !variant) {
            // Compares with the existing snapshot and rewrites it only when it differs visually.
            await expect
              .soft(page, file)
              .toHaveScreenshot(file.split("/"), shot);
            continue;
          }
          const directory = out ?? visual.previews;
          mkdirSync(dirname(join(directory, file)), { recursive: true });
          await page.screenshot({ ...shot, path: join(directory, file) });
        }
      }
    });
  }
}
