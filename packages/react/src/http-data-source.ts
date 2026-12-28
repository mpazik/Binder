import {
  createError,
  type ErrorObject,
  fail,
  isErr,
  ok,
  type ResultAsync,
  tryCatch,
} from "@binder/utils";
import {
  type Fieldset,
  type QueryParams,
  type RecordSchema,
  resolveEntityRefType,
  type TransactionHash,
} from "@binder/repo/model";
import type { DataSource } from "./data-source.ts";

type ErrorBody = {
  error?: string;
  key?: string;
  errors?: unknown[];
  transaction?: object;
};

const lostAnswerKeys = ["http-unreachable", "http-answer-incomplete"];

const PAGE_ORIGIN = "";

export const createHttpDataSource = (baseUrl = PAGE_ORIGIN): DataSource => {
  const request = async <T>(path: string, body?: object): ResultAsync<T> => {
    const response = await tryCatch(
      fetch(`${baseUrl}${path}`, {
        ...(body && {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      }),
      () => createError("http-unreachable", "The server does not respond"),
    );
    if (isErr(response)) return response;

    const { status, ok: isSuccess } = response.data;
    const content = await tryCatch(response.data.json() as Promise<unknown>);
    if (isSuccess && !isErr(content)) return ok(content.data as T);
    // Binder answers its own failures with JSON. Anything else comes from a
    // proxy or a closed connection.
    if (isErr(content) && (isSuccess || status >= 500))
      return fail(
        "http-answer-incomplete",
        `The server gave an incomplete answer (status ${status})`,
      );
    const { error, key, errors, transaction } = (content.data ??
      {}) as ErrorBody;
    return fail(
      key ?? "http-request-failed",
      error ?? `The server gave an unexpected answer (status ${status})`,
      { data: { errors, transaction } },
    );
  };

  const search = (query: QueryParams) =>
    request<{ items: Fieldset[] }>("/api/records/search", query);

  return {
    getRecordSchema: () => request<RecordSchema>("/api/schema"),
    // `GET /api/records/:ref` replaces the UIDs of linked records with keys.
    // The editor needs the values as they are stored.
    fetchEntity: async (ref) => {
      const found = await search({
        filters: { [resolveEntityRefType(ref)]: ref },
        pagination: { limit: 1 },
      });
      if (isErr(found)) return found;
      const record = found.data.items[0];
      return record
        ? ok(record)
        : fail("entity-not-found", `Record not found: ${ref}`);
    },
    search,
    getVersion: async () => {
      const version = await request<{ hash: TransactionHash }>("/api/version");
      return isErr(version) ? version : ok(version.data.hash);
    },
    transact: async (input) => {
      const result = await request<{ warnings: { error: ErrorObject }[] }>(
        "/api/transactions",
        input,
      );
      if (!isErr(result))
        return ok({ warnings: result.data.warnings.map(({ error }) => error) });
      const { key, message } = result.error;
      return lostAnswerKeys.includes(key)
        ? fail("transaction-unconfirmed", message)
        : result;
    },
  };
};
