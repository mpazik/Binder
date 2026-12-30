import { z } from "zod";
import { isErr, ok } from "@binder/utils";
import { type EntityRef, TransactionInputSchema } from "@binder/repo";
import { withoutAuthor } from "../../lib/stage-mutation.ts";
import { createStages } from "../../lib/stages.ts";
import { updateWithWarnings } from "../../lib/update-with-warnings.ts";
import { createCommitResult } from "./commit-result.ts";
import { defineTool } from "./types.ts";

export const transactToolName = "transact";

export const transactTool = defineTool({
  name: transactToolName,
  description: `Create or update records and configuration entities in the knowledge graph.

EXAMPLES:
1. Create a new record:
{
  "records": [{
    "type": "Task",
    "key": "task-review-pr",
    "title": "Review pull request",
  }]
}

2. Update an existing record by key:
{
  "records": [{
    "key": "task-review-pr",
    "status": "done"
  }]
}

2b. Update an existing record by uid:
{
  "records": [{
    "uid": "abc123def456",
    "status": "done"
  }]
}

3. Create a record type (schema):
{
  "configs": [{
    "type": "Type",
    "key": "Bug",
    "name": "Bug Report",
    "description": "Track software bugs",
    "fields": ["title", "severity", "assignedTo"]
  }]
}

4. Create a relation field:
{
  "configs": [{
    "type": "RelationField",
    "key": "assignedTo",
    "name": "Assigned To",
    "dataType": "relation",
    "range": ["User"],
    "description": "Person assigned to this task"
  }]
}

5. Multiple operations:
{
  "records": [
    { "type": "Task", "title": "First task" },
    { "type": "Task", "title": "Second task" },
    { "key": "existing-task", "status": "done" }
  ],
  "configs": [
    { "type": "Type", "key": "Bug", "name": "Bug Report", "fields": ["title", "severity", "assignedTo"]}
  ]
}

6. Working with array fields:
{
  "records": [{
    "key": "task-1",
    "tags": ["insert", "urgent"]
  }]
}

6b. Add information to a value, if the field lists 'attributes'. The first record sets a value with attributes. The second one changes only the attributes, and null removes one. If a list has equal values, add the position: ["patch", null, {...}, 0]:
{
  "records": [
    { "key": "task-1", "assignedTo": [["alice", { "role": "lead" }], "bob"] },
    { "key": "task-2", "assignedTo": ["patch", "alice", { "role": "reviewer", "note": null }] }
  ]
}

7. Prepare a change without committing it. Several calls can add to the same stage:
{
  "stage": "travel",
  "message": "Plan the trip",
  "records": [{ "type": "Task", "key": "holiday", "title": "Plan holiday" }]
}

8. Take the changes of a record, type or field out of a stage:
{
  "stage": "travel",
  "unstage": ["holiday"]
}

To review and commit a stage, use the 'stage' tool.

Call the 'schema' tool first to understand available types, fields, and data types.`,
  parameters: z
    .object({
      records: z
        .array(z.record(z.string(), z.unknown()))
        .optional()
        .describe(
          "Array of record changesets to create or update records. To CREATE: include 'type' field. To UPDATE: include 'key' or 'uid' field (without 'type'). To DELETE: include 'key' or 'uid' with '$delete: true'. All other fields become record attributes.",
        ),
      configs: z
        .array(z.record(z.string(), z.unknown()))
        .optional()
        .describe(
          "Array of configuration changesets to create or update schema elements. Same pattern as records: use 'type' and 'key' to create, 'key' or 'uid' (without 'type') to update. Common config types: 'Type' (record type definition), 'Field' (field definition), 'RelationField' (relation field definition).",
        ),
      message: z
        .string()
        .optional()
        .describe(
          "Short description of the change for the transaction log. A stage keeps its message until a later call gives a new one. An empty message removes it.",
        ),
      stage: z
        .string()
        .optional()
        .describe(
          "Add the changes to the stage with this name instead of committing them. Creates the stage if it does not exist. Use lowercase letters, digits and hyphens.",
        ),
      unstage: z
        .array(z.string())
        .optional()
        .describe(
          "UIDs or keys of records, types or fields. Their staged changes are taken out before the other changes are added. Needs 'stage'.",
        ),
    })
    .refine(({ stage, unstage }) => !unstage || stage !== undefined, {
      path: ["unstage"],
      message: "Name the stage in 'stage'",
    }),
  annotation: {
    readOnly: false,
    idempotent: false,
  },
  async execute(args, context) {
    const { kg, config } = context;
    const input = TransactionInputSchema.parse({
      author: config.author,
      message: args.message,
      records: args.records,
      configs: args.configs,
    });

    if (args.stage !== undefined) {
      const edited = await createStages(context).edit(
        args.stage,
        [withoutAuthor(input)],
        { unstage: args.unstage as EntityRef[] | undefined },
      );
      if (isErr(edited)) return edited;
      const { stage } = edited.data;
      return ok({
        metadata: { stageHash: stage.hash },
        output: `Stage '${args.stage}' now changes ${stage.records?.length ?? 0} record(s), ${stage.configs?.length ?? 0} config(s). Nothing is committed. Its hash is ${stage.hash}`,
        structuredData: stage,
      });
    }

    const outcome = await updateWithWarnings(kg, input);
    return isErr(outcome) ? outcome : ok(createCommitResult(outcome.data));
  },
});
