// Case naming and markers. Browser-safe: workbench components and the Node runner both import it.

export const caseAttribute = "data-visual-case";
export const variantsAttribute = "data-visual-variants";

/** Preview captures a case can opt into. Every case also gets the committed desktop light capture. */
export type Variant = "mobile" | "dark" | "mobile-dark";

export interface CaseOptions {
  mobile?: boolean;
  dark?: boolean;
}

export type CaseMarker = Record<
  typeof caseAttribute | typeof variantsAttribute,
  string | undefined
>;

export function slug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** `/ui/components/forms` and "Inputs and labels" give `components/forms/inputs-and-labels`. */
export function caseId(pagePath: string, title?: string): string {
  const page = pagePath.replace(/^\/ui\/?/, "").replace(/\/$/, "");
  return title ? [page, slug(title)].filter(Boolean).join("/") : page;
}

export function variantsFor({
  mobile = false,
  dark = false,
}: CaseOptions): Variant[] {
  return [
    ...(mobile ? (["mobile"] as const) : []),
    ...(dark ? (["dark"] as const) : []),
    ...(mobile && dark ? (["mobile-dark"] as const) : []),
  ];
}

export function caseMarker(id: string, options: CaseOptions): CaseMarker {
  const variants = variantsFor(options);
  return {
    [caseAttribute]: id,
    [variantsAttribute]: variants.length > 0 ? variants.join(" ") : undefined,
  };
}

/** Snapshot file name, relative to the snapshots directory. */
export function captureFile(id: string, variant?: Variant): string {
  return `${id}${variant ? `.${variant}` : ""}.png`;
}

/** Case ID of a snapshot file, or undefined when the name does not follow the pattern. */
export function caseIdOfFile(file: string): string | undefined {
  return /^(.+?)(?:\.(?:mobile|dark|mobile-dark))?\.png$/.exec(file)?.[1];
}

/** True when the filter selects the ID: equal to it or one of its parent paths. */
export function matchesFilter(id: string, filter: string): boolean {
  return filter === "" || id === filter || id.startsWith(`${filter}/`);
}
