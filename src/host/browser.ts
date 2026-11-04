/** Headless Chrome/Edge used for real WebGL renders, page captures, image optimisation and export tests. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';

function candidates(): string[] {
  const env = process.env.TK_BROWSER ? [process.env.TK_BROWSER] : [];
  if (process.platform === 'win32') {
    const pf = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean) as string[];
    return [
      ...env,
      ...pf.map((p) => join(p, 'Google', 'Chrome', 'Application', 'chrome.exe')),
      ...pf.map((p) => join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
      ...pf.map((p) => join(p, 'Chromium', 'Application', 'chrome.exe')),
    ];
  }
  if (process.platform === 'darwin') {
    return [...env, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium'];
  }
  return [...env, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge', '/snap/bin/chromium'];
}

export function findBrowser(): string | null {
  return candidates().find((p) => existsSync(p)) ?? null;
}

let browserP: Promise<Browser> | null = null;

export function getBrowser(): Promise<Browser> {
  if (!browserP) {
    const executablePath = findBrowser();
    if (!executablePath) {
      return Promise.reject(new Error('No Chrome, Edge or Chromium found. Install one or set TK_BROWSER to its executable path.'));
    }
    browserP = puppeteer.launch({
      executablePath,
      headless: true,
      args: ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--enable-webgl', '--hide-scrollbars', '--mute-audio', '--autoplay-policy=no-user-gesture-required'],
    });
    browserP.then((b) => b.on('disconnected', () => (browserP = null)), () => (browserP = null));
  }
  return browserP;
}

export async function closeBrowser() {
  if (browserP) {
    const b = await browserP.catch(() => null);
    browserP = null;
    await b?.close().catch(() => undefined);
  }
}

/** Serialises work on a shared page so concurrent tool calls never interleave. */
export class PageLane {
  private page: Page | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private url: () => string) {}

  run<T>(fn: (page: Page) => Promise<T>): Promise<T> {
    const next = this.chain.then(async () => {
      if (!this.page || this.page.isClosed()) {
        const b = await getBrowser();
        this.page = await b.newPage();
        this.page.on('console', (m) => {
          if (m.type() === 'error') console.error('[render page]', m.text());
        });
        await this.page.goto(this.url(), { waitUntil: 'load' });
      }
      return fn(this.page);
    });
    this.chain = next.catch(() => undefined);
    return next;
  }

  async reset() {
    await this.page?.close().catch(() => undefined);
    this.page = null;
  }
}
