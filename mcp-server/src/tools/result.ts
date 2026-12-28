import { BridgeError } from "../bridge.js";

export interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export const ok = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });

/** Runs a tool body and turns failures into readable MCP errors. */
export async function guarded(body: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return ok(await body());
  } catch (err) {
    const code = err instanceof BridgeError ? err.code : "ERROR";
    const message = err instanceof Error ? err.message : String(err);
    return { content: [{ type: "text", text: `${code}: ${message}` }], isError: true };
  }
}
