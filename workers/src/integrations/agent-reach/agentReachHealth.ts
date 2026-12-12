import { Prisma, PrismaClient } from '@prisma/client';
import {
  AGENT_REACH_CAPABILITY_MATRIX,
  AgentReachChannelHealthSnapshot,
  AgentReachChannelName,
  CollectionStatus,
  ConnectionStatus,
  LoginStatus,
  PLATFORM_TO_AGENT_REACH,
  PlatformCapabilityStatus,
  SessionStatus,
  SocialPlatform,
  classifyAgentReachError,
  mapAgentReachDoctorToSioState,
  safeErrorForDatabase,
} from '@sio/shared';
import { AgentReachClient, defaultAgentReachClient } from './agentReachClient';
import {
  AgentReachBrowserStatusResult,
  AgentReachCheckEntry,
  AgentReachDoctorChannelEntry,
  AgentReachHealthSummary,
} from './agentReachTypes';

const TARGET_PLATFORMS: SocialPlatform[] = ['REDDIT', 'X', 'INSTAGRAM', 'LINKEDIN'];

function mapDoctorStatusToSio(
  platform: SocialPlatform,
  doctorEntry: AgentReachDoctorChannelEntry | undefined,
  liveResults: AgentReachCheckEntry[]
) {
  return mapAgentReachDoctorToSioState(platform, doctorEntry, liveResults);
}

/**
 * Inspects Agent Reach CLI installation, browser status, and per-platform channel
 * health, then synchronizes honest status fields to SIO `PlatformConnection` rows.
 */
export class AgentReachHealthService {
  constructor(private readonly client: AgentReachClient = defaultAgentReachClient) {}

  async getHealthSummary(options: {
    runLiveCheck?: boolean;
    platforms?: SocialPlatform[];
    timeoutSeconds?: number;
  } = {}): Promise<AgentReachHealthSummary> {
    const checkedAt = new Date().toISOString();
    let binaryPath: string | null = null;

    try {
      binaryPath = this.client.resolveBinaryPath();
    } catch (err) {
      return {
        installed: false,
        version: null,
        binaryPath: null,
        checkedAt,
        browser: null,
        rawError: err instanceof Error ? err.message : String(err),
        channels: TARGET_PLATFORMS.map((platform) => {
          const spec = AGENT_REACH_CAPABILITY_MATRIX[platform];
          return {
            platform,
            channel: spec.channel,
            installed: false,
            doctorStatus: 'cli_missing',
            capabilityStatus: 'UPSTREAM_ERROR',
            problems: [err instanceof Error ? err.message : 'Agent Reach CLI not installed'],
            hint: 'Install official Agent Reach using `uv tool install`.',
            checkedAt: null,
            verifiedActions: [],
            regressed: false,
            lastErrorCode: 'CLI_NOT_FOUND',
            lastErrorMessage: err instanceof Error ? err.message : String(err),
          };
        }),
      };
    }

    const platforms = options.platforms && options.platforms.length > 0 ? options.platforms : TARGET_PLATFORMS;
    const channelNames = platforms.map((p) => PLATFORM_TO_AGENT_REACH[p]);

    let liveCheckResults: AgentReachCheckEntry[] = [];
    if (options.runLiveCheck) {
      try {
        const checkEnv = await this.client.check(channelNames, {
          searchOnly: true,
          timeoutSeconds: options.timeoutSeconds || 45,
        });
        liveCheckResults = checkEnv.results || [];
      } catch {
        // Keep empty and fall back to updated/local doctor diagnostics
      }
    }

    let doctorResult = null;
    let browser: AgentReachBrowserStatusResult | null = null;
    let rawError: string | null = null;

    try {
      const [docEnv, browserEnv] = await Promise.all([
        this.client.doctor(),
        this.client.browserStatus().catch(() => null),
      ]);
      doctorResult = docEnv.result;
      browser = browserEnv?.result || null;
      const version = doctorResult?.version || null;
      const byChannel = new Map((doctorResult?.channels || []).map((c) => [c.channel, c]));

      const channels: AgentReachChannelHealthSnapshot[] = platforms.map((platform) => {
        const channel = PLATFORM_TO_AGENT_REACH[platform];
        const doctorEntry = byChannel.get(channel);
        const platformChecks = liveCheckResults.filter((r) => r.channel === channel);
        const mapped = mapDoctorStatusToSio(platform, doctorEntry, platformChecks);
        return {
          platform,
          channel,
          installed: Boolean(doctorEntry && doctorEntry.status !== 'not_added'),
          doctorStatus: doctorEntry?.status || 'unknown',
          capabilityStatus: mapped.capabilityStatus,
          problems: doctorEntry?.problems || [],
          hint: doctorEntry?.hint || null,
          checkedAt: doctorEntry?.checked_at || checkedAt,
          verifiedActions: doctorEntry?.verified_actions || [],
          regressed: Boolean(doctorEntry?.regressed),
          lastErrorCode: mapped.lastErrorCode,
          lastErrorMessage: mapped.lastErrorMessage,
        };
      });

      return {
        installed: true,
        version,
        binaryPath,
        checkedAt,
        browser,
        channels,
        rawError,
      };
    } catch (err) {
      rawError = err instanceof Error ? err.message : String(err);
      return {
        installed: true,
        version: null,
        binaryPath,
        checkedAt,
        browser: null,
        rawError,
        channels: platforms.map((platform) => ({
          platform,
          channel: PLATFORM_TO_AGENT_REACH[platform],
          installed: false,
          doctorStatus: 'error',
          capabilityStatus: 'UPSTREAM_ERROR',
          problems: [rawError || 'Failed to inspect Agent Reach health.'],
          hint: 'Run `agent-reach doctor` to inspect tool status.',
          checkedAt,
          verifiedActions: [],
          regressed: false,
          lastErrorCode: 'UPSTREAM_BROKEN',
          lastErrorMessage: rawError,
        })),
      };
    }
  }

  async syncOrganisationConnections(
    prisma: PrismaClient,
    organisationId: string,
    options: { runLiveCheck?: boolean; platforms?: SocialPlatform[]; timeoutSeconds?: number } = {}
  ): Promise<AgentReachHealthSummary> {
    const summary = await this.getHealthSummary(options);
    let liveCheckResults: AgentReachCheckEntry[] = [];
    if (options.runLiveCheck && summary.installed) {
      const targetChannels: AgentReachChannelName[] = (options.platforms || TARGET_PLATFORMS).map(
        (p) => PLATFORM_TO_AGENT_REACH[p]
      );
      try {
        const res = await this.client.check(targetChannels, {
          searchOnly: false,
          timeoutSeconds: options.timeoutSeconds || 45,
        });
        liveCheckResults = res.results || [];
      } catch {
        // Retain doctor output already captured in summary
      }
    }

    const refreshed =
      options.runLiveCheck && summary.installed ? await this.getHealthSummary({ platforms: options.platforms }) : summary;

    let docByChannel = new Map<string, AgentReachDoctorChannelEntry>();
    if (refreshed.installed) {
      try {
        const doc = await this.client.doctor();
        docByChannel = new Map((doc.result?.channels || []).map((c) => [c.channel, c]));
      } catch {
        // non-fatal
      }
    }

    for (const ch of refreshed.channels) {
      const docEntry = docByChannel.get(ch.channel);
      const platformChecks = liveCheckResults.filter((r) => r.channel === ch.channel);
      const mapped = mapDoctorStatusToSio(ch.platform, docEntry, platformChecks);
      const spec = AGENT_REACH_CAPABILITY_MATRIX[ch.platform];

      await prisma.platformConnection.upsert({
        where: {
          organisationId_platform: {
            organisationId,
            platform: ch.platform,
          },
        },
        update: {
          accessMode: 'agent_reach',
          status: mapped.connectionStatus,
          loginStatus: mapped.loginStatus,
          sessionStatus: mapped.sessionStatus,
          collectionVerified: mapped.collectionVerified,
          collectionStatus: mapped.collectionStatus,
          capabilityStatus: mapped.capabilityStatus,
          lastDiagnosticAt: new Date(refreshed.checkedAt),
          lastSessionCheckAt: new Date(refreshed.checkedAt),
          lastError: mapped.lastErrorMessage
            ? safeErrorForDatabase(mapped.lastErrorMessage)
            : null,
          permissions: ch.verifiedActions || [],
          metadata: {
            source: 'agent_reach',
            version: refreshed.version,
            channel: ch.channel,
            doctorStatus: ch.doctorStatus,
            browserBackend: refreshed.browser?.backend || null,
            opencliConnected: refreshed.browser?.opencli_connected ?? null,
            lastErrorCode: mapped.lastErrorCode,
            hint: ch.hint || null,
            verifiedActions: ch.verifiedActions || [],
          } as Prisma.InputJsonValue,
        },
        create: {
          organisationId,
          platform: ch.platform,
          accessMode: 'agent_reach',
          officialWebsiteUrl: spec.officialUrl,
          status: mapped.connectionStatus,
          loginStatus: mapped.loginStatus,
          sessionStatus: mapped.sessionStatus,
          collectionVerified: mapped.collectionVerified,
          collectionStatus: mapped.collectionStatus,
          capabilityStatus: mapped.capabilityStatus,
          lastDiagnosticAt: new Date(refreshed.checkedAt),
          lastSessionCheckAt: new Date(refreshed.checkedAt),
          lastError: mapped.lastErrorMessage
            ? safeErrorForDatabase(mapped.lastErrorMessage)
            : null,
          permissions: ch.verifiedActions || [],
          metadata: {
            source: 'agent_reach',
            version: refreshed.version,
            channel: ch.channel,
            doctorStatus: ch.doctorStatus,
            browserBackend: refreshed.browser?.backend || null,
            opencliConnected: refreshed.browser?.opencli_connected ?? null,
            lastErrorCode: mapped.lastErrorCode,
            hint: ch.hint || null,
            verifiedActions: ch.verifiedActions || [],
          } as Prisma.InputJsonValue,
        },
      });
    }

    return refreshed;
  }
}

export const defaultAgentReachHealthService = new AgentReachHealthService();
