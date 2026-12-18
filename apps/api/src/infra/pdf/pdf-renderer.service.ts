import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { chromium, type Browser } from 'playwright-core';

import { ServiceUnavailableError } from '@/common/errors/domain-errors';
import type { AppConfig } from '@/config/configuration';

export interface RenderPdfOptions {
  /** CSS page size; defaults to A4. */
  format?: 'A4' | 'Letter';
  /** Printed in the page footer, e.g. the workspace name. */
  footerText?: string;
}

/**
 * HTML → PDF on headless Chromium (Phase 4, Module 0 #6; reused by report
 * exports and scheduled deliveries).
 *
 * One browser is launched lazily and shared; every render gets a fresh,
 * isolated context with **JavaScript disabled and all network blocked**, so the
 * HTML — which carries candidate- and tenant-entered text — can neither run
 * script nor fetch anything. Images must therefore be inlined as `data:` URIs.
 */
@Injectable()
export class PdfRendererService implements OnModuleDestroy {
  private readonly logger = new Logger(PdfRendererService.name);
  private readonly executablePath: string | null;
  private readonly timeoutMs: number;
  private browser: Promise<Browser> | null = null;

  constructor(config: ConfigService<AppConfig, true>) {
    const pdf = config.get('pdf', { infer: true });
    this.executablePath = pdf.chromiumExecutablePath;
    this.timeoutMs = pdf.timeoutMs;
  }

  async render(html: string, options: RenderPdfOptions = {}): Promise<Buffer> {
    const browser = await this.getBrowser();
    const context = await browser.newContext({ javaScriptEnabled: false, offline: true });
    try {
      // Belt and braces with `offline`: refuse every request but inline data.
      await context.route('**/*', (route) =>
        route.request().url().startsWith('data:') ? route.continue() : route.abort(),
      );
      const page = await context.newPage();
      page.setDefaultTimeout(this.timeoutMs);
      await page.setContent(html, { waitUntil: 'load', timeout: this.timeoutMs });
      const pdf = await page.pdf({
        format: options.format ?? 'A4',
        printBackground: true,
        margin: { top: '18mm', bottom: '18mm', left: '16mm', right: '16mm' },
        displayHeaderFooter: Boolean(options.footerText),
        headerTemplate: '<span></span>',
        footerTemplate: options.footerText
          ? `<div style="width:100%;font-size:8px;color:#9ca3af;padding:0 16mm;display:flex;justify-content:space-between;">
               <span>${escapeHtml(options.footerText)}</span>
               <span><span class="pageNumber"></span> / <span class="totalPages"></span></span>
             </div>`
          : '<span></span>',
      });
      return Buffer.from(pdf);
    } catch (error) {
      throw new ServiceUnavailableError('We could not generate that PDF. Please try again.', error);
    } finally {
      await context.close().catch(() => undefined);
    }
  }

  async onModuleDestroy(): Promise<void> {
    const pending = this.browser;
    this.browser = null;
    if (pending) await pending.then((browser) => browser.close()).catch(() => undefined);
  }

  private getBrowser(): Promise<Browser> {
    if (!this.browser) {
      const launching = chromium
        .launch({
          headless: true,
          ...(this.executablePath ? { executablePath: this.executablePath } : {}),
          args: ['--disable-dev-shm-usage', '--no-first-run'],
        })
        .then((browser) => {
          // A crashed browser must not poison every later render.
          browser.on('disconnected', () => {
            if (this.browser === launching) this.browser = null;
          });
          return browser;
        })
        .catch((error: unknown) => {
          this.browser = null;
          this.logger.error(
            `Chromium could not start (set CHROMIUM_EXECUTABLE_PATH or run "pnpm exec playwright install chromium"): ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          throw new ServiceUnavailableError('PDF rendering is not available right now.', error);
        });
      this.browser = launching;
    }
    return this.browser;
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
