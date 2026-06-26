import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';

import type { AppConfig } from '../../config/configuration';
import { REDIS_CLIENT } from '../../common/redis/redis.constants';
import { DEFAULT_PROJECT_ID } from '../queue/queue.constants';
import {
  evaluateToolCall,
  MVP_ALLOWED_TOOLS,
  APPROVAL_REQUIRED_TOOLS,
  ToolDecision,
  ToolPolicy,
} from './tool-policy';
import type { AgentSession } from './agent-session.port';
import { ApprovalService } from './approval.service';

/**
 * Type-only import — erased at compile time (SDK is ESM-only).
 * The actual function is injected at runtime via AGENT_SDK_QUERY.
 */
import type { query as SdkQueryFn } from '@anthropic-ai/claude-agent-sdk';

/** DI token for the injected SDK query function (private to this module). */
export const AGENT_SDK_QUERY = 'AGENT_SDK_QUERY';

type SdkQuery = typeof SdkQueryFn;

interface RouteEntry {
  projectId: string;
  sessionId: string;
}

/**
 * Adapter that wraps `@anthropic-ai/claude-agent-sdk` (AR-PORTS, D1).
 * Owns the per-jid session lifecycle: create, resume, idle-TTL eviction.
 * Wires `evaluateToolCall` into the SDK's `canUseTool` callback (D7).
 */
@Injectable()
export class ClaudeAgentAdapter implements AgentSession {
  constructor(
    @Inject(AGENT_SDK_QUERY) private readonly sdkQuery: SdkQuery,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly configService: ConfigService<AppConfig, true>,
    private readonly logger: Logger,
    private readonly approvalService: ApprovalService,
  ) {}

  async runTurn(
    jid: string,
    message: string,
    instance: string,
  ): Promise<string> {
    const cwd = this.configService.get('projectCwd', { infer: true });
    const idleTtl = this.configService.get('sessionIdleTtlSeconds', {
      infer: true,
    });
    const model = this.configService.get('agentModel', { infer: true });
    const executablePath = this.configService.get('agentExecutablePath', {
      infer: true,
    });
    const policy: ToolPolicy = { allowedTools: MVP_ALLOWED_TOOLS, cwd };

    const existing = await this.readRoute(jid);
    if (existing) {
      return this.resumeOrRecreate(
        jid,
        message,
        instance,
        existing,
        cwd,
        idleTtl,
        model,
        executablePath,
        policy,
      );
    }
    // route absent — key evicted/expired or first contact (AR-SESSION)
    this.logger.log(
      { event: 'agent.session.evicted', jid },
      ClaudeAgentAdapter.name,
    );
    const {
      result,
      sessionId,
      model: resolvedModel,
    } = await this.createSession(
      jid,
      message,
      instance,
      cwd,
      idleTtl,
      model,
      executablePath,
      policy,
    );
    this.logger.log(
      { event: 'agent.session.created', jid, sessionId, model: resolvedModel },
      ClaudeAgentAdapter.name,
    );
    return result;
  }

  private async readRoute(jid: string): Promise<RouteEntry | null> {
    const raw = await this.redis.get(`route:${jid}`);
    if (!raw) return null;
    // Guard against malformed or schema-mismatched Redis data — self-heal by
    // creating a fresh session rather than propagating an uncaught error.
    try {
      const parsed: unknown = JSON.parse(raw);
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        typeof (parsed as Record<string, unknown>)['sessionId'] !== 'string' ||
        typeof (parsed as Record<string, unknown>)['projectId'] !== 'string'
      ) {
        this.logger.warn(
          { event: 'agent.route.invalid', jid },
          ClaudeAgentAdapter.name,
        );
        return null;
      }
      return parsed as RouteEntry;
    } catch {
      this.logger.warn(
        { event: 'agent.route.corrupt', jid },
        ClaudeAgentAdapter.name,
      );
      return null;
    }
  }

  // Returns { result, sessionId } so callers can log the correct event with
  // the new sessionId (needed for agent.session.recreated — F8).
  private async createSession(
    jid: string,
    message: string,
    instance: string,
    cwd: string,
    idleTtl: number,
    model: string | undefined,
    executablePath: string | undefined,
    policy: ToolPolicy,
  ): Promise<{ result: string; sessionId: string; model: string }> {
    // Justification: SDK returns Query extends AsyncGenerator<SDKMessage, void>;
    // cast to AsyncIterable<Record<string, unknown>> is safe — all fields are
    // accessed via runtime-narrowed bracket notation in iterateMessages. (TS-TYPE-2 SHOULD)
    // TODO: DRT-6 residual — under permissionMode: 'default' the SDK auto-allows
    // Read/Grep/Glob without invoking canUseTool. Our evaluateToolCall cwd-containment
    // check (tool-policy.ts) is therefore dead for read-only tools; the agent can read
    // any absolute path on the host if it escapes the implicit cwd context.
    // ctx7 docs (/nothflare/claude-agent-sdk-docs) confirm no automatic cwd sandboxing
    // for read tools under 'default'. Accepted as MVP residual risk: VPS has limited
    // sensitive files outside PROJECT_CWD; practical attack surface is bounded.
    // Future mitigation: upgrade to permissionMode: 'plan' (read-only, no exec) or
    // an SDK version that enforces cwd containment on all file tools.
    const iterable = this.sdkQuery({
      prompt: message,
      options: {
        cwd,
        ...(model !== undefined && { model }),
        ...(executablePath !== undefined && {
          pathToClaudeCodeExecutable: executablePath,
        }),
        permissionMode: 'default',
        canUseTool: this.makeCanUseTool(policy, jid, instance),
      },
    }) as AsyncIterable<Record<string, unknown>>;

    const {
      sessionId,
      result,
      model: resolvedModel,
    } = await this.iterateMessages(jid, iterable);

    const entry: RouteEntry = { projectId: DEFAULT_PROJECT_ID, sessionId };
    await this.redis.set(`route:${jid}`, JSON.stringify(entry), 'EX', idleTtl);

    return { result, sessionId, model: resolvedModel };
  }

  private async resumeOrRecreate(
    jid: string,
    message: string,
    instance: string,
    entry: RouteEntry,
    cwd: string,
    idleTtl: number,
    model: string | undefined,
    executablePath: string | undefined,
    policy: ToolPolicy,
  ): Promise<string> {
    try {
      // Justification: see createSession — same cast rationale (TS-TYPE-2 SHOULD)
      const iterable = this.sdkQuery({
        prompt: message,
        options: {
          resume: entry.sessionId,
          cwd,
          ...(model !== undefined && { model }),
          ...(executablePath !== undefined && {
            pathToClaudeCodeExecutable: executablePath,
          }),
          permissionMode: 'default',
          canUseTool: this.makeCanUseTool(policy, jid, instance),
        },
      }) as AsyncIterable<Record<string, unknown>>;

      const { result, model: resolvedModel } = await this.iterateMessages(
        jid,
        iterable,
      );

      await this.redis.expire(`route:${jid}`, idleTtl);

      this.logger.log(
        {
          event: 'agent.session.resumed',
          jid,
          sessionId: entry.sessionId,
          model: resolvedModel,
        },
        ClaudeAgentAdapter.name,
      );

      return result;
    } catch (err) {
      // Resume failed (SDK threw or init message absent) — recreate a fresh
      // session. Log newSessionId once createSession resolves so the recreated
      // event carries both IDs (Dev Notes: agent.session.recreated).
      const {
        result,
        sessionId: newSessionId,
        model: resolvedModel,
      } = await this.createSession(
        jid,
        message,
        instance,
        cwd,
        idleTtl,
        model,
        executablePath,
        policy,
      );
      this.logger.warn(
        {
          event: 'agent.session.recreated',
          jid,
          oldSessionId: entry.sessionId,
          newSessionId,
          model: resolvedModel,
          resumeError: err instanceof Error ? err.message : String(err),
        },
        ClaudeAgentAdapter.name,
      );
      return result;
    }
  }

  private async iterateMessages(
    jid: string,
    iterable: AsyncIterable<Record<string, unknown>>,
  ): Promise<{ sessionId: string; result: string; model: string }> {
    let sessionId = '';
    let result = '';
    let model = '';

    for await (const message of iterable) {
      if (
        message['type'] === 'system' &&
        message['subtype'] === 'init' &&
        typeof message['session_id'] === 'string'
      ) {
        sessionId = message['session_id'];
        if (typeof message['model'] === 'string') {
          model = message['model'];
        }
      }
      if ('result' in message) {
        if (typeof message['result'] === 'string') {
          result = message['result'];
        }
      } else if (message['type'] === 'result') {
        // SDK error result subtype (error_max_turns, error_during_execution, etc.)
        // — no 'result' string field; return empty string to caller (NFR-6: no
        // message content logged).
        this.logger.warn(
          { event: 'agent.turn.error', jid, subtype: message['subtype'] },
          ClaudeAgentAdapter.name,
        );
      }
    }

    // Guard: if the SDK never emitted a system/init message the sessionId is
    // unknown. Throwing here causes resumeOrRecreate to fall back to a new
    // session, and surfaces an error to the caller on the fresh-creation path.
    if (!sessionId) {
      throw new Error('SDK did not emit session init message');
    }

    return { sessionId, result, model };
  }

  private makeCanUseTool(policy: ToolPolicy, jid: string, instance: string) {
    return async (
      toolName: string,
      input: Record<string, unknown>,
    ): Promise<ToolDecision> => {
      // Step 1: deny-by-default + path-escape check (fast sync)
      const decision = evaluateToolCall(toolName, input, policy);
      if (decision.behavior === 'deny') return decision;

      // Step 2: approval gate for high-sensitivity tools (async round-trip)
      if (APPROVAL_REQUIRED_TOOLS.has(toolName)) {
        const approval = await this.approvalService.requestApproval(
          jid,
          instance,
          toolName,
          input,
        );
        if (approval !== 'approved') {
          return {
            behavior: 'deny',
            message:
              approval === 'timeout'
                ? `Tool '${toolName}' approval timed out`
                : `Tool '${toolName}' denied by operator`,
          };
        }
      }

      // Pass the original input back unchanged as updatedInput. The SDK's
      // permission validator REQUIRES this field on an allow result at runtime
      // (omitting it throws a ZodError and the tool call fails). This is a
      // passthrough — we never modify the input (D7: no sanitizing).
      return { behavior: 'allow', updatedInput: input };
    };
  }
}
