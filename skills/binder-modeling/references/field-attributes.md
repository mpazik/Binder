# Field Attributes

Attach structured metadata to field values without creating separate entities.

## Defining Attributes

```yaml
- key: role
  type: Field
  dataType: plaintext

- key: percentage
  type: Field
  dataType: integer
```

To constrain `role` to a fixed set, use `dataType: option`:

```yaml
- key: role
  type: Field
  dataType: option
  options: [lead, reviewer, contributor]
```

## Attaching to Fields

List the attributes in the field that accepts them. Every record data type works, single or with `allowMultiple`:

```yaml
- key: assignedTo
  type: Field
  dataType: relation
  range: [User]
  allowMultiple: true
  attributes: [role, percentage]

- key: labels
  type: Field
  dataType: plaintext
  allowMultiple: true
  attributes: [index]

- key: score
  type: Field
  dataType: integer
  attributes: [comment]
```

A field that lists `attributes` rejects others. A relation without the list accepts any attribute and does not validate it.

## Usage in Records

Write the pair `[value, {attributes}]`. In a YAML list, the map form is shorter:

```yaml
assignedTo:
  - user-1: { role: lead, percentage: 60 }
  - user-2: { role: reviewer, percentage: 40 }
labels: [title, [rating, { index: 2 }]]
score: [5, { comment: estimate }]
```

Use the pair for `object` and `query` fields, because they store a map as the value.

## Editing

`[patch, value, {attributes}, position?]` changes some attributes and keeps the others. `null` removes one:

```yaml
labels: [patch, rating, { index: 3 }]
score: [patch, 5, { comment: null }]
```

- If the list has several equal values, give the position. The value can then be `null`: `[patch, null, {index: 3}, 0]`.
- Setting the complete field with plain values removes the attributes.

## Queries

Filters, sorting, `$text` and `unique` use the underlying value: `labels=rating` matches with and without attributes. Queries cannot filter by an attribute.

## Best Practices

- Reuse attributes across fields
- Use attributes for metadata such as a role, a position or a comment, not for complex structures
- For more than 5-6 attributes, or when queries must find the information, use a separate entity type
