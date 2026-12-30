import {
  createError,
  type Err,
  type ErrorObject,
  fail,
  isErr,
  ok,
  type Result,
  type ResultAsync,
  tryCatch,
} from "@binder/utils";
import {
  type Fieldset,
  type QueryParams,
  type RecordSchema,
  resolveEntityRefType,
  type Transaction,
  type TransactionHash,
} from "@binder/repo/model";
import type {
  DataSource,
  SavedTransaction,
  StagedTransaction,
  StageSource,
} from "./data-source.ts";

type ErrorBody = {
  error?: string;
  key?: string;
  errors?: unknown[];
  transaction?: object;
};

type SavedAnswer = { warnings: { error: ErrorObject }[] };

const lostAnswerKeys = ["http-unreachable", "http-answer-incomplete"];

const PAGE_ORIGIN = "";
const NO_CONTENT = 204;

const createRequest =
  (baseUrl: string) =>
  async <T>(
    path: string,
    body?: object,
    method = body ? "POST" : "GET",
  ): ResultAsync<T> => {
    const response = await tryCatch(
      fetch(`${baseUrl}${path}`, {
        method,
        ...(body && {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      }),
      () => createError("http-unreachable", "The server does not respond"),
    );
    if (isErr(response)) return response;

    const { status, ok: isSuccess } = response.data;
    if (status === NO_CONTENT) return ok(undefined as T);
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

const markLostAnswer = (failed: Err<ErrorObject>): Err<ErrorObject> =>
  lostAnswerKeys.includes(failed.error.key)
    ? fail("transaction-unconfirmed", failed.error.message)
    : failed;

const toSavedTransaction = (
  result: Result<SavedAnswer>,
): Result<SavedTransaction> =>
  isErr(result)
    ? markLostAnswer(result)
    : ok({ warnings: result.data.warnings.map(({ error }) => error) });

export const createHttpDataSource = (
  baseUrl = PAGE_ORIGIN,
): Required<DataSource> => {
  const request = createRequest(baseUrl);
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
    transact: async (input) =>
      toSavedTransaction(
        await request<SavedAnswer>("/api/transactions", input),
      ),
    fetchTransaction: (ref) =>
      request<Transaction>(`/api/transactions/${encodeURIComponent(ref)}`),
  };
};

export const createHttpStage = (
  name: string,
  baseUrl = PAGE_ORIGIN,
): StageSource => {
  const request = createRequest(baseUrl);
  const path = `/api/stages/${encodeURIComponent(name)}`;
  return {
    getRecordSchema: () => request<RecordSchema>(`${path}/schema`),
    read: () => request<StagedTransaction>(path),
    validate: async () => {
      const result = await request<object>(`${path}/validate`, {});
      return isErr(result) ? result : ok(undefined);
    },
    fetchConfig: (ref) =>
      request<Fieldset>(`/api/config/${encodeURIComponent(ref)}`),
    edit: async (edit) => {
      const result = await request<object>(path, edit, "PATCH");
      return isErr(result) ? markLostAnswer(result) : ok(undefined);
    },
    apply: async (hash) =>
      toSavedTransaction(await request<SavedAnswer>(`${path}/apply`, { hash })),
    discard: async (hash) => {
      const result = await request<void>(
        `${path}?hash=${encodeURIComponent(hash)}`,
        undefined,
        "DELETE",
      );
      return isErr(result) ? markLostAnswer(result) : result;
    },
  };
};
