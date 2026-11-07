// Booking events carry what earned the visit, so the Umami goals can answer
// which campaign drove a booking. The booking API is mocked and the tracker is
// replaced, because t() sends nothing on localhost.
//
// Run against a built site on BOOKING_URL (default localhost:8788).

import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const BASE = process.env.BOOKING_URL ?? 'http://localhost:8788';
const TYPE = { slug: 'intro-30', name: 'Intro call', description: '', durationMinutes: 30, locations: ['video'] };

/** Open the booking page as a visit that arrived with `first`, then pick the type. */
async function pickTypeAfterArriving(page, first) {
  await page.addInitScript((value) => sessionStorage.setItem('utm.first', JSON.stringify(value)), first);
  await page.route('**/api/booking/**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(route.request().url().includes('/types') ? { types: [TYPE] } : { days: {} }),
  }));
  await page.goto(`${BASE}/booking/`);
  await page.locator('.bk-type').waitFor();
  await page.evaluate(() => {
    window.__events = [];
    window.t = (name, data) => window.__events.push({ name, data });
  });
  await page.locator('.bk-type').click();
  const events = await page.evaluate(() => window.__events);
  return events.find((event) => event.name === 'booking_type_picked')?.data;
}

describe('attribution on booking events', () => {
  let browser;
  let page;

  before(async () => { browser = await chromium.launch(); });
  beforeEach(async () => { page = await browser.newPage(); });
  afterEach(async () => { await page.close(); });
  after(async () => { await browser?.close(); });

  it('sends the campaign when the visit arrived with one', async () => {
    const data = await pickTypeAfterArriving(page, { utm_source: 'linkedin', utm_medium: 'social', utm_campaign: 'launch' });
    assert.equal(data.source, 'linkedin');
    assert.equal(data.medium, 'social');
    assert.equal(data.campaign, 'launch');
  });

  it('never invents a campaign', async () => {
    const data = await pickTypeAfterArriving(page, { utm_source: 'linkedin', utm_medium: 'social' });
    assert.equal(data.source, 'linkedin');
    assert.ok(!('campaign' in data), 'no campaign key without a real campaign');
  });
});
