import type { ReactElement } from "react";

const createIcon = (path: string) => (): ReactElement => (
  <svg
    aria-hidden="true"
    viewBox="0 0 16 16"
    width="14"
    height="14"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d={path} />
  </svg>
);

export const RemoveIcon = createIcon("M4.5 4.5l7 7M11.5 4.5l-7 7");
export const UndoIcon = createIcon(
  "M6 3.5 3 6.5l3 3M3 6.5h6.5a3 3 0 0 1 0 6H7",
);
export const UpIcon = createIcon("M4 10l4-4 4 4");
export const DownIcon = createIcon("M4 6l4 4 4-4");
export const AddIcon = createIcon("M8 3.5v9M3.5 8h9");
export const ArrowIcon = createIcon("M3 8h10M9.5 4.5 13 8l-3.5 3.5");
export const OpenIcon = createIcon("M5 11l6-6M6 5h5v5");
