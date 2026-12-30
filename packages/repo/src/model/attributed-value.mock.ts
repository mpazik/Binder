import { type ConfigKey, type ConfigUid } from "./config.ts";
import { newConfigAppId } from "./config-schema.ts";
import {
  mockAliasesField,
  mockDueDateField,
  mockEmailField,
  mockFavoriteField,
  mockPriceField,
  mockRoleFieldKey,
  mockStatusField,
} from "./config.mock.ts";
import {
  coreRecordSchema,
  type RecordFieldDef,
  type RecordSchema,
} from "./record-schema.ts";
import { mockRecordSchemaRaw } from "./schema.mock.ts";
import { fieldSystemType, mergeSchema } from "./schema.ts";

export const mockRankFieldKey = "rank" as ConfigKey;
export const mockRankField = {
  id: newConfigAppId(25),
  uid: "_fldRank001" as ConfigUid,
  key: mockRankFieldKey,
  type: fieldSystemType,
  name: "Rank",
  description: "Place among the values",
  dataType: "integer",
} as const satisfies RecordFieldDef;

const attributes = [mockRoleFieldKey, mockRankFieldKey];

export const mockScoresFieldKey = "scores" as ConfigKey;
export const mockScoresField = {
  id: newConfigAppId(26),
  uid: "_fldScores1" as ConfigUid,
  key: mockScoresFieldKey,
  type: fieldSystemType,
  name: "Scores",
  description: "Points of each review",
  dataType: "integer",
  allowMultiple: true,
  attributes,
} as const satisfies RecordFieldDef;

export const mockOriginFieldKey = "origin" as ConfigKey;
export const mockOriginField = {
  id: newConfigAppId(27),
  uid: "_fldOrigin1" as ConfigUid,
  key: mockOriginFieldKey,
  type: fieldSystemType,
  name: "Origin",
  description: "Place where the work started",
  dataType: "object",
  attributes,
} as const satisfies RecordFieldDef;

export const mockStopsFieldKey = "stops" as ConfigKey;
export const mockStopsField = {
  ...mockOriginField,
  id: newConfigAppId(28),
  uid: "_fldStops01" as ConfigUid,
  key: mockStopsFieldKey,
  name: "Stops",
  description: "Places on the way",
  allowMultiple: true,
} as const satisfies RecordFieldDef;

export const mockSummaryFieldKey = "summary" as ConfigKey;
export const mockSummaryField = {
  id: newConfigAppId(29),
  uid: "_fldSummry1" as ConfigUid,
  key: mockSummaryFieldKey,
  type: fieldSystemType,
  name: "Summary",
  description: "Short formatted text",
  dataType: "richtext",
  richtextFormat: "block",
  attributes,
} as const satisfies RecordFieldDef;

export const mockAttributedRecordSchemaRaw = {
  fields: {
    ...mockRecordSchemaRaw.fields,
    [mockRankFieldKey]: mockRankField,
    [mockScoresFieldKey]: mockScoresField,
    [mockOriginFieldKey]: mockOriginField,
    [mockStopsFieldKey]: mockStopsField,
    [mockSummaryFieldKey]: mockSummaryField,
    [mockAliasesField.key]: { ...mockAliasesField, attributes },
    [mockDueDateField.key]: { ...mockDueDateField, attributes },
    [mockEmailField.key]: { ...mockEmailField, attributes },
    [mockFavoriteField.key]: { ...mockFavoriteField, attributes },
    [mockPriceField.key]: { ...mockPriceField, attributes },
    [mockStatusField.key]: { ...mockStatusField, attributes },
  },
  types: mockRecordSchemaRaw.types,
} as const satisfies RecordSchema;

export const mockAttributedRecordSchema = mergeSchema(
  coreRecordSchema(),
  mockAttributedRecordSchemaRaw,
) as RecordSchema;
