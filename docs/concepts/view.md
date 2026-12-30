---
key: view
name: View
tags: [ rendering ]
status: active
description: Defines how entities are rendered as markdown files and how content is extracted back into structured data. Views use field slot interpolation with pipe-delimited props for filtering and sub-view references. Rendered files support bidirectional sync so editing a file updates the underlying entity.
alternativeNames: [ template, rendered document, snapshot ]
sourceFiles:
  - packages/cli/src/document/view.ts
  - packages/cli/src/document/view-entity.ts
  - packages/cli/src/document/view-compatibility.ts
  - packages/cli/src/document/extraction.ts
relatesTo:
  - navigation
  - query
---

# View

## Details

### Overview

A view defines how entity data becomes a readable file. Views use a field slot syntax — `{fieldName}` — to place entity values into a markdown structure. The rendered output is called a **snapshot**: an ephemeral file regenerated whenever the underlying entity changes.

The key insight is **bidirectional conversion**: snapshots aren't read-only exports. When a user edits a rendered markdown file, the system extracts field values back from the document structure and generates a transaction to update the source entity. This makes files the primary editing interface while entities remain the source of truth.

### Field Slots

Field slots are placeholders in views that get replaced with actual field values.

**Basic syntax**:
- **Standard**: `{fieldName}`
- **Nested**: `{parent.title}`, `{project.status}`
- **With view**: `{tasks|view:task-card}`
- **Escaping**: `{{literal}}` renders as `{literal}`

**Expression syntax**: a path with optional pipe-delimited props:

```
{path|prop1|prop2:value|prop3:"quoted value"}
```

- **Path**: Dot-separated field key, e.g. `fieldName` or `parent.child`
- **Flag**: `{field|highlight}` → `{ highlight: true }`
- **Single value**: `{field|view:task-card}` → `{ view: "task-card" }`
- **Multiple args**: `{field|prop:arg1,arg2}` → `{ prop: ["arg1", "arg2"] }`
- **Quoted value**: `{field|where:"a=1,b=2"}` → `{ where: "a=1,b=2" }`

**Value coercion**: `true`/`false` → boolean, digits → number, quoted strings → unquoted string, everything else → string.

**Nested field access**: Access fields from related entities using dot notation (`{parent.title}`, `{children.summary}`). Maximum depth is 2 levels. Cannot use `{multiRelation.multiValueField}`.

**Code blocks**: Field slots are not processed inside fenced or inline code blocks, avoiding conflicts with languages that use `{...}` syntax.

### Slot Positions

Binder finds the position of a slot from the Markdown around it. The position controls how content is rendered and extracted, and which formats the slot accepts:
- **Phrase**: Text follows the slot on the same line. Example: `{status} since {startDate}`
- **Line**: The slot ends a line or a heading. Example: `Author: {author.name}`
- **Block**: The slot is alone in a paragraph, between other paragraphs.
- **Section**: The slot is alone in a paragraph, and a heading precedes or follows it.
- **Part**: A horizontal rule (`---`) directly precedes or follows the slot. The rule overrides the scope of a heading.
- **Document**: The slot is the only content of the view. The preamble does not count.

### Format and Slot Compatibility

The content of a slot must not contain the boundary that ends the slot. Otherwise Binder cannot read the field back from the file. The format of the field and `allowMultiple` decide which slots fit:

| Format | Phrase | Line | Block | Section | Part | After the last rule | Document |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `word`, `phrase` | yes | yes | yes | yes | yes | yes | yes |
| `line` | - | yes | yes | yes | yes | yes | yes |
| `block` | - | - | yes | yes | yes | yes | yes |
| `block`, several values | - | - | - | yes | yes | yes | yes |
| `section`, one or several values | - | - | - | yes | yes | yes | yes |
| `part` | - | - | - | - | yes | yes | yes |
| `part`, several values | - | - | - | - | - | yes | yes |
| `document` | - | - | - | - | - | yes | yes |
| `document`, several values | - | - | - | - | - | - | - |

"After the last rule" is a part slot with no content below it. A `document` or several parts fit there, because no template rule follows that their own rules could be confused with:

```markdown
# {title}

## Constraints

{constraints}

---

{content}
```

When you read this file back, the first rule after `{constraints}` ends that field. All text after the rule belongs to `{content}`, also when you add another rule under Constraints.

Show several documents in the preamble or in a YAML file.

The result depends only on the view and the field definitions. Empty fields do not make a slot compatible.

A configuration change can make a stored view incompatible, for example when a field changes from `part` to `document`. Binder saves the change. If the navigation uses the view, Binder also shows a warning and removes the files of that view. The records do not change, and the files return when you correct the view or the field. A file with edits that are not synchronized stays, but `docs sync` refuses it until then. Other files continue to work. After you change a view or a field format, run `docs lint`. It reports every incompatible view, also one that the navigation does not use.

### View Formats

Views come in different granularities matching text formats, composable within each other:
- **document**: full page that can contain horizontal rules. It cannot repeat
- **part**: page without horizontal rules. A rule separates repeated records
- **section**: reusable section within a document
- **block**: paragraph-level content block
- **line**: single line, used for list items

The compatibility table also applies to `viewFormat` when a slot shows related records with a view. A multi-value relation counts as several values, also when it has no records or its filter matches none.

A view counts as `document` when its output can contain a horizontal rule, whatever `viewFormat` it declares. This is the case when its template contains `---`, a `document` field, several parts, or a nested view that does. To repeat such a view, remove the rules from its output.

### Relation Fields and Filtering

When rendering related items, specify which view to use with `{tasks|view:task-card}`. If no view is specified, the system picks a default based on the slot position.

The `where:` prop filters multi-value relation fields before rendering:

```markdown
### To do
{milestoneTasks|where:status=pending|view:task-item}

### In progress
{milestoneTasks|where:status=active|view:task-item}

### Completed
{milestoneTasks|where:status=complete|view:task-item}
```

**Rendering**: Entities are filtered by the predicate before rendering. When no entities match, the slot produces no output.

**Extraction**: Entities under a `where:`-filtered section automatically inherit the filter's field values so a task listed under "In progress" gets `status: active`. When the same relation field appears in multiple `where:` sections, extracted entities are concatenated.

**Creating new relation children during sync**: When a new item appears in a relation field section, the sync engine must determine its type to create it. Type is resolved in this order:
1. An explicit `type` value in the rendered child content (e.g. a `{type}` slot rendered in the sub-view)
2. The field's global `range`, if it is constrained to exactly one type
3. The parent entity's type-level `only` constraint for that field, if it is constrained to exactly one type

If none of these uniquely identifies a type, sync fails with an error. To avoid this, either ensure the sub-view renders a `{type}` slot, constrain the field to a single type via `range`, or add an `{only: SingleType}` constraint on the field in the parent entity's type definition.

### Preamble (Frontmatter)

Views can declare a `preamble`: a list of fields rendered as YAML frontmatter at the top of the file:

```yaml
key: milestone-view
type: View
preamble: [key, status, dueDate, relatedFeatures]
viewContent: |
  # {title}
  {description}
```

Renders as:

```markdown
---
key: alpha-release
status: active
dueDate: 2025-03-15
relatedFeatures: [feat-1, feat-2]
---
# Alpha Release
First public release with core features.
```

Null/undefined values are omitted. When no field has a value, the file has no frontmatter. The exception is a body that starts with `---`: it follows an empty block of two `---` lines, so that its text is not read as frontmatter. Front matter fields take precedence over body fields with the same key during extraction.

**Filtered relation entries**: Relation fields in the preamble can carry a `filters` query to restrict which references appear. Use the obj-tuple form — a single-key mapping where the key is the field name and the value is the filter query:

```yaml
preamble:
  - status
  - tasks:
      filters:
        status: active
```

Only references matching the filters are included in the rendered frontmatter. Preamble entries always render as reference keys (not expanded objects), so any `includes` nested inside the query is ignored — only `filters` takes effect. During extraction, frontmatter values for a filtered preamble field are merged with the full relation: items present in the file are kept, items absent are removed, but only within the filtered subset.

### Snapshots and Bidirectional Sync

Rendered files are **snapshots**: tracked by the system with version metadata. The synchronisation cycle:
1. **Render**: Navigation triggers a query, resolves file paths, renders views, saves snapshots
2. **Detect changes**: System monitors snapshot files for external edits
3. **Extract**: Modified files are parsed to extract field values from the document structure
4. **Diff**: Extracted values are compared against current entity state
5. **Update**: Differences generate a transaction that updates the source entities
