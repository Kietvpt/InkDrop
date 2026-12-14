import type {
  AgentTriggerPayload,
  AgentTriggerResult,
  IAgentTrigger,
} from '@inkdrop/protocol';

export class NoopAgentTrigger implements IAgentTrigger {
  public readonly id = 'noop-plan-only';

  async trigger(payload: AgentTriggerPayload): Promise<AgentTriggerResult> {
    return {
      triggered: false,
      mode: payload.mode ?? 'plan-only',
      detail: 'Agent trigger stub (SDD-003 will wire Aevum Inbox & Antigravity Plan-Only CLI)',
    };
  }
}
