import { resolve, sep } from 'node:path';

/**
 * Operator-configured tool-permission policy.
 * `cwd` is the Project root; file-tool paths must resolve within it (FR-13).
 */
export interface ToolPolicy {
  allowedTools: ReadonlySet<string>;
  cwd: string;
}

/**
 * MVP tool allowlist (D7). Bash is intentionally absent — add only via
 * explicit per-Project opt-in after MVP.
 */
export const MVP_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  'Read',
  'Edit',
  'Grep',
  'Glob',
]);

/**
 * Tools that require interactive operator approval before execution (D8, AR-APPROVAL).
 * Only tools that PASS evaluateToolCall (i.e., are in MVP_ALLOWED_TOOLS) are checked.
 * Bash would belong here but is absent from the MVP allowlist.
 */
export const APPROVAL_REQUIRED_TOOLS: ReadonlySet<string> = new Set(['Edit']);

/**
 * Return type of evaluateToolCall. Mirrors the SDK PermissionResult shape
 * (deny.message is required) without importing the SDK in the service tier.
 *
 * `updatedInput` is optional here but REQUIRED at runtime by the SDK's permission
 * validator for an allow decision (the TS type marks it optional, but the bundled
 * CLI rejects an allow response that omits it with a ZodError). The adapter passes
 * the original tool input through unchanged as `updatedInput` — this is a passthrough,
 * NOT sanitizing (D7: we never modify the input).
 */
export type ToolDecision =
  | { behavior: 'allow'; updatedInput?: Record<string, unknown> }
  | { behavior: 'deny'; message: string };

/**
 * Returns true when rawPath escapes the Project cwd (FR-13 containment).
 * Pure string computation — no filesystem I/O.
 *
 * NOTE: containment is checked on the RESOLVED path, not on whether the path is
 * absolute. The Claude Agent SDK's file tools (Edit/Write) always pass an
 * ABSOLUTE `file_path`, so an absolute path that lands inside cwd must be
 * allowed — only paths that resolve OUTSIDE cwd are escapes. `path.resolve`
 * uses an absolute rawPath verbatim and joins a relative one to cwd, normalizing
 * `..`/`.` either way. `~` is handled explicitly because resolve does not expand it.
 */
function isPathEscaping(rawPath: string, cwd: string): boolean {
  if (rawPath === '~' || rawPath.startsWith('~/')) return true;
  const resolved = resolve(cwd, rawPath);
  // Add separator so "/project-evil" doesn't pass a "/project" cwd check.
  const boundary = cwd.endsWith(sep) ? cwd : cwd + sep;
  return !resolved.startsWith(boundary) && resolved !== cwd;
}

/**
 * Extracts the raw file path from a tool-call input.
 * Checks `file_path` first (Read/Edit), then `path` (Grep).
 * Returns undefined when neither field is present — no path check needed.
 * Returns null when a path field is present but not a string — caller must deny.
 */
function extractRawPath(
  input: Record<string, unknown>,
): string | null | undefined {
  const filePath = input['file_path'];
  if (typeof filePath === 'string') return filePath;
  if (filePath !== undefined) return null;
  const path = input['path'];
  if (typeof path === 'string') return path;
  if (path !== undefined) return null;
  return undefined;
}

/**
 * Deny-by-default tool-permission gate (D7, FR-5, AR-TOOLPOLICY).
 *
 * Pure function — no I/O, no side effects, exhaustively testable.
 * Wired to the SDK `canUseTool` callback in claude-agent.adapter.ts (Story 2.3).
 *
 * Rules:
 *  1. Any tool not in policy.allowedTools → deny (deny-by-default).
 *  2. File tools whose resolved path escapes policy.cwd → deny (FR-13 cwd slice).
 *  3. updatedInput is NEVER set — no sanitizing (D7).
 */
export function evaluateToolCall(
  toolName: string,
  input: Record<string, unknown>,
  policy: ToolPolicy,
): ToolDecision {
  if (!policy.allowedTools.has(toolName)) {
    return {
      behavior: 'deny',
      message: `Tool '${toolName}' is not in the allowlist`,
    };
  }

  const rawPath = extractRawPath(input);
  if (rawPath === null) {
    return { behavior: 'deny', message: 'Path field is not a string' };
  }
  if (rawPath !== undefined && isPathEscaping(rawPath, policy.cwd)) {
    return { behavior: 'deny', message: 'Path escapes the project cwd' };
  }

  return { behavior: 'allow' };
}
