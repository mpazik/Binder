# Stages

A stage is one named transaction that is prepared but not saved to the workspace. An agent can prepare it with `binder ... --stage <name>`, and the app can show and save it.

```text
GET    /api/stages                 # name, hash, author, message, number of changes
GET    /api/stages/:name           # staged changes and the hash
PATCH  /api/stages/:name           # add changes; same body as POST /api/transactions
POST   /api/stages/:name/validate  # resulting transaction with its changesets
POST   /api/stages/:name/apply     # save as one transaction; body: {"hash":"..."}, returns 201
DELETE /api/stages/:name           # discard without saving, returns 204
```

`/api/stages/:name` also has the `schema`, `config` and `records` routes of the workspace, for example `GET /api/stages/:name/records/:ref`. They show the workspace as it would be after the stage is applied.

## Review a stage

1. Read `GET /api/stages/:name` first and keep its `hash`.
2. Show the changes. `POST /api/stages/:name/validate` returns the old and new values.
3. When the user approves, send the kept `hash` to `apply`.
4. On `409`, check the `key`:
   - `stage-changed` — the stage changed after step 1. Start again from step 1.
   - `stage-conflict` — the workspace changed fields that the stage also changes. `errors` names each field. Send the value to keep with `PATCH`, or take the record out with `unstage`, then start again from step 1.
   - `stage-empty` — there is nothing to save.

Ask the user to confirm before `DELETE`, because a discarded stage cannot be restored.

## Change a stage

`PATCH` also accepts these fields:

- `unstage` — UIDs or keys of records, types or fields whose staged changes are dropped, for example `{"unstage":["holiday"]}`. It also works when the target is no longer in the workspace.
- `message` — an empty string removes the stored message.
- `hash` — refuse with `stage-changed` when the stage changed after you read it. Send it when the user edits a stage that others can change. `DELETE` takes it as `?hash=<hash>`.
- `previous` — the `hash` from `GET /api/version`, read before the workspace values. Refuse with `409` and `version-mismatch` when the workspace changed after that. Without it, a field that you send again also settles a conflict that the user has not seen.

A failed `PATCH` changes nothing. These keys belong to `unstage`:

- `stage-change-not-found` (`404`) — the stage has no changes of that record.
- `stage-change-ambiguous` (`400`) — a record and a type or field have the same key. Send the UID.
- `stage-edit-unsupported` (`400`) — other staged changes use the record or field. Unstage them in the same request.
