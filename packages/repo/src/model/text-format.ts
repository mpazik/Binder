import { type DataTypeDef, dataTypeDefsToOptions } from "./data-type.ts";
import type { FieldDef } from "./schema.ts";

export type MultiValueDelimiter =
  "comma" | "newline" | "blankline" | "header" | "hrule";

export type TextFormatValidatorContext = {
  allowMultiple?: boolean;
  sectionDepth?: number;
};

export type TextFormatValidator = (
  value: string,
  context: TextFormatValidatorContext,
) => string | undefined;

export type TextChangeType = "set" | "diff";

export type TextFormatDef = DataTypeDef & {
  validate: TextFormatValidator;
  isMultiline?: boolean;
  delimiter?: MultiValueDelimiter;
  changeType?: TextChangeType;
};

export type TextFormatDefs = Record<string, TextFormatDef>;

export const createPatternValidator =
  (pattern: RegExp, errorMessage: string): TextFormatValidator =>
  (value, _context) =>
    pattern.test(value) ? undefined : errorMessage;

export const IDENTIFIER_FORMAT_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;

// A CommonMark thematic break: three or more -, * or _, optionally spaced.
const HORIZONTAL_RULE_PATTERN = /^ {0,3}([-*_])(?:[ \t]*\1){2,}\s*$/;

// A fence can directly follow list markers, as in "- ```js".
const FENCE_START_PATTERN =
  /^( {0,3}(?:(?:[-*+]|\d{1,9}[.)]) +)*)(`{3,}(?!.*`)|~{3,})/;

const LIST_ITEM_PATTERN = /^ {0,3}(?:[-*+]|\d{1,9}[.)]) /;

type MarkdownLine = { text: string; isCode: boolean };

const isIndentedLess = (line: string, indent: number): boolean =>
  line.trim() !== "" && line.search(/\S/) < indent;

const isInListItem = (
  lines: string[],
  index: number,
  indent: number,
): boolean =>
  LIST_ITEM_PATTERN.test(
    lines.slice(0, index).findLast((line) => isIndentedLess(line, indent)) ??
      "",
  );

/**
 * A list item ends at the first line that is indented less than its content, and
 * a fence inside it ends there too. True when that happens before the closing
 * fence.
 */
const isCutByListItem = (
  lines: string[],
  index: number,
  prefix: string,
  closing: RegExp,
): boolean => {
  const indent = prefix.length;
  if (prefix.trim() === "" && !isInListItem(lines, index, indent)) return false;
  const end = lines
    .slice(index + 1)
    .find((line) => isIndentedLess(line, indent) || closing.test(line));
  return end === undefined || isIndentedLess(end, indent);
};

/**
 * Split Markdown into lines and mark the lines of fenced code blocks, so that
 * structural checks and splits only inspect prose. An unclosed fence reaches to
 * the end of the text, but in a list item it does not count as a fence.
 */
const toMarkdownLines = (value: string): MarkdownLine[] => {
  let closingFence: RegExp | undefined;
  return value.split("\n").map((text, index, lines) => {
    if (closingFence) {
      if (closingFence.test(text)) closingFence = undefined;
      return { text, isCode: true };
    }
    const [, prefix, fence] = text.match(FENCE_START_PATTERN) ?? [];
    if (prefix === undefined || fence === undefined)
      return { text, isCode: false };
    const closing = new RegExp(
      `^ {0,${prefix.length + 3}}${fence[0]}{${fence.length},}\\s*$`,
    );
    const isFence = !isCutByListItem(lines, index, prefix, closing);
    if (isFence) closingFence = closing;
    return { text, isCode: isFence };
  });
};

const hasProseLine = (value: string, pattern: RegExp): boolean =>
  toMarkdownLines(value).some(
    ({ text, isCode }) => !isCode && pattern.test(text),
  );

const containsMarkdownHeader = (value: string): boolean =>
  hasProseLine(value, /^#{1,6}(?:\s|$)/);

const containsHorizontalRule = (value: string): boolean =>
  hasProseLine(value, HORIZONTAL_RULE_PATTERN);

/**
 * Check if value contains any markdown header at or above (shallower than) the given depth.
 * Depth 1 = `#`, depth 2 = `##`, etc.
 * E.g. `containsHeaderAtOrAboveDepth(value, 2)` returns true if value has `#` or `##` headers.
 */
const containsHeaderAtOrAboveDepth = (value: string, depth: number): boolean =>
  hasProseLine(value, new RegExp(`^#{1,${depth}}(?:\\s|$)`));

export const plaintextFormats = {
  identifier: {
    name: "Identifier",
    description:
      "Programmatic identifier starting with a letter, containing letters, digits, hyphens, and underscores (e.g., my-item_v2)",
    validate: createPatternValidator(
      IDENTIFIER_FORMAT_PATTERN,
      "Value must start with a letter and contain only letters, digits, hyphens, and underscores",
    ),
    delimiter: "comma",
    changeType: "set",
  },
  word: {
    name: "Word",
    description: "Single word without any whitespace characters",
    validate: createPatternValidator(
      /^\S*$/,
      "Value must be a single word without whitespace",
    ),
    delimiter: "comma",
    changeType: "set",
  },
  phrase: {
    name: "Phrase",
    description: "Short text without delimiter punctuation",
    validate: createPatternValidator(
      /^[^,;|\n]*$/,
      "Value must not contain commas, semicolons, pipes, or line breaks",
    ),
    delimiter: "comma",
    changeType: "set",
  },
  line: {
    name: "Line",
    description: "Single line of text that may contain any punctuation",
    validate: createPatternValidator(
      /^[^\n]*$/,
      "Value must be a single line without line breaks",
    ),
    delimiter: "newline",
    changeType: "set",
  },
  paragraph: {
    name: "Paragraph",
    description:
      "Multiple lines of text without blank lines. Multiple values are separated by blank lines.",
    validate: createPatternValidator(
      /^(?!.*\n\n).*$/s,
      "Paragraph items are delimited by blank lines (\\n\\n), so individual values cannot contain them",
    ),
    isMultiline: true,
    delimiter: "blankline",
    changeType: "diff",
  },
  uri: {
    name: "URI",
    description:
      "Uniform Resource Identifier (e.g., https://example.com, file:///path, mailto:user@example.com)",
    validate: createPatternValidator(
      /^[a-zA-Z][a-zA-Z0-9+.-]*:.+$/,
      "Value must be a valid URI with scheme (e.g., https://...)",
    ),
    delimiter: "newline",
    changeType: "set",
  },
  filepath: {
    name: "File Path",
    description:
      "POSIX file path, absolute or relative (e.g., /home/user/file.txt, ./docs/readme.md)",
    validate: createPatternValidator(
      /^[^\0\n]*$/,
      "Value must be a valid POSIX file path",
    ),
    delimiter: "newline",
    changeType: "set",
  },
  semver: {
    name: "Semantic Version",
    description:
      "Semantic versioning format (e.g., 1.2.3, 2.0.0-beta.1+build.123)",
    validate: createPatternValidator(
      /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?(?:\+([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?$/,
      "Value must follow semantic versioning (MAJOR.MINOR.PATCH)",
    ),
    delimiter: "comma",
    changeType: "set",
  },
} as const satisfies TextFormatDefs;

export const richtextFormats = {
  word: {
    name: "Word",
    description: "Single styled word without spaces",
    validate: createPatternValidator(
      /^\S*$/,
      "Value must be a single word without whitespace",
    ),
    delimiter: "comma",
    changeType: "set",
  },
  phrase: {
    name: "Phrase",
    description: "Short text with formatting but without delimiter punctuation",
    validate: createPatternValidator(
      /^[^,;|\n]*$/,
      "Value must not contain commas, semicolons, pipes, or line breaks",
    ),
    delimiter: "comma",
    changeType: "set",
  },
  line: {
    name: "Line",
    description:
      "Single line that may contain inline formatting but no line breaks",
    validate: createPatternValidator(
      /^[^\n]*$/,
      "Value must be a single line without line breaks",
    ),
    delimiter: "newline",
    changeType: "set",
  },
  block: {
    name: "Block",
    description:
      "Single content block such as a paragraph, list, or code block. No headers, blank lines, or horizontal rules allowed.",
    validate: (value) => {
      if (/\n\n/.test(value))
        return "Block items are delimited by blank lines (\\n\\n), so individual values cannot contain them";
      if (containsMarkdownHeader(value)) return "Block cannot contain headers";
      if (containsHorizontalRule(value))
        return "Block cannot contain horizontal rules (---)";
      return undefined;
    },
    isMultiline: true,
    delimiter: "blankline",
    changeType: "diff",
  },
  section: {
    name: "Section",
    description:
      "Content section within a heading hierarchy. Requires sectionDepth to specify the heading level this section lives under. Only headers deeper than sectionDepth are allowed.",
    validate: (value, context) => {
      if (containsHorizontalRule(value))
        return "Section cannot contain horizontal rules (---) — they are reserved as delimiters in part fields";
      if (context.sectionDepth === undefined)
        return "Section format requires sectionDepth to be set on the field definition";
      if (containsHeaderAtOrAboveDepth(value, context.sectionDepth))
        return `Content must use headings below depth ${context.sectionDepth} (use ${"#".repeat(context.sectionDepth + 1)} or deeper) — the field itself renders as a ${"#".repeat(context.sectionDepth)} heading`;
      return undefined;
    },
    isMultiline: true,
    delimiter: "header",
    changeType: "diff",
  },
  part: {
    name: "Part",
    description:
      "Part of a document, with headers at any level but no horizontal rules. Horizontal rules (---) separate multiple values.",
    validate: (value) => {
      if (containsHorizontalRule(value))
        return "Parts are delimited by horizontal rules (---), so individual values cannot contain them";
      return undefined;
    },
    isMultiline: true,
    delimiter: "hrule",
    changeType: "diff",
  },
  document: {
    name: "Document",
    description:
      "Complete Markdown document, including headers and horizontal rules. Multiple values have no text delimiter and need an array.",
    validate: () => undefined,
    isMultiline: true,
    changeType: "diff",
  },
} as const satisfies TextFormatDefs;

export type PlaintextFormat = keyof typeof plaintextFormats;
export type RichtextFormat = keyof typeof richtextFormats;

export const DEFAULT_PLAINTEXT_FORMAT: PlaintextFormat = "line";
export const DEFAULT_RICHTEXT_FORMAT: RichtextFormat = "block";

export const getPlaintextFormat = (
  format: PlaintextFormat | undefined,
): TextFormatDef => plaintextFormats[format ?? DEFAULT_PLAINTEXT_FORMAT];

export const getRichtextFormat = (
  format: RichtextFormat | undefined,
): TextFormatDef => richtextFormats[format ?? DEFAULT_RICHTEXT_FORMAT];

export const plaintextFormatOptions = dataTypeDefsToOptions(plaintextFormats);
export const richtextFormatOptions = dataTypeDefsToOptions(richtextFormats);

export const getMultiValueDelimiter = (
  fieldDef: FieldDef,
): MultiValueDelimiter | undefined => {
  if (fieldDef.dataType === "plaintext")
    return getPlaintextFormat(fieldDef.plaintextFormat).delimiter;
  if (fieldDef.dataType === "richtext")
    return getRichtextFormat(fieldDef.richtextFormat).delimiter;
  return "comma";
};

export const getDelimiterString = (delimiter: MultiValueDelimiter): string => {
  switch (delimiter) {
    case "comma":
      return ", ";
    case "newline":
      return "\n";
    case "blankline":
    case "header":
      return "\n\n";
    case "hrule":
      return "\n\n---\n\n";
  }
};

/**
 * Split text by markdown headers. When `depth` is specified, only headers at
 * exactly that depth act as delimiters (deeper headers are content within a value).
 * When `depth` is undefined, any header acts as a delimiter (original behavior).
 */
const splitByHeader = (value: string, depth?: number): string[] => {
  const headerPattern = depth
    ? new RegExp(`^#{${depth}}(?!#)\\s`)
    : /^#{1,6}\s/;
  const sections: string[] = [];
  let currentSection: string[] = [];

  for (const { text, isCode } of toMarkdownLines(value)) {
    if (!isCode && headerPattern.test(text) && currentSection.length > 0) {
      sections.push(currentSection.join("\n").trim());
      currentSection = [text];
    } else {
      currentSection.push(text);
    }
  }

  if (currentSection.length > 0) {
    const trimmed = currentSection.join("\n").trim();
    if (trimmed) sections.push(trimmed);
  }

  return sections;
};

/**
 * A rule inside a list item stays in its part. Validation then refuses the part,
 * which is safer than a split in the middle of a list.
 */
const splitByHorizontalRule = (value: string): string[] => {
  const lines = value.split("\n");
  const parts: string[][] = [[]];
  for (const [index, { text, isCode }] of toMarkdownLines(value).entries()) {
    const isDelimiter =
      !isCode &&
      HORIZONTAL_RULE_PATTERN.test(text) &&
      !isInListItem(lines, index, text.search(/\S/));
    if (isDelimiter) parts.push([]);
    else parts.at(-1)!.push(text);
  }
  return parts.map((lines) => lines.join("\n").trim());
};

/**
 * Split a string by the given delimiter. When delimiter is "header" and
 * `sectionDepth` is provided, splits only on headers at depth `sectionDepth + 1`
 * (one level below the parent section).
 */
export const splitByDelimiter = (
  value: string,
  delimiter: MultiValueDelimiter,
  sectionDepth?: number,
): string[] => {
  switch (delimiter) {
    case "comma":
      return value.split(",").map((item) => item.trim());
    case "newline":
      return value.split("\n").map((item) => item.trim());
    case "blankline":
      return value.split(/\n\n+/).map((item) => item.trim());
    case "header":
      return splitByHeader(
        value,
        sectionDepth !== undefined ? sectionDepth + 1 : undefined,
      );
    case "hrule":
      return splitByHorizontalRule(value);
  }
};

export const isMultilineFormat = (fieldDef: FieldDef): boolean => {
  if (fieldDef.dataType === "plaintext")
    return getPlaintextFormat(fieldDef.plaintextFormat).isMultiline ?? false;
  if (fieldDef.dataType === "richtext")
    return getRichtextFormat(fieldDef.richtextFormat).isMultiline ?? false;
  return false;
};

/**
 * Resolve the effective change encoding for a text field:
 * field-level `changeType` overrides the format default.
 * Non-text fields always use `"set"`.
 */
export const getTextChangeType = (fieldDef: FieldDef): TextChangeType => {
  if (fieldDef.changeType) return fieldDef.changeType;
  if (fieldDef.dataType === "plaintext")
    return getPlaintextFormat(fieldDef.plaintextFormat).changeType ?? "set";
  if (fieldDef.dataType === "richtext")
    return getRichtextFormat(fieldDef.richtextFormat).changeType ?? "set";
  return "set";
};
