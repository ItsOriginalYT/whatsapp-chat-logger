'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const puppeteer = require('puppeteer');
const { createDemo } = require('./preview');
async function run() {
  const demo = await createDemo(), browser = await puppeteer.launch({ headless: true });
  const directory = path.resolve(__dirname, '../system/qa'); await fs.mkdir(directory, { recursive: true });
  const errors = [], responses = []; let page;
  try {
    page = await browser.newPage(); page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => { if (response.url().includes('/api/')) responses.push({ url: new URL(response.url()).pathname, status: response.status() }); });
    await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 }); await page.goto(demo.url);
    await page.waitForSelector('input[autocomplete="current-password"]');
    await page.screenshot({ path: path.join(directory, 'login.png'), fullPage: true });
    await page.type('input[autocomplete="current-password"]', '1234567890'); await page.click('button[type="submit"]');
    await page.waitForSelector('input[autocomplete="new-password"]');
    await page.type('input[autocomplete="current-password"]', '1234567890'); await page.type('input[autocomplete="new-password"]', 'Demo-browser-test-2026'); await page.click('button[type="submit"]');
    await page.waitForSelector('input[autocomplete="username"]'); await page.type('input[autocomplete="current-password"]', 'Demo-browser-test-2026');
    const [loginResponse] = await Promise.all([page.waitForResponse(response => new URL(response.url()).pathname === '/api/login'), page.click('button[type="submit"]')]);
    assert.equal(loginResponse.status(), 200, 'Login after password change failed');
    assert.equal((await loginResponse.json()).mustChange, false);
    await page.waitForSelector('.hero'); await page.screenshot({ path: path.join(directory, 'dashboard.png'), fullPage: true });
    for (const key of ['messages', 'archives', 'accounts', 'files', 'monitoring', 'console', 'configuration', 'users', 'updates']) {
      await page.click(`[data-page="${key}"]`); await page.waitForFunction(() => !document.querySelector('.loading'));
      await page.waitForFunction(() => document.querySelectorAll('#content .card').length > 0 || document.querySelector('#content .error'));
      const error = await page.$eval('#content', node => node.querySelector('.error')?.textContent || ''); assert.equal(error, '', `Page ${key}: ${error}`);
      if (key === 'messages') { assert.equal(await page.evaluate(() => window.untrustedContentExecuted), undefined); assert.ok(await page.$('.bubble')); }
      if (key === 'monitoring') await page.screenshot({ path: path.join(directory, 'monitoring.png'), fullPage: true });
    }
    await page.click('[data-page="archives"]'); await page.waitForSelector('#archive-browser');
    await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent === 'Browse contents').click());
    await page.waitForSelector('#archive-browser table');
    await page.screenshot({ path: path.join(directory, 'archives.png'), fullPage: true });
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 }); await page.click('[data-page="dashboard"]'); await page.waitForSelector('.hero');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Phone layout overflows');
    await page.screenshot({ path: path.join(directory, 'phone.png'), fullPage: true });
    assert.deepEqual(errors, []); console.log('Browser checks passed: login/password change, 10 pages, archive contents, XSS text safety, desktop and phone layouts.');
  } catch (error) {
    if (page) { await page.screenshot({ path: path.join(directory, 'browser-failure.png'), fullPage: true }); console.error(JSON.stringify({ responses, errors, screen: await page.$eval('body', body => body.innerText) })); }
    throw error;
  } finally { await browser.close(); await demo.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
