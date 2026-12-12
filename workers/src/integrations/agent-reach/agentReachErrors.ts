import {
  AgentReachChannelName,
  AgentReachErrorCode,
  CollectionStatus,
  LoginStatus,
  PlatformCapabilityStatus,
  SessionStatus,
  classifyAgentReachError,
} from '@sio/shared';

export interface AgentReachErrorOptions {
  code: AgentReachErrorCode;
  rawCode?: string;
  message: string;
  hint?: string | null;
  channel?: AgentReachChannelName | string;
  action?: string;
  exitCode?: number | null;
  stderr?: string;
  authRequired?: boolean;
  collectionStatus?: CollectionStatus;
  loginStatus?: LoginStatus;
  sessionStatus?: SessionStatus;
  capabilityStatus?: PlatformCapabilityStatus;
}

/**
 * Typed error representing failures from Agent Reach CLI invocation,
 * missing runtime/setup, unsupported platform operations, or upstream blocks.
 */
export class AgentReachIntegrationError extends Error {
  public readonly code: AgentReachErrorCode;
  public readonly rawCode?: string;
  public readonly hint?: string | null;
  public readonly channel?: string;
  public readonly action?: string;
  public readonly exitCode?: number | null;
  public readonly stderr?: string;
  public readonly authRequired: boolean;
  public readonly collectionStatus: CollectionStatus;
  public readonly loginStatus: LoginStatus;
  public readonly sessionStatus: SessionStatus;
  public readonly capabilityStatus: PlatformCapabilityStatus;

  constructor(opts: AgentReachErrorOptions) {
    super(opts.message);
    this.name = 'AgentReachIntegrationError';
    this.code = opts.code;
    this.rawCode = opts.rawCode;
    this.hint = opts.hint;
    this.channel = opts.channel;
    this.action = opts.action;
    this.exitCode = opts.exitCode;
    this.stderr = opts.stderr;
    this.authRequired = Boolean(opts.authRequired);
    this.collectionStatus = opts.collectionStatus || 'NOT_VERIFIED';
    this.loginStatus = opts.loginStatus || 'DISCONNECTED';
    this.sessionStatus = opts.sessionStatus || 'ERROR';
    this.capabilityStatus = opts.capabilityStatus || 'UPSTREAM_ERROR';
  }

  static fromUpstreamError(params: {
    rawCode?: string | null;
    message: string;
    hint?: string | null;
    channel?: string;
    action?: string;
    exitCode?: number | null;
    stderr?: string;
  }): AgentReachIntegrationError {
    const classified = classifyAgentReachError(params.rawCode, params.message);
    return new AgentReachIntegrationError({
      code: classified.normalizedCode,
      rawCode: params.rawCode || undefined,
      message: params.message,
      hint: params.hint,
      channel: params.channel,
      action: params.action,
      exitCode: params.exitCode,
      stderr: params.stderr,
      authRequired: classified.authRequired,
      collectionStatus: classified.collectionStatus,
      loginStatus: classified.loginStatus,
      sessionStatus: classified.sessionStatus,
      capabilityStatus: classified.capabilityStatus,
    });
  }
}
