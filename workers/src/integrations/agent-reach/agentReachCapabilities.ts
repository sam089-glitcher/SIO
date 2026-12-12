import {
  AGENT_REACH_CAPABILITY_MATRIX,
  AgentReachChannelHealthSnapshot,
  AgentReachOperation,
  PLATFORM_TO_AGENT_REACH,
  PlatformCapabilitySpec,
  PlatformCapabilityStatus,
  SocialPlatform,
  assessTaskPlatformCapability,
} from '@sio/shared';
import { AgentReachIntegrationError } from './agentReachErrors';

export {
  AGENT_REACH_CAPABILITY_MATRIX,
  PLATFORM_TO_AGENT_REACH,
  assessTaskPlatformCapability,
};

export interface RuntimePlatformCapabilityReport extends PlatformCapabilitySpec {
  runtimeStatus: PlatformCapabilityStatus;
  doctorStatus?: string;
  installed: boolean;
  problems: string[];
  hint?: string | null;
}

/**
 * Verifies against the verified Agent Reach capability matrix before executing
 * a CLI action. Rejects explicitly unsupported operations cleanly rather than
 * allowing empty or misleading results.
 */
export function assertOperationSupported(
  platform: SocialPlatform,
  operation: AgentReachOperation
): void {
  const spec = AGENT_REACH_CAPABILITY_MATRIX[platform];
  const op = spec.operations.find((o) => o.operation === operation);
  if (!op || op.status === 'UNSUPPORTED') {
    throw new AgentReachIntegrationError({
      code: 'UNSUPPORTED_OPERATION',
      channel: spec.channel,
      action: operation,
      message: `${platform} operation "${operation}" is unsupported by Agent Reach v1.6.1.`,
      hint: op?.notes || spec.limitations.join(' '),
      authRequired: false,
      collectionStatus: 'NOT_VERIFIED',
      loginStatus: 'LOGGED_IN',
      sessionStatus: 'NONE',
      capabilityStatus: 'UNSUPPORTED',
    });
  }
}

export function combineCapabilitiesWithHealth(
  channelHealth: AgentReachChannelHealthSnapshot[]
): RuntimePlatformCapabilityReport[] {
  const byPlatform = new Map(channelHealth.map((c) => [c.platform, c]));
  return (Object.keys(AGENT_REACH_CAPABILITY_MATRIX) as SocialPlatform[]).map((platform) => {
    const spec = AGENT_REACH_CAPABILITY_MATRIX[platform];
    const health = byPlatform.get(platform);
    return {
      ...spec,
      runtimeStatus: health
        ? health.capabilityStatus
        : spec.level === 'experimental'
          ? 'EXPERIMENTAL'
          : 'AUTHENTICATION_REQUIRED',
      doctorStatus: health?.doctorStatus,
      installed: health ? health.installed : false,
      problems: health?.problems || [],
      hint: health?.hint,
    };
  });
}
