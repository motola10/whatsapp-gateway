/**
 * Port interface for the Claude agent session (AR-PORTS, D1).
 * Only the adapter (`claude-agent.adapter.ts`) and the module may import
 * from `@anthropic-ai/claude-agent-sdk`. All other tiers depend on this token.
 */
export interface AgentSession {
  runTurn(jid: string, message: string, instance: string): Promise<string>;
}

/** DI token for the AgentSession port (AR-NAMING, NODE-NEST-3). */
export const AGENT_SESSION = 'AGENT_SESSION';
