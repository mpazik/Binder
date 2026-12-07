import {
  validateToolCall,
  type Api,
  type AssistantMessage,
  type Context,
  type Model,
  type Models,
  type Tool,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { Schema, Static } from "@earendil-works/pi-schema";
import {
  fail,
  isErr,
  ok,
  type ResultAsync,
  tryCatch,
  wrapError,
} from "@binder/utils";
import type { RuntimeContext } from "../runtime.ts";
import { resolveLlmConfig } from "../config.ts";
import { appendLlmLog, type LlmLogEntry } from "./llm-log.ts";

export type LlmCallParams<S extends Schema | undefined = undefined> = {
  systemPrompt?: string;
  userPrompt: string;
  /** When set, the model is forced to call a single tool whose parameters match this JSON schema (for example, built with pi-schema); the validated arguments are returned as `data`. */
  schema?: S;
};

export type LlmUsage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costTotal: number;
};

export type LlmResult<T> = {
  data: T;
  usage: LlmUsage;
  provider: string;
  model: string;
};

type CallLlmReturn<S extends Schema | undefined> = S extends Schema
  ? LlmResult<Static<S>>
  : LlmResult<string>;

/**
 * Provider → API-key env var names known by pi-ai. Used to give a clear
 * error message when the env var is missing. Mirrored from pi-ai's
 * internal map; keep in sync if pi-ai adds providers.
 */
const PROVIDER_ENV_VARS: Record<string, string[]> = {
  anthropic: ["ANTHROPIC_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  azure: ["AZURE_OPENAI_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  google: ["GEMINI_API_KEY"],
  "google-vertex": ["GOOGLE_CLOUD_API_KEY"],
  groq: ["GROQ_API_KEY"],
  cerebras: ["CEREBRAS_API_KEY"],
  xai: ["XAI_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  "vercel-ai-gateway": ["AI_GATEWAY_API_KEY"],
  zai: ["ZAI_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  minimax: ["MINIMAX_API_KEY"],
  "minimax-cn": ["MINIMAX_CN_API_KEY"],
  huggingface: ["HF_TOKEN"],
  fireworks: ["FIREWORKS_API_KEY"],
  opencode: ["OPENCODE_API_KEY"],
  "opencode-go": ["OPENCODE_API_KEY"],
  "kimi-coding": ["KIMI_API_KEY"],
  "github-copilot": ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"],
};

/** Test seam: dependencies callLlm uses to talk to pi-ai. */
export type LlmDeps = {
  getModel: (provider: string, modelId: string) => Model<Api> | undefined;
  complete: (model: Model<Api>, context: Context) => Promise<AssistantMessage>;
  hasAuth: (provider: string) => Promise<boolean>;
};

// builtinModels() loads every provider catalog, and most commands never call an LLM.
let models: Models | undefined;
const getModels = (): Models => (models ??= builtinModels());

const defaultDeps: LlmDeps = {
  getModel: (provider, modelId) => getModels().getModel(provider, modelId),
  complete: (model, context) => getModels().complete(model, context),
  hasAuth: async (provider) =>
    (await getModels().checkAuth(provider)) !== undefined,
};

const STRUCTURED_TOOL_NAME = "respond";

const extractText = (msg: AssistantMessage): string =>
  msg.content
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("");

const extractToolCall = (msg: AssistantMessage, name: string) =>
  msg.content.find(
    (
      b,
    ): b is Extract<
      AssistantMessage["content"][number],
      { type: "toolCall" }
    > => b.type === "toolCall" && b.name === name,
  );

/**
 * Make one LLM call for `operation`. Resolves provider+model from
 * `ctx.config.llm`, verifies the provider has credentials, calls pi-ai's
 * `complete()`, and appends a JSONL entry to `<binder>/logs/llm.jsonl`
 * for both success and failure.
 *
 * When `params.schema` is provided, the model is forced to invoke a
 * single `respond` tool whose parameters match the schema; the validated
 * tool arguments are returned as `data`. Otherwise `data` is the
 * concatenated text content of the response.
 */
export const callLlm = async <S extends Schema | undefined = undefined>(
  ctx: RuntimeContext,
  operation: string,
  params: LlmCallParams<S>,
  deps: LlmDeps = defaultDeps,
): ResultAsync<CallLlmReturn<S>> => {
  const start = Date.now();
  const ts = new Date(start).toISOString();
  const binderDir = ctx.config.paths.binder;

  const resolved = resolveLlmConfig(ctx.config.llm, operation);
  if (!resolved)
    return fail(
      "llm-config-missing",
      `No LLM provider/model configured for operation "${operation}". ` +
        `Set llm.default or llm.operations.${operation} in config.yaml ` +
        `with both provider and model fields.`,
      { data: { operation } },
    );

  const { provider, model: modelId } = resolved;

  const logFailure = async (key: string, message: string): Promise<void> => {
    await appendLlmLog(ctx.fs, binderDir, {
      ts,
      operation,
      provider,
      model: modelId,
      durationMs: Date.now() - start,
      ok: false,
      error: { key, message },
    });
  };

  if (!(await deps.hasAuth(provider))) {
    const envKeys = PROVIDER_ENV_VARS[provider] ?? [];
    const hint =
      envKeys.length > 0
        ? `Set one of: ${envKeys.join(", ")}.`
        : `No known API-key env var for provider "${provider}".`;
    await logFailure("llm-api-key-missing", hint);
    return fail(
      "llm-api-key-missing",
      `Missing API key for provider "${provider}". ${hint}`,
      { data: { provider, envKeys } },
    );
  }

  const model = deps.getModel(provider, modelId);
  if (!model) {
    const message = `Unknown LLM model "${modelId}" for provider "${provider}"`;
    await logFailure("llm-config-missing", message);
    return fail("llm-config-missing", message, {
      data: { provider, model: modelId },
    });
  }

  const tools: Tool[] | undefined = params.schema
    ? [
        {
          name: STRUCTURED_TOOL_NAME,
          description:
            "Submit the structured response. Always call this tool exactly once.",
          parameters: params.schema,
        },
      ]
    : undefined;

  const context: Context = {
    systemPrompt: params.systemPrompt,
    messages: [{ role: "user", content: params.userPrompt, timestamp: start }],
    tools,
  };

  const completeResult = await tryCatch(() => deps.complete(model, context));
  if (isErr(completeResult)) {
    await logFailure(
      "llm-call-failed",
      completeResult.error.message ?? "unknown",
    );
    return wrapError(completeResult, "llm-call-failed", "LLM call failed", {
      data: { provider, model: modelId, operation },
    });
  }

  const message = completeResult.data;
  const usage: LlmUsage = {
    input: message.usage.input,
    output: message.usage.output,
    cacheRead: message.usage.cacheRead,
    cacheWrite: message.usage.cacheWrite,
    costTotal: message.usage.cost.total,
  };

  let data: unknown;
  if (params.schema) {
    const toolCall = extractToolCall(message, STRUCTURED_TOOL_NAME);
    if (!toolCall) {
      await logFailure(
        "llm-schema-invalid",
        `Model did not invoke "${STRUCTURED_TOOL_NAME}" tool`,
      );
      return fail(
        "llm-schema-invalid",
        `Model did not return structured output (no "${STRUCTURED_TOOL_NAME}" tool call).`,
        { data: { stopReason: message.stopReason } },
      );
    }
    const validation = tryCatch(() =>
      validateToolCall(tools!, {
        type: "toolCall",
        id: toolCall.id,
        name: toolCall.name,
        arguments: toolCall.arguments,
      }),
    );
    if (isErr(validation)) {
      await logFailure(
        "llm-schema-invalid",
        validation.error.message ?? "validation failed",
      );
      return wrapError(
        validation,
        "llm-schema-invalid",
        "LLM structured output failed schema validation",
        { data: { provider, model: modelId, operation } },
      );
    }
    data = validation.data;
  } else {
    data = extractText(message);
  }

  const successEntry: LlmLogEntry = {
    ts,
    operation,
    provider,
    model: modelId,
    tokens: {
      input: usage.input,
      output: usage.output,
      cacheRead: usage.cacheRead,
      cacheWrite: usage.cacheWrite,
    },
    cost: { total: usage.costTotal },
    durationMs: Date.now() - start,
    ok: true,
  };
  await appendLlmLog(ctx.fs, binderDir, successEntry);

  return ok({
    data,
    usage,
    provider,
    model: modelId,
  } as CallLlmReturn<S>);
};
