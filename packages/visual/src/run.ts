// Contract between the visual CLI and the test runner.

/** Environment variables the CLI sets for a run. */
export const runEnvironment = {
  filter: "VISUAL_FILTER",
  variants: "VISUAL_VARIANTS",
  out: "VISUAL_OUT",
} as const;

/** Annotation type under which each page test reports the case IDs on its page. */
export const casesAnnotation = "visual-cases";
