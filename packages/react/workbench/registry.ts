// Workbench pages, shared by the /ui sidebar and the visual review runner.
// Keep this module free of React and asset imports; Playwright loads it in Node.

export const workbenchPages = [
  { title: "Text", path: "/ui/fields/text" },
  { title: "Numbers", path: "/ui/fields/numbers" },
  { title: "Dates", path: "/ui/fields/dates" },
  { title: "Choices", path: "/ui/fields/choices" },
  { title: "Relations", path: "/ui/fields/relations" },
  { title: "Structured", path: "/ui/fields/structured" },
  { title: "Several values", path: "/ui/fields/several-values" },
  { title: "Custom editors", path: "/ui/fields/custom-editors" },
  { title: "Fieldset", path: "/ui/records/fieldset" },
  { title: "Transaction", path: "/ui/records/transaction" },
] as const;

export type WorkbenchPath = (typeof workbenchPages)[number]["path"];
