---
key: field-attribute
name: Field Attribute
tags: [ data-model ]
status: active
description: Structured metadata attached to a field value, such as a role, a position or a comment. Queries still match the underlying value.
alternativeNames: [ attribute, value metadata, relation attribute ]
sourceFiles:
  - packages/repo/src/model/attributed-value.ts
  - packages/repo/src/model/changeset.ts
  - packages/repo/src/data-type-validators.ts
relatesTo:
  - field
  - data-type
  - changeset
  - query
---

# Field Attribute

## Details

### Overview

A field attribute attaches more information to a field value, such as a role to an assigned person or a position to a label. The value keeps its data type, and queries match it with or without attributes.

An attribute is a normal Field. Another field accepts it when it lists the attribute in `attributes`. This works for every record data type, and for single and multi-value fields.

```yaml
- configs:
    - { type: Field, key: comment, dataType: plaintext }
    - { type: Field, key: index, dataType: integer }
    - type: Field
      key: labels
      dataType: plaintext
      allowMultiple: true
      attributes: [comment, index]
    - { type: Field, key: score, dataType: integer, attributes: [comment] }
```

Type rules, such as `{required: true}` for a field of a type, use the same format. They describe the field in that type and not a value. See the Type concept.

### Format

A value with attributes is the pair `[value, {attributes}]`. A value without attributes is the plain value.

```yaml
labels: [title, [rating, { comment: From Max, index: 2 }]]
score: [5, { comment: estimate }]
payload: [{ a: 1 }, { index: 2 }]
```

Input also accepts the map form `{value: {attributes}}`, which is easier to write in a YAML list. Binder stores the pair.

```yaml
labels:
  - title
  - rating: { comment: From Max }
```

An `object` or `query` field stores such a map as its value, so write the pair for these data types.

Binder returns the stored pair. The exception is the output of `read`, `search` and rendered files: there, the links of a multi-value relation have the map form, with the UID of the linked record.

A list is read as edits when all its items look like edits. To store the values `insert`, `remove` or `patch` with attributes in a list, insert them: `[insert, [patch, {comment: x}]]`.

### Validation

Binder reads and validates the value and each attribute by their field definitions. An invalid attribute rejects the transaction.

- A field that lists `attributes` rejects other attributes.
- A relation that lists no `attributes` accepts any attribute and does not validate it. Other fields without `attributes` accept only plain values.
- An attribute with the data type `relation` stores the reference as written. Binder does not check that the record exists and does not remove the reference when the record is deleted.
- A list that the linked records store, such as the tasks of a project, has no attributes. Set them on the single-value field of the linked record.

### Edit attributes

A patch changes some attributes and keeps the others: `[patch, value, {attributes}, position?]`.

```yaml
labels: [patch, rating, { comment: Checked }]
score: [patch, 5, { comment: null }]
```

- `null` removes an attribute. Without its last attribute, the value is stored as the plain value.
- When a list has several equal values, the patch must give the position. The value can then be `null`: `[patch, null, {comment: x}, 0]`. The position `last` selects the last value.
- For a field with a single value, the value can also be `null`.

In the CLI, an accessor selects the value. A number, `first` or `last` is a position. Put a value in quotes to select a number or one of these words as a value:

```bash
binder update page 'labels:rating={comment: From Max}'
binder update page 'labels:0={comment: From Max}'
binder update page 'scores:"5"={comment: estimate}'
binder update page 'labels+=[new, {comment: From Max}]'
```

Other edits:

- **Set** replaces the complete field. Attributes that the new value does not contain are removed.
- **Remove** with a plain value also removes its attributes. When equal values have different attributes, give the pair or the position.
- **Undo** restores the values together with their attributes.

### Queries

Filters, `$text`, sorting and `unique` use the underlying value. `labels=rating` matches `rating` and `[rating, {comment: x}]`. A query cannot filter by an attribute.

### Documents

YAML files and Markdown frontmatter show attributes and can edit them. The body of a Markdown file shows only the underlying values. A body edit keeps the attributes of the values that did not change, and a changed value loses its attributes.

The React editors show and keep attributes with the same rule. They do not edit attributes.

### When to Use Separate Entities

Create a separate entity type instead of attributes when:
- The information has many properties (more than 5-6)
- It needs its own lifecycle
- Queries must find it
- It has relationships to other entities
