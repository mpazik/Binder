# Stages

A stage is one named transaction that is prepared but not committed.

```bash
binder create Task holiday title="Plan holiday" --stage travel   # creates the stage
binder update holiday status=active --stage travel
binder tx import changes.yaml --stage travel                     # all entries go into the one transaction
binder read holiday --stage travel                               # the record as staged
binder search type=Task --stage travel                           # the workspace with this stage applied
binder schema --stage travel                                     # with the types and fields that the stage adds

binder stage list
binder stage show travel                 # changes against the workspace, and the hash of the stage
binder stage validate travel
binder stage unstage travel holiday      # take the changes of one or more records out of the stage
binder stage apply travel --hash <hash>  # one commit, then the stage is removed
binder stage discard travel --yes        # remove the whole stage
```

- `create`, `update`, `delete`, `read`, `search`, `schema`, and `tx import` accept `--stage`. Without it, commands use the workspace.
- An invalid edit fails and leaves the stage unchanged.
- To drop a staged change, use `unstage`, not the opposite edit. It takes the UID or key of a record, type or field. The opposite edit does not bring back the links that a staged delete removes.
- `unstage` is the only edit that works when someone deleted the target of a staged change. Until then, the stage cannot be applied.
- When the user approved a stage, apply it with `--hash` and the hash that `stage show` printed for the approved version. `apply` then refuses with `stage-changed` if the stage changed after that. Show the stage again and ask again. Without a review, omit `--hash`. `unstage` and `discard` accept `--hash` too.
- `apply` refuses with `stage-conflict` when the workspace changed a field that the stage also changes. For each named field, run `update` with `--stage` and the value to keep, or `unstage` the record, then apply again.
- For `stage-edit-unsupported`, apply the stage first, then make the edit. For example, one transaction cannot rename a record and give its old key to another record. From `unstage`, it means that other staged changes use the record or field. Unstage them in the same command.
- The stage is a transaction file in `.binder/data/staging/<name>.yaml`. Its `base` has the workspace values that the stage replaces, which `apply` uses to find conflicts.
