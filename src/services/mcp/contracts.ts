import { z } from "zod";
import { sanitizeDiagnostic } from "../../providers/diagnostics";

// Desktop CSP disallows runtime code generation.
z.config({ jitless: true });

export class McpError extends Error {
  constructor(
    public code: string,
    message: string,
    public details?: unknown,
    public retryable = false,
  ) {
    super(message);
  }
}

export interface ToolResult<T = Record<string, unknown>> {
  content: ({ type: "text"; text: string } | { type: "image"; mimeType: string; data: string })[];
  structuredContent: T;
  isError?: boolean;
}

export function success<T extends Record<string, unknown>>(data: T): ToolResult<{ ok: true; data: T }> {
  const structuredContent = { ok: true as const, data };
  return { structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] };
}

export function failure(error: unknown): ToolResult {
  const value = error instanceof McpError ? error : new McpError("OPERATION_FAILED", sanitizeDiagnostic(error));
  const structuredContent = {
    ok: false,
    error: { code: value.code, message: value.message, details: value.details, retryable: value.retryable },
  };
  return { isError: true, structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] };
}

export function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    throw new McpError(
      "INVALID_ARGUMENTS",
      "Correct the indicated input fields before retrying.",
      parsed.error.issues.map(({ path, message }) => ({ path: path.join("."), message })),
    );
  return parsed.data;
}

export const pageFields = { total: z.number(), nextOffset: z.number().nullable() };
export const dimensions = { width: z.number(), height: z.number() };
const errorSchema = z.strictObject({
  code: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
  retryable: z.boolean(),
});

function outputSchema(data: z.ZodType) {
  const envelope = z.strictObject({ ok: z.boolean(), data: data.optional(), error: errorSchema.optional() });
  return {
    ...z.toJSONSchema(envelope),
    oneOf: [
      { properties: { ok: { const: true }, error: false }, required: ["data"] },
      { properties: { ok: { const: false }, data: false }, required: ["error"] },
    ],
  };
}

export function tool<S extends z.ZodType, D extends z.ZodType>(
  name: string,
  description: string,
  schema: S,
  data: D,
  handler: (input: z.output<S>) => Promise<ToolResult<{ ok: true; data: z.input<D> }>>,
  behavior: { readOnly?: boolean; idempotent?: boolean; external?: boolean; destructive?: boolean } = {},
) {
  return {
    definition: {
      name,
      description,
      inputSchema: z.toJSONSchema(schema, { io: "input" }),
      outputSchema: outputSchema(data),
      annotations: {
        readOnlyHint: behavior.readOnly ?? false,
        destructiveHint: behavior.destructive ?? false,
        idempotentHint: behavior.readOnly || behavior.idempotent || false,
        openWorldHint: behavior.external ?? false,
      },
    },
    async call(input: unknown) {
      try {
        return await handler(parse(schema, input));
      } catch (error) {
        return failure(error);
      }
    },
  };
}

export const identifier = z.string().min(1).max(256);
export const pagination = {
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).optional(),
};
