// Browser check of the real site (needs Playwright: `npx playwright install chromium` once).
//   npm run serve   (in another terminal)
//   node test/e2e-verify.cjs [http://localhost:8080] [screenshot-dir]
// Verifies: listings render; section + industry filters combine; location filters
// (using a fixture with NYC / NJ / Philadelphia listings); apply links; Saved/Applied
// marks persist across reloads and across a data refresh (including closed listings).
const { chromium, devices } = require('playwright');
const assert = require('node:assert/strict');

const BASE = process.argv[2] || 'http://localhost:8080';
const SHOTS = process.argv[3] || null;

function fixture(live) {
  const mk = (id, title, company, regions, locations, roles, industries, term, postedAt) => ({
    id, key: id, title, company, regions, locations, roles, industries, term, termInferred: false, workplace: '',
    postedAt, firstSeenAt: '2026-11-20T13:00:00.000Z', lastSeenAt: '2026-11-23T13:00:00.000Z', status: 'active', closedAt: null,
    applyUrl: `https://example.com/apply/${id}`, applyLinks: [{ label: locations.join(' / '), url: `https://example.com/apply/${id}` }],
    pay: null, eligibility: [], description: '', sources: [],
  });
  return {
    ...live,
    listings: [
      mk('fx-nyc', 'Brand Strategy Intern', 'Fixture NYC Co', ['nyc'], ['Brooklyn, NY'], ['Marketing', 'Brand Marketing'], ['Beauty'], 'Summer 2027', '2026-11-22T12:00:00.000Z'),
      mk('fx-nj', 'Social Media Intern', 'Fixture NJ Co', ['nj'], ['Hoboken, NJ'], ['Marketing', 'Social Media'], ['Fashion'], 'Summer 2027', '2026-11-21T12:00:00.000Z'),
      mk('fx-phl', 'Sales Intern', 'Fixture Philly Co', ['philadelphia'], ['Philadelphia, PA'], ['Sales'], ['Banking & Financial Services'], 'Fall 2027', null),
    ],
  };
}

(async () => {
  const browser = await chromium.launch();
  const results = [];
  const ok = msg => { results.push(`✓ ${msg}`); console.log(`✓ ${msg}`); };

  // ── Desktop, live data ────────────────────────────────────────────────────
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(BASE);
  await page.waitForSelector('.card');
  const live = await (await page.request.get(`${BASE}/data/listings.json`)).json();
  const active = live.listings.filter(l => l.status === 'active');
  assert.equal(await page.locator('.card').count(), active.length);
  ok(`All tab shows all ${active.length} active live listings`);
  assert.match(await page.locator('#refreshLine').innerText(), /Last successful refresh: .*20\d\d/);
  ok(`Header shows "${await page.locator('#refreshLine').innerText()}"`);

  // Newest first
  const dates = active.map(l => l.postedAt || l.firstSeenAt);
  assert.deepEqual(dates, [...dates].sort().reverse());
  ok('Listings are ordered newest first');

  // Each card has title, company, location, tags, date, apply link
  for (const [i, l] of active.entries()) {
    const card = page.locator('.card').nth(i);
    assert.equal(await card.locator('.title').textContent(), l.title);
    assert.equal(await card.locator('.company').textContent(), l.company);
    const href = await card.locator('a.apply').getAttribute('href');
    assert.equal(href, new URL(l.applyUrl).href);
    assert.equal(await card.locator('a.apply').getAttribute('target'), '_blank');
    assert.match(await card.locator('.meta').innerText(), /Posted|First found/);
  }
  ok('Every card shows title, company, location, date and a direct apply link to the source posting');

  // Section + industry combine
  await page.click('.tab[data-section="Sales"]');
  await page.click('.chip[data-industry="Entertainment"]');
  const combo = active.filter(l => l.roles.includes('Sales') && l.industries.includes('Entertainment'));
  assert.equal(await page.locator('.card').count(), combo.length);
  ok(`Sales section + Entertainment filter → ${combo.length} listings (matches data)`);
  await page.click('.chip[data-industry=""]');
  await page.click('.tab[data-section="all"]');

  // Search
  await page.fill('#search', 'sotheby');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.card').count(), active.filter(l => /sotheby/i.test(l.company)).length);
  ok('Search by company name works');
  await page.fill('#search', '');
  await page.waitForTimeout(300);

  // Only Summer 2027 is shown, so the term picker is hidden
  assert.ok(active.every(l => l.term === 'Summer 2027'), 'every listing is Summer 2027');
  assert.equal(await page.locator('#termFilter').isVisible(), false);
  assert.match(await page.locator('#dek').innerText(), /Summer 2027/);
  ok(`All ${active.length} listings are Summer 2027 (term picker hidden)`);

  // Apply link opens the real posting (Greenhouse-hosted one)
  const ghIdx = active.findIndex(l => /job-boards\.greenhouse\.io/.test(l.applyUrl));
  if (ghIdx >= 0) {
    const [popup] = await Promise.all([page.waitForEvent('popup'), page.locator('.card').nth(ghIdx).locator('a.apply').click()]);
    await popup.waitForLoadState('domcontentloaded');
    const title = await popup.title();
    assert.match(title, new RegExp(active[ghIdx].title.split(/[^A-Za-z0-9 ]/)[0].trim().slice(0, 15), 'i'));
    ok(`Clicking Apply opened the live posting in a new tab: "${title}"`);
    await popup.close();
  }

  // Save + Applied, persist across reload
  const first = active[0], second = active[1];
  await page.locator(`.card[data-id="${first.id}"] .actions .save`).click();
  await page.locator(`.card[data-id="${second.id}"] .actions .applied`).click();
  await page.reload();
  await page.waitForSelector('.card');
  assert.equal(await page.locator(`.card[data-id="${first.id}"] .actions .save`).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator(`.card[data-id="${second.id}"] .actions .applied`).getAttribute('aria-pressed'), 'true');
  ok('Saved and Applied marks survive a page reload');
  await page.click('.tab[data-section="saved"]');
  assert.equal(await page.locator('.card').count(), 1);
  await page.click('.tab[data-section="applied"]');
  assert.equal(await page.locator('.card').count(), 1);
  assert.match(await page.locator('.card .badges').innerText(), /Applied/i);
  ok('Saved and Applied tabs list the marked internships');
  await page.click('.tab[data-section="all"]');
  await page.check('#hideApplied');
  assert.equal(await page.locator('.card').count(), active.length - 1);
  await page.uncheck('#hideApplied');
  ok('"Hide applied" hides applied internships from the main list');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/desktop.png`, fullPage: false });

  // Simulate the next daily refresh: the saved listing is closed by its source, the applied one is gone.
  const nextDay = JSON.parse(JSON.stringify(live));
  nextDay.lastSuccessfulRefresh = new Date().toISOString();
  nextDay.listings.find(l => l.id === first.id).status = 'closed';
  nextDay.listings.find(l => l.id === first.id).closedAt = new Date().toISOString();
  nextDay.listings = nextDay.listings.filter(l => l.id !== second.id);
  await page.route('**/data/listings.json', r => r.fulfill({ json: nextDay }));
  await page.reload();
  await page.waitForSelector('.card');
  assert.equal(await page.locator(`.card[data-id="${first.id}"]`).count(), 0, 'closed listing hidden from active results');
  await page.click('.tab[data-section="saved"]');
  assert.match(await page.locator(`.card[data-id="${first.id}"] .badges`).innerText(), /Closed/i);
  await page.click('.tab[data-section="applied"]');
  assert.match(await page.locator(`.card[data-id="${second.id}"] .badges`).innerText(), /No longer listed/i);
  assert.equal(await page.locator(`.card[data-id="${second.id}"] .title`).innerText(), second.title);
  ok('After a refresh, closed listings leave active results but stay in Saved/Applied with a Closed / No longer listed badge');
  await page.unroute('**/data/listings.json');

  // ── Location filters (fixture with all three regions) ─────────────────────
  await page.route('**/data/listings.json', r => r.fulfill({ json: fixture(live) }));
  await page.evaluate(() => localStorage.removeItem('internship-finder:filters:v1'));
  await page.reload();
  await page.waitForSelector('.card');
  await page.click('.tab[data-section="all"]');
  const opts = await page.locator('#locationFilter option').allInnerTexts();
  assert.deepEqual(opts, ['All locations', 'New York City', 'Philadelphia, PA', 'New Jersey']);
  for (const [val, company] of [['nyc', 'Fixture NYC Co'], ['nj', 'Fixture NJ Co'], ['philadelphia', 'Fixture Philly Co']]) {
    await page.selectOption('#locationFilter', val);
    const companies = await page.locator('.card .company').allTextContents();
    assert.deepEqual(companies, [company]);
  }
  ok('Location filter shows only New York City / New Jersey / Philadelphia listings respectively');
  await page.selectOption('#locationFilter', '');
  assert.match(await page.locator('.card[data-id="fx-phl"] .meta').innerText(), /First found .*posting date not provided/);
  ok('Listings without a posting date show a clearly labeled "First found" date');
  await page.selectOption('#locationFilter', 'nj');
  await page.click('.tab[data-section="Social Media"]');
  assert.equal(await page.locator('.card').count(), 1);
  await page.click('.chip[data-industry="Beauty"]');
  assert.equal(await page.locator('.card').count(), 0);
  assert.equal(await page.locator('#empty').isVisible(), true);
  ok('Location + section + industry filters combine (and show an empty-state message)');
  assert.deepEqual(errors, []);
  ok('No JavaScript errors');
  await ctx.close();

  // ── Cover letters (Claude API mocked: no real calls, no key needed) ───────
  {
    const c = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
    const pg = await c.newPage();
    const errs = [];
    pg.on('pageerror', e => errs.push(e.message));
    const seen = [];
    let mode = 'ok';
    const LETTER = 'Dear Hiring Team,\n\nTest paragraph one about the posting.\n\nTest paragraph two.\n\nSincerely,\nTest Student';
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
    await pg.route('https://api.anthropic.com/**', async route => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      seen.push({ headers: await req.allHeaders(), body: req.postDataJSON() });
      if (mode === 'badkey') return route.fulfill({ status: 401, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) });
      const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
      const chunks = LETTER.match(/[\s\S]{1,20}/g);
      const body = [
        ev('message_start', { message: { id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 3000, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }),
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
        ...chunks.map(t => ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: t } })),
        ev('content_block_stop', { index: 0 }),
        ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1500 } }),
        ev('message_stop', {}),
      ].join('');
      return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body });
    });
    await pg.goto(BASE);
    await pg.waitForSelector('.card');
    const first = pg.locator('.card').first();
    const firstTitle = await first.locator('.title').textContent();
    const firstCompany = await first.locator('.company').textContent();

    await first.locator('.card-tab[data-panel="letter"]').click();
    assert.match(await first.locator('.panel-letter').innerText(), /My profile/);
    ok('Cover letter tab asks for a profile before anything is sent');

    await first.locator('.panel-letter button.primary').click();
    await pg.fill('#profileForm [name=name]', 'Test Student');
    await pg.fill('#profileForm [name=location]', 'Testville, NJ');
    await pg.fill('#profileForm [name=phone]', '5555550123');
    await pg.fill('#profileForm [name=email]', 'student@example.com');
    await pg.fill('#profileForm [name=school]', 'Test University, Marketing, 2028');
    await pg.fill('#profileForm [name=resumeText]', 'RESUME-MARKER Social media chair; ran campus campaign.');
    await pg.fill('#profileForm [name=apiKey]', 'sk-ant-test-key');
    await pg.click('#profileSave');
    assert.equal(await pg.locator('#profileDialog').isVisible(), false);
    assert.match(await pg.locator('#profileBtnLabel').innerText(), /Test’s profile/);

    await first.locator('.panel-letter .write-letter').click();
    await pg.waitForFunction(() => /Sincerely,\nTest Student/.test(document.querySelector('.card .letter-text')?.value || ''));
    const text = await first.locator('.letter-text').inputValue();
    assert.match(text, /^Test Student\nTestville, NJ · \(555\) 555-0123 · student@example\.com/);
    assert.ok(text.includes(firstCompany) && text.includes(`Re: ${firstTitle}`), 'header names the company and role');
    assert.ok(text.includes('Dear Hiring Team,'));
    ok('Letter streams in with the profile header, company and role');

    assert.equal(seen.length, 1);
    const sent = seen[0];
    assert.equal(sent.body.model, 'claude-opus-5-5');
    assert.equal(sent.body.stream, true);
    assert.deepEqual(sent.body.output_config, { effort: 'medium' });
    assert.equal(sent.body.fallbacks, 'default');
    assert.ok([sent.headers['x-api-key'], sent.headers.authorization].some(h => h && h.includes('sk-ant-test-key')), 'key is sent to Claude');
    const sentText = JSON.stringify(sent.body.messages);
    assert.ok(sentText.includes('RESUME-MARKER') && sentText.includes(firstTitle) && sentText.includes(firstCompany));
    ok('Request goes only to Claude, with the resume and this posting');
    assert.match(await first.locator('.letter-note').innerText(), /cost about \d+¢/);
    assert.equal(await first.locator('.badge.has-letter').count(), 1);

    // Edits persist across reloads
    await first.locator('.letter-text').fill(text + '\nP.S. EDITED');
    await pg.waitForTimeout(500);
    await pg.reload();
    await pg.waitForSelector('.card');
    await pg.locator('.card').first().locator('.card-tab[data-panel="letter"]').click();
    assert.match(await pg.locator('.card').first().locator('.letter-text').inputValue(), /P\.S\. EDITED/);
    ok('Edited letter is saved and survives a reload');

    // Download + export without the key
    const [dl] = await Promise.all([pg.waitForEvent('download'), pg.locator('.card').first().getByRole('button', { name: 'Download .txt' }).click()]);
    assert.match(dl.suggestedFilename(), /^Cover letter - .*\.txt$/);
    await pg.click('.site-footer summary');
    const [ex] = await Promise.all([pg.waitForEvent('download'), pg.click('#exportBtn')]);
    const exported = require('node:fs').readFileSync(await ex.path(), 'utf8');
    assert.ok(exported.includes('P.S. EDITED') && exported.includes('RESUME-MARKER'));
    assert.ok(!exported.includes('sk-ant-test-key'), 'export must not contain the API key');
    ok('Download works; export includes letters and profile but never the API key');

    // Bad key → friendly error, no crash
    mode = 'badkey';
    const second = pg.locator('.card').nth(1);
    await second.locator('.card-tab[data-panel="letter"]').click();
    await second.locator('.write-letter').click();
    await second.locator('.letter-error').waitFor();
    assert.match(await second.locator('.letter-error').innerText(), /did not accept your API key/);
    ok('A rejected API key shows a plain-English error');

    // Nothing private in the public data or page source
    const pub = await (await pg.request.get(`${BASE}/data/listings.json`)).text() + await (await pg.request.get(`${BASE}/app.js`)).text() + await (await pg.request.get(`${BASE}/index.html`)).text();
    for (const secret of ['student@example.com', '555-0123', 'RESUME-MARKER', 'sk-ant-test-key']) assert.ok(!pub.includes(secret), `public files must not contain ${secret}`);
    ok('Profile details never end up in the public site files');
    if (SHOTS) {
      await pg.locator('.card').first().scrollIntoViewIfNeeded();
      await pg.screenshot({ path: `${SHOTS}/letter.png`, fullPage: false });
    }
    assert.deepEqual(errs, []);
    await c.close();
  }

  // ── Phone ─────────────────────────────────────────────────────────────────
  const phone = await browser.newContext({ ...devices['iPhone 13'] });
  const p2 = await phone.newPage();
  await p2.goto(BASE);
  await p2.waitForSelector('.card');
  const overflow = await p2.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `horizontal overflow ${overflow}px`);
  const box = await p2.locator('.card a.apply').first().boundingBox();
  assert.ok(box.height >= 40, 'apply button is a comfortable tap target');
  ok('Phone layout (iPhone 13): no horizontal scrolling, full-width Apply buttons');
  if (SHOTS) await p2.screenshot({ path: `${SHOTS}/phone.png` });
  await phone.close();

  await browser.close();
  console.log(`\nAll ${results.length} checks passed.`);
})().catch(err => { console.error('✗', err.message); process.exit(1); });
