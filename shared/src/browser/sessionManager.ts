import fs from 'fs';
import path from 'path';
import { PrismaClient } from '@prisma/client';
import { Browser, BrowserContext, chromium, Page } from 'playwright';
import { decryptSecret, encryptSecret } from '../crypto';
import { safeErrorForDatabase } from '../text';
import {
  BrowserSessionConnector,
  CollectionStatus,
  ConnectorFetchResult,
  ConnectionStatus,
  LoginStatus,
  PlatformSearchParams,
  SessionInspectionResult,
  SessionStatus,
  SocialPlatform,
} from '../types';

export type StorageStatePayload = Awaited<ReturnType<BrowserContext['storageState']>>;

export interface ActiveInteractiveSession {
  key: string;
  organisationId: string;
  platform: SocialPlatform;
  mode: 'embedded' | 'desktop';
  browser: Browser;
  context: BrowserContext;
  page: Page;
  startedAt: Date;
}

export type BrowserInteractionInput =
  | { type: 'click'; x: number; y: number }
  | { type: 'type'; text: string }
  | { type: 'paste'; text: string }
  | { type: 'press'; key: string }
  | { type: 'scroll'; deltaY: number; deltaX?: number }
  | { type: 'back' }
  | { type: 'reload' }
  | { type: 'goto'; url: string };

export class SessionAuthRequiredError extends Error {
  public readonly loginStatus: LoginStatus;
  public readonly sessionStatus: SessionStatus;
  public readonly collectionStatus: CollectionStatus;

  constructor(
    message: string,
    loginStatus: LoginStatus,
    sessionStatus: SessionStatus,
    collectionStatus: CollectionStatus
  ) {
    super(message);
    this.name = 'SessionAuthRequiredError';
    this.loginStatus = loginStatus;
    this.sessionStatus = sessionStatus;
    this.collectionStatus = collectionStatus;
  }
}

export function deriveConnectionStatus(inspection: SessionInspectionResult): ConnectionStatus {
  if (inspection.sessionStatus === 'ACTIVE' && inspection.loginStatus === 'LOGGED_IN') {
    return inspection.collectionVerified ? 'CONNECTED' : 'PENDING_APPROVAL';
  }
  if (
    inspection.loginStatus === 'EXPIRED' ||
    inspection.loginStatus === 'CHALLENGE_REQUIRED' ||
    inspection.sessionStatus === 'REAUTH_REQUIRED' ||
    inspection.sessionStatus === 'EXPIRED'
  ) {
    return 'ERROR';
  }
  if (inspection.loginStatus === 'AWAITING_MANUAL_LOGIN') {
    return 'PENDING_APPROVAL';
  }
  return 'DISCONNECTED';
}

export class BrowserSessionManager {
  private readonly profileRoot: string;
  private readonly encryptionKey: string;
  private readonly activeInteractive = new Map<string, ActiveInteractiveSession>();

  constructor(options?: { profileRoot?: string; encryptionKey?: string }) {
    this.profileRoot =
      options?.profileRoot ||
      process.env.SIO_PROFILE_DIR ||
      path.resolve(process.cwd(), '.sio-browser-profiles');
    this.encryptionKey =
      options?.encryptionKey ||
      process.env.ENCRYPTION_KEY ||
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  }

  getProfileDir(organisationId: string, platform: SocialPlatform): string {
    const safeOrg = organisationId.replace(/[^a-zA-Z0-9_-]/g, '');
    const safePlat = platform.toLowerCase().replace(/[^a-z0-9_-]/g, '');
    return path.join(this.profileRoot, safeOrg, safePlat);
  }

  getEncryptedProfilePath(organisationId: string, platform: SocialPlatform): string {
    return path.join(this.getProfileDir(organisationId, platform), 'session.enc');
  }

  hasInteractiveWindow(organisationId: string, platform: SocialPlatform): boolean {
    return this.activeInteractive.has(`${organisationId}:${platform}`);
  }

  private ensureAccessControlledDir(dirPath: string): void {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(dirPath, 0o700);
    } catch {
      // Windows ACLs handle user ownership
    }
  }

  saveEncryptedSessionToDisk(
    organisationId: string,
    platform: SocialPlatform,
    storageState: StorageStatePayload
  ): string {
    const dir = this.getProfileDir(organisationId, platform);
    this.ensureAccessControlledDir(dir);
    const filePath = this.getEncryptedProfilePath(organisationId, platform);
    const cipher = encryptSecret(JSON.stringify(storageState), this.encryptionKey);
    fs.writeFileSync(filePath, cipher, { encoding: 'utf8', mode: 0o600 });
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // noop on Windows
    }
    return cipher;
  }

  loadEncryptedSessionFromDisk(
    organisationId: string,
    platform: SocialPlatform
  ): StorageStatePayload | undefined {
    const filePath = this.getEncryptedProfilePath(organisationId, platform);
    if (!fs.existsSync(filePath)) return undefined;
    try {
      const cipher = fs.readFileSync(filePath, 'utf8');
      return JSON.parse(decryptSecret(cipher, this.encryptionKey)) as StorageStatePayload;
    } catch {
      return undefined;
    }
  }

  decryptSessionState(encrypted?: string | null): StorageStatePayload | undefined {
    if (!encrypted) return undefined;
    try {
      return JSON.parse(decryptSecret(encrypted, this.encryptionKey)) as StorageStatePayload;
    } catch {
      return undefined;
    }
  }

  async launchBrowser(headless: boolean): Promise<Browser> {
    if (!headless && process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
      throw new Error(
        'HEADLESS_DISPLAY_UNAVAILABLE: Desktop window requires a graphical display; use the embedded Live Browser View instead.'
      );
    }

    const commonArgs = [
      '--disable-blink-features=AutomationControlled',
      '--no-sandbox',
    ];

    try {
      return await chromium.launch({ headless, args: commonArgs });
    } catch (primaryErr) {
      for (const channel of ['msedge', 'chrome'] as const) {
        try {
          return await chromium.launch({ headless, channel, args: commonArgs });
        } catch {
          // try next installed browser
        }
      }
      throw new Error(
        `Failed to launch Playwright Chromium, Edge, or Chrome: ${
          primaryErr instanceof Error ? primaryErr.message : String(primaryErr)
        }`
      );
    }
  }

  private async createControlledContext(
    browser: Browser,
    storageState?: StorageStatePayload
  ): Promise<BrowserContext> {
    const context = await browser.newContext({
      ...(storageState ? { storageState } : {}),
      viewport: { width: 1280, height: 800 },
      locale: 'en-US',
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    });
    context.setDefaultTimeout(10000);
    context.setDefaultNavigationTimeout(35000);
    return context;
  }

  private async resolveStoredState(
    prisma: PrismaClient,
    organisationId: string,
    platform: SocialPlatform
  ): Promise<{
    storageState?: StorageStatePayload;
    recordId?: string;
    accountLabel?: string | null;
  }> {
    const record = await prisma.platformConnection.findUnique({
      where: { organisationId_platform: { organisationId, platform } },
      select: { id: true, encryptedSessionState: true, accountLabel: true },
    });

    const fromDb = this.decryptSessionState(record?.encryptedSessionState);
    if (fromDb) {
      return { storageState: fromDb, recordId: record?.id, accountLabel: record?.accountLabel };
    }
    const fromDisk = this.loadEncryptedSessionFromDisk(organisationId, platform);
    return { storageState: fromDisk, recordId: record?.id, accountLabel: record?.accountLabel };
  }

  /**
   * Opens the official platform website inside a controlled Playwright browser session.
   * Defaults to 'embedded' mode so the user can log in directly inside the SIO web modal
   * across all environments (Windows, background daemons, Docker), with optional 'desktop' mode.
   */
  async openManualLoginWindow(
    prisma: PrismaClient,
    connector: BrowserSessionConnector<Page>,
    organisationId: string,
    options?: { targetUrl?: string; accountLabel?: string; mode?: 'embedded' | 'desktop' }
  ): Promise<{ launched: true; mode: 'embedded' | 'desktop'; url: string; message: string }> {
    const mode = options?.mode || 'embedded';
    const key = `${organisationId}:${connector.platform}`;
    const existing = this.activeInteractive.get(key);
    const targetUrl = options?.targetUrl || connector.loginUrl;

    if (existing) {
      if (existing.mode === mode) {
        try {
          if (options?.targetUrl) {
            await existing.page.goto(options.targetUrl, {
              waitUntil: 'domcontentloaded',
              timeout: 25000,
            });
          }
          if (mode === 'desktop') {
            await existing.page.bringToFront();
          }
          return {
            launched: true,
            mode,
            url: existing.page.url(),
            message: `Controlled browser session is ready for ${connector.displayName}. Sign in manually, then click Verify & Save Session.`,
          };
        } catch {
          this.activeInteractive.delete(key);
          await existing.browser.close().catch(() => {});
        }
      } else {
        this.activeInteractive.delete(key);
        await existing.browser.close().catch(() => {});
      }
    }

    const { storageState } = await this.resolveStoredState(
      prisma,
      organisationId,
      connector.platform
    );

    const browser = await this.launchBrowser(mode === 'embedded');
    const context = await this.createControlledContext(browser, storageState);
    const page = await context.newPage();

    const sessionEntry: ActiveInteractiveSession = {
      key,
      organisationId,
      platform: connector.platform,
      mode,
      browser,
      context,
      page,
      startedAt: new Date(),
    };
    this.activeInteractive.set(key, sessionEntry);

    await prisma.platformConnection.upsert({
      where: {
        organisationId_platform: { organisationId, platform: connector.platform },
      },
      update: {
        status: 'PENDING_APPROVAL',
        accessMode: 'browser_session',
        loginStatus: 'AWAITING_MANUAL_LOGIN',
        sessionStatus: storageState ? 'ACTIVE' : 'NONE',
        officialWebsiteUrl: connector.officialUrl,
        profileDirKey: `${organisationId}/${connector.platform.toLowerCase()}`,
        accountLabel: options?.accountLabel,
        lastError: null,
        deletedAt: null,
      },
      create: {
        organisationId,
        platform: connector.platform,
        status: 'PENDING_APPROVAL',
        accessMode: 'browser_session',
        loginStatus: 'AWAITING_MANUAL_LOGIN',
        sessionStatus: 'NONE',
        officialWebsiteUrl: connector.officialUrl,
        profileDirKey: `${organisationId}/${connector.platform.toLowerCase()}`,
        accountLabel: options?.accountLabel,
      },
    });

    const snapshotTimer = setInterval(async () => {
      try {
        const state = await context.storageState();
        if (state.cookies.length > 0) {
          const cipher = this.saveEncryptedSessionToDisk(
            organisationId,
            connector.platform,
            state
          );
          await prisma.platformConnection.updateMany({
            where: { organisationId, platform: connector.platform },
            data: { encryptedSessionState: cipher },
          });
        }
      } catch {
        // context closed
      }
    }, 3000);

    browser.on('disconnected', () => {
      clearInterval(snapshotTimer);
      this.activeInteractive.delete(key);
    });

    page.on('close', async () => {
      clearInterval(snapshotTimer);
      try {
        const state = await context.storageState();
        if (state.cookies.length > 0) {
          const cipher = this.saveEncryptedSessionToDisk(
            organisationId,
            connector.platform,
            state
          );
          await prisma.platformConnection.updateMany({
            where: { organisationId, platform: connector.platform },
            data: { encryptedSessionState: cipher },
          });
        }
      } catch {
        // ignore if already disposed
      }
      this.activeInteractive.delete(key);
      await browser.close().catch(() => {});
    });

    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});

    return {
      launched: true,
      mode,
      url: page.url() || targetUrl,
      message: `Opened ${connector.displayName} in the controlled browser. Complete your company sign-in manually, then click Verify & Save Session.`,
    };
  }

  async getInteractiveFrame(
    organisationId: string,
    platform: SocialPlatform
  ): Promise<{
    url: string;
    title: string;
    imageBase64: string;
    width: number;
    height: number;
  }> {
    const active = this.activeInteractive.get(`${organisationId}:${platform}`);
    if (!active) {
      throw new Error('No active browser session window is open for this platform.');
    }
    const buf = await active.page.screenshot({ type: 'jpeg', quality: 65 });
    const title = await active.page.title().catch(() => platform);
    return {
      url: active.page.url(),
      title,
      imageBase64: buf.toString('base64'),
      width: 1280,
      height: 800,
    };
  }

  async startScreencast(
    organisationId: string,
    platform: SocialPlatform,
    onFrame: (frame: { url: string; imageBase64: string; width: number; height: number }) => void
  ): Promise<() => Promise<void>> {
    const active = this.activeInteractive.get(`${organisationId}:${platform}`);
    if (!active) {
      throw new Error('No active browser session window is open for this platform.');
    }

    // Send an immediate initial frame so modal renders right away
    try {
      const first = await active.page.screenshot({ type: 'jpeg', quality: 65 });
      onFrame({
        url: active.page.url(),
        imageBase64: first.toString('base64'),
        width: 1280,
        height: 800,
      });
    } catch {
      // ignore if page still loading
    }

    const cdp = await active.context.newCDPSession(active.page);
    let stopped = false;

    const frameHandler = async (params: { data: string; sessionId: number }) => {
      if (stopped) return;
      await cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
      onFrame({
        url: active.page.url(),
        imageBase64: params.data,
        width: 1280,
        height: 800,
      });
    };

    cdp.on('Page.screencastFrame', frameHandler);
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 65,
      maxWidth: 1280,
      maxHeight: 800,
      everyNthFrame: 1,
    });

    return async () => {
      if (stopped) return;
      stopped = true;
      cdp.off('Page.screencastFrame', frameHandler);
      await cdp.send('Page.stopScreencast').catch(() => {});
      await cdp.detach().catch(() => {});
    };
  }

  async interactWithPage(
    organisationId: string,
    platform: SocialPlatform,
    connector: BrowserSessionConnector<Page>,
    action: BrowserInteractionInput
  ): Promise<void> {
    const active = this.activeInteractive.get(`${organisationId}:${platform}`);
    if (!active) {
      throw new Error('No active browser session window is open for this platform.');
    }

    const page = active.page;
    if (action.type === 'click') {
      await page.mouse.click(Math.round(action.x), Math.round(action.y));
    } else if (action.type === 'type') {
      await page.keyboard.type(action.text, { delay: 0 });
    } else if (action.type === 'paste') {
      await page.keyboard.insertText(action.text);
    } else if (action.type === 'press') {
      await page.keyboard.press(action.key);
    } else if (action.type === 'scroll') {
      await page.mouse.wheel(action.deltaX || 0, action.deltaY);
    } else if (action.type === 'back') {
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    } else if (action.type === 'reload') {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
    } else if (action.type === 'goto') {
      const targetHost = new URL(action.url).hostname;
      const officialHost = new URL(connector.officialUrl).hostname.replace(/^www\./, '');
      if (targetHost !== officialHost && !targetHost.endsWith(`.${officialHost}`)) {
        throw new Error(`Navigation restricted to ${officialHost} domain.`);
      }
      await page.goto(action.url, { waitUntil: 'domcontentloaded', timeout: 25000 });
    }
  }

  async closeInteractiveWindow(
    prisma: PrismaClient,
    connector: BrowserSessionConnector<Page>,
    organisationId: string,
    verifyAfterSave = true
  ): Promise<SessionInspectionResult | null> {
    const key = `${organisationId}:${connector.platform}`;
    const active = this.activeInteractive.get(key);
    if (!active) return null;

    let inspection: SessionInspectionResult | null = null;
    try {
      const state = await active.context.storageState();
      if (state.cookies.length > 0) {
        const cipher = this.saveEncryptedSessionToDisk(
          organisationId,
          connector.platform,
          state
        );
        await prisma.platformConnection.updateMany({
          where: { organisationId, platform: connector.platform },
          data: { encryptedSessionState: cipher },
        });
      }
      if (verifyAfterSave) {
        inspection = await connector.inspectSession(active.page, true);
        await this.persistInspection(prisma, organisationId, connector, inspection);
      }
    } finally {
      this.activeInteractive.delete(key);
      await active.browser.close().catch(() => {});
    }

    return inspection;
  }

  async verifySessionHealth(
    prisma: PrismaClient,
    connector: BrowserSessionConnector<Page>,
    organisationId: string,
    verifyCollection = true
  ): Promise<SessionInspectionResult> {
    const key = `${organisationId}:${connector.platform}`;
    const active = this.activeInteractive.get(key);
    let storageState: StorageStatePayload | undefined;

    if (active) {
      try {
        storageState = await active.context.storageState();
        const cipher = this.saveEncryptedSessionToDisk(
          organisationId,
          connector.platform,
          storageState
        );
        await prisma.platformConnection.updateMany({
          where: { organisationId, platform: connector.platform },
          data: { encryptedSessionState: cipher },
        });
        const inspection = await connector.inspectSession(active.page, verifyCollection);
        await this.persistInspection(prisma, organisationId, connector, inspection);
        return inspection;
      } catch {
        // fallback to headless check below
      }
    }

    const resolved = await this.resolveStoredState(prisma, organisationId, connector.platform);
    storageState = resolved.storageState;

    if (!storageState || storageState.cookies.length === 0) {
      const emptyInspection: SessionInspectionResult = {
        loginStatus: 'DISCONNECTED',
        sessionStatus: 'NONE',
        collectionVerified: false,
        collectionStatus: 'NOT_VERIFIED',
        permissions: [],
        errorMessage: 'No saved browser session found. Click Connect Account to sign in manually.',
        checkedAt: new Date().toISOString(),
      };
      await this.persistInspection(prisma, organisationId, connector, emptyInspection);
      return emptyInspection;
    }

    const browser = await this.launchBrowser(true);
    try {
      const context = await this.createControlledContext(browser, storageState);
      const page = await context.newPage();
      const inspection = await connector.inspectSession(page, verifyCollection);

      const refreshedState = await context.storageState();
      const cipher = this.saveEncryptedSessionToDisk(
        organisationId,
        connector.platform,
        refreshedState
      );
      await prisma.platformConnection.updateMany({
        where: { organisationId, platform: connector.platform },
        data: { encryptedSessionState: cipher },
      });

      await this.persistInspection(prisma, organisationId, connector, inspection);

      if (
        inspection.sessionStatus === 'EXPIRED' ||
        inspection.sessionStatus === 'REAUTH_REQUIRED'
      ) {
        await prisma.notification.create({
          data: {
            organisationId,
            title: `${connector.displayName} Session Requires Re-Authentication`,
            message: safeErrorForDatabase(
              inspection.errorMessage ||
              `Browser session for ${connector.displayName} expired or requires manual verification. Open Platforms to sign in again.`
            ),
            severity: 'warning',
            linkUrl: '/platforms',
          },
        });
      }

      return inspection;
    } finally {
      await browser.close().catch(() => {});
    }
  }

  private async persistInspection(
    prisma: PrismaClient,
    organisationId: string,
    connector: BrowserSessionConnector<Page>,
    inspection: SessionInspectionResult
  ): Promise<void> {
    const connStatus = deriveConnectionStatus(inspection);
    await prisma.platformConnection.upsert({
      where: {
        organisationId_platform: { organisationId, platform: connector.platform },
      },
      update: {
        status: connStatus,
        accessMode: 'browser_session',
        loginStatus: inspection.loginStatus,
        sessionStatus: inspection.sessionStatus,
        collectionVerified: inspection.collectionVerified,
        collectionStatus: inspection.collectionStatus,
        officialWebsiteUrl: connector.officialUrl,
        accountLabel: inspection.accountLabel || undefined,
        permissions: inspection.permissions,
        lastSessionCheckAt: new Date(inspection.checkedAt),
        lastError: inspection.errorMessage ? safeErrorForDatabase(inspection.errorMessage) : null,
        deletedAt: null,
      },
      create: {
        organisationId,
        platform: connector.platform,
        status: connStatus,
        accessMode: 'browser_session',
        loginStatus: inspection.loginStatus,
        sessionStatus: inspection.sessionStatus,
        collectionVerified: inspection.collectionVerified,
        collectionStatus: inspection.collectionStatus,
        officialWebsiteUrl: connector.officialUrl,
        accountLabel: inspection.accountLabel || undefined,
        permissions: inspection.permissions,
        lastSessionCheckAt: new Date(inspection.checkedAt),
        lastError: inspection.errorMessage ? safeErrorForDatabase(inspection.errorMessage) : null,
      },
    });
  }

  async collectWithSession(
    prisma: PrismaClient,
    connector: BrowserSessionConnector<Page>,
    organisationId: string,
    params: PlatformSearchParams
  ): Promise<ConnectorFetchResult> {
    const { storageState } = await this.resolveStoredState(
      prisma,
      organisationId,
      connector.platform
    );

    if (!storageState || storageState.cookies.length === 0) {
      throw new SessionAuthRequiredError(
        `${connector.displayName} has no active browser session. Connect the company account manually first.`,
        'DISCONNECTED',
        'NONE',
        'NOT_VERIFIED'
      );
    }

    const browser = await this.launchBrowser(true);
    try {
      const context = await this.createControlledContext(browser, storageState);
      const page = await context.newPage();

      const inspection = await connector.inspectSession(page, false);
      await this.persistInspection(prisma, organisationId, connector, inspection);

      if (inspection.loginStatus !== 'LOGGED_IN' || inspection.sessionStatus !== 'ACTIVE') {
        await prisma.notification.create({
          data: {
            organisationId,
            title: `${connector.displayName} Manual Re-Login Needed`,
            message: safeErrorForDatabase(
              inspection.errorMessage ||
              `Session expired or hit a platform challenge (${inspection.loginStatus}). Manual sign-in required.`
            ),
            severity: 'warning',
            linkUrl: '/platforms',
          },
        });
        throw new SessionAuthRequiredError(
          inspection.errorMessage ||
            `${connector.displayName} session is ${inspection.sessionStatus} (${inspection.loginStatus}). Manual re-authentication required.`,
          inspection.loginStatus,
          inspection.sessionStatus,
          inspection.collectionStatus
        );
      }

      let collectionTimeout: NodeJS.Timeout | undefined;
      let result: ConnectorFetchResult;
      try {
        try {
          result = await Promise.race([
            connector.fetchContentWithPage(page, params),
            new Promise<never>((_, reject) => {
              collectionTimeout = setTimeout(
                () => reject(new Error(`${connector.displayName} collection exceeded the 120 second time limit.`)),
                120000
              );
            }),
          ]);
        } catch (err) {
          if (err instanceof SessionAuthRequiredError) {
            const challenge: SessionInspectionResult = {
              loginStatus: err.loginStatus, sessionStatus: err.sessionStatus,
              collectionVerified: false, collectionStatus: err.collectionStatus,
              permissions: ['browser_session'], errorMessage: safeErrorForDatabase(err), checkedAt: new Date().toISOString(),
            };
            await this.persistInspection(prisma, organisationId, connector, challenge);
            await prisma.notification.create({
              data: { organisationId, title: `${connector.displayName} Manual Check Required`, message: safeErrorForDatabase(err), severity: 'warning', linkUrl: '/platforms' },
            }).catch(() => undefined);
          }
          throw err;
        }
      } finally {
        if (collectionTimeout) clearTimeout(collectionTimeout);
      }

      const updatedState = await context.storageState();
      const cipher = this.saveEncryptedSessionToDisk(
        organisationId,
        connector.platform,
        updatedState
      );

      await prisma.platformConnection.updateMany({
        where: { organisationId, platform: connector.platform },
        data: {
          status:
            result.collectionStatus === 'RESTRICTED_BY_PLATFORM'
              ? 'PENDING_APPROVAL'
              : 'CONNECTED',
          encryptedSessionState: cipher,
          collectionVerified: result.collectionStatus !== 'RESTRICTED_BY_PLATFORM',
          collectionStatus: result.collectionStatus || 'VERIFIED_ACCESSIBLE',
          lastSyncedAt: new Date(),
          lastError: null,
        },
      });

      return result;
    } finally {
      await browser.close().catch(() => {});
    }
  }

  async disconnectSession(
    prisma: PrismaClient,
    connector: BrowserSessionConnector<Page>,
    organisationId: string
  ): Promise<void> {
    const key = `${organisationId}:${connector.platform}`;
    const active = this.activeInteractive.get(key);
    if (active) {
      this.activeInteractive.delete(key);
      await active.browser.close().catch(() => {});
    }

    const dir = this.getProfileDir(organisationId, connector.platform);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }

    await prisma.platformConnection.updateMany({
      where: { organisationId, platform: connector.platform },
      data: {
        status: 'DISCONNECTED',
        loginStatus: 'DISCONNECTED',
        sessionStatus: 'NONE',
        collectionVerified: false,
        collectionStatus: 'NOT_VERIFIED',
        encryptedSessionState: null,
        encryptedCredentials: null,
        permissions: [],
        lastError: null,
      },
    });
  }
}
