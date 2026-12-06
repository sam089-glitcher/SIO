import { Page } from 'playwright';
import { BrowserSessionConnector, SocialPlatform } from '../types';
import { InstagramBrowserConnector } from './instagram.browser.connector';
import { LinkedInBrowserConnector } from './linkedin.browser.connector';
import { RedditBrowserConnector } from './reddit.browser.connector';
import { XBrowserConnector } from './x.browser.connector';

const browserConnectors: Record<SocialPlatform, BrowserSessionConnector<Page>> = {
  INSTAGRAM: new InstagramBrowserConnector(),
  REDDIT: new RedditBrowserConnector(),
  LINKEDIN: new LinkedInBrowserConnector(),
  X: new XBrowserConnector(),
};

export function getBrowserConnector(platform: SocialPlatform): BrowserSessionConnector<Page> {
  const connector = browserConnectors[platform];
  if (!connector) {
    throw new Error(`Unsupported social platform: ${platform}`);
  }
  return connector;
}

export function getAllBrowserConnectors(): BrowserSessionConnector<Page>[] {
  return Object.values(browserConnectors);
}

export * from './reddit.browser.connector';
export * from './x.browser.connector';
export * from './instagram.browser.connector';
export * from './linkedin.browser.connector';
