'use strict';

const puppeteer = require('puppeteer');

/**
 * Manages a single, long-lived headless Chromium instance.
 *
 * Why one browser, many pages:
 * - Launching Chromium is the expensive part (~200-500ms+). We do it ONCE at
 *   startup and keep it warm for the lifetime of the process.
 * - Each request gets its OWN page (tab). Pages are cheap to create/destroy
 *   and give each request an isolated window/document, so concurrent
 *   conversions never share BpmnJS state or collide with each other.
 */
class BrowserManager {
  constructor({ maxConcurrentPages = 4 ,executablePath = null} = {}) {
    this.browser = null;
    this.launching = null;
    this.maxConcurrentPages = maxConcurrentPages;
    this.executablePath = executablePath;

    // Simple counting semaphore so we don't open unbounded tabs under load.
    this._active = 0;
    this._queue = [];
  }

  async launch() {
    if (this.browser) return this.browser;
    if (this.launching) return this.launching;

    this.launching = puppeteer.launch({
      executablePath: this.executablePath,
      headless: 'new',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage', // avoids /dev/shm OOM crashes in containers
        '--disable-gpu'
      ]
    }).then((browser) => {
      this.browser = browser;
      this.launching = null;

      // If Chromium crashes or is killed, drop the reference so the next
      // request triggers a fresh launch instead of hanging forever.
      browser.on('disconnected', () => {
        this.browser = null;
      });

      return browser;
    });

    return this.launching;
  }

  async _acquireSlot() {
    if (this._active < this.maxConcurrentPages) {
      this._active += 1;
      return;
    }
    await new Promise((resolve) => this._queue.push(resolve));
    this._active += 1;
  }

  _releaseSlot() {
    this._active -= 1;
    const next = this._queue.shift();
    if (next) next();
  }

  /**
   * Runs `fn(page)` with a freshly created, isolated page, then always
   * closes the page afterward — even if fn throws.
   */
  async withPage(fn) {
    await this._acquireSlot();

    const browser = await this.launch();
    const page = await browser.newPage();

    try {
      return await fn(page);
    } finally {
      // Close the page, not the browser. Swallow close errors — they only
      // happen if the browser already died, which is already handled above.
      await page.close().catch(() => {});
      this._releaseSlot();
    }
  }

  async close() {
    if (this.browser) {
      await this.browser.close().catch(() => {});
      this.browser = null;
    }
  }
}

module.exports = new BrowserManager({
  maxConcurrentPages: Number(process.env.BPMN_SVG_MAX_PAGES || 4),
  executablePath: process.env.BPMN_SVG_CHROME_PATH || "/opt/google/chrome/google-chrome"
});
