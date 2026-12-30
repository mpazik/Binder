---
key: text-format
name: Text Format
tags: [ data-model ]
status: active
description: Structural constraints on text field values that control what content is valid and how values are delimited. Tighter formats enable wider reuse in views and sync.
alternativeNames: [ format, field format ]
sourceFiles: [ packages/repo/src/model/text-format.ts ]
---

# Text Format

## Details

### Overview

A field's format determines what content is valid and how multiple values are separated. The tighter the format, the more places a field can be reused: a `line` field can appear as a list item, an inline label, or a heading. A `document` field can only appear as a full page. This tradeoff between flexibility and reuse is central to view design and bidirectional sync.

Formats form a hierarchy from most constrained (identifier/word) to least constrained (document). Full reference is generated from source; below is a summary.

### Plaintext Formats

Plaintext formats are for unformatted text without markdown:
- **identifier**: Programmatic identifier starting with a letter, containing letters, digits, hyphens, and underscores like `my-item_v2`. Delimiter: comma
- **word**: Single word without whitespace. Delimiter: comma
- **phrase**: Short text without delimiter punctuation (no commas, semicolons, pipes, or line breaks). Delimiter: comma
- **line**: Single line of text, any punctuation allowed. Delimiter: newline
- **paragraph**: Multiple lines without blank lines. Delimiter: blank line
- **uri**: Valid URI with scheme like `https://example.com`. Delimiter: newline
- **filepath**: POSIX file path, absolute or relative. Delimiter: newline
- **semver**: Semantic versioning format like `1.2.3`. Delimiter: comma

### Richtext Formats

Richtext formats are for markdown-formatted content:
- **word**: Single styled word without spaces. Delimiter: comma
- **phrase**: Short text with formatting, no delimiter punctuation. Delimiter: comma
- **line**: Single line with inline formatting, no line breaks. Delimiter: newline
- **block**: Single content block (paragraph, list, or code block). No headers, blank lines, or horizontal rules. Delimiter: blank line
- **section**: Content section within a heading hierarchy. Requires `sectionDepth` to specify the heading level. Only headers deeper than `sectionDepth` are allowed. No horizontal rules. Delimiter: header
- **part**: Part of a document, with headers at any level. No horizontal rules. Delimiter: horizontal rule (`---`)
- **document**: Complete Markdown document, including headers and horizontal rules. No delimiter

### Multi-value Delimiters

Fields with `allowMultiple: true` store arrays of values. Each value follows the field's format constraints, and values are separated by format-specific delimiters:

| Format                           | Delimiter                  |
| -------------------------------- | -------------------------- |
| identifier, word, phrase, semver | comma                      |
| line, uri, filepath              | newline                    |
| paragraph, block                 | blank line                 |
| section                          | header at sectionDepth + 1 |
| part                             | horizontal rule (`---`)    |
| document                         | none, needs an array       |

A `document` value can contain every possible delimiter, so Binder does not split text into several documents. Provide an array: `["First", "Second"]` in a CLI patch, or a list in YAML and JSON. Text for such a field fails with `array-required` or a validation error. Markdown views cannot show several documents.

### Section Depth

The `sectionDepth` parameter on section-format fields controls which headers are allowed in content. A `sectionDepth` of 2 means the content lives under an `##` heading, so only `###` and deeper headers are permitted. This ensures rendered content doesn't break the document's heading hierarchy.

### Validation

Validation and the splitting of text into values ignore fenced code blocks, so a code example can contain headers and horizontal rules.

A horizontal rule is a thematic break as CommonMark defines it: `---`, `***`, `___`, and variants with spaces such as `- - -`. `block`, `section` and `part` refuse all of them, and all of them separate parts. A rendered file always contains `---`.

### Rendering in Views

A field's format and `allowMultiple` setting constrain which view slot positions can render it. See [view.md](view.md) for slot positions and the format/slot compatibility table.
