// Internship Finder — front end. Reads data/listings.json (written by the daily
// refresh) and keeps Saved / Applied marks in this browser's localStorage, keyed by
// each listing's stable id so they survive every refresh.

const STATUS_KEY = 'internship-finder:statuses:v1';
const FILTER_KEY = 'internship-finder:filters:v1';
// Private, browser-only data. None of this is ever part of the public site or the repo.
const PROFILE_KEY = 'internship-finder:profile:v1';   // name, contact, resume text, notes
const RESUME_PDF_KEY = 'internship-finder:resume-pdf:v1'; // optional resume PDF (base64)
const API_KEY_KEY = 'internship-finder:anthropic-key:v1'; // never exported
const LETTERS_KEY = 'internship-finder:letters:v1';   // { [listingId]: { text, createdAt, editedAt, cost } }
const NEW_DAYS = 3;
const TZ = 'America/New_York';

const SECTIONS = [
  { id: 'all', label: 'All' },
  { id: 'Marketing', label: 'Marketing' },
  { id: 'Social Media', label: 'Social Media' },
  { id: 'Brand Marketing', label: 'Brand Marketing' },
  { id: 'Sales', label: 'Sales' },
  { id: 'saved', label: 'Saved' },
  { id: 'applied', label: 'Applied' },
];

const $ = sel => document.querySelector(sel);
const els = {
  tabs: $('#tabs'), list: $('#list'), empty: $('#empty'), count: $('#count'),
  search: $('#search'), chips: $('#industryChips'), location: $('#locationFilter'), term: $('#termFilter'),
  hideApplied: $('#hideApplied'), clear: $('#clearFilters'), refresh: $('#refreshLine'), regions: $('#regionsLine'),
  tpl: $('#cardTpl'), exportBtn: $('#exportBtn'), importInput: $('#importInput'),
  sourcesSummary: $('#sourcesSummary'), sourceProblems: $('#sourceProblems'), today: $('#todayLine'),
  profileBtn: $('#profileBtn'), profileBtnLabel: $('#profileBtnLabel'), dialog: $('#profileDialog'), form: $('#profileForm'),
  profileClose: $('#profileClose'), profileClear: $('#profileClear'),
  pdfInput: $('#resumePdfInput'), pdfName: $('#resumePdfName'), pdfRemove: $('#resumePdfRemove'),
};

let data = { listings: [], config: { industryFilters: [], regions: [] } };
let statuses = loadJson(STATUS_KEY, {});
const defaults = { section: 'all', q: '', industry: '', location: '', term: '', hideApplied: false };
let filters = { ...defaults, ...loadJson(FILTER_KEY, {}) };
let profile = loadJson(PROFILE_KEY, {});
let resumePdf = loadJson(RESUME_PDF_KEY, null); // { name, data }
let apiKey = loadText(API_KEY_KEY);
let letters = loadJson(LETTERS_KEY, {});
const openTab = new Map();   // listingId -> 'details' | 'letter' (survives re-renders)
const drafting = new Map();  // listingId -> { text, abort }
const letterErrors = new Map(); // listingId -> message from the last failed attempt

// ── storage (wrapped: private mode / blocked storage must not break the page) ──
function loadJson(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function saveJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}
function loadText(key) { try { return localStorage.getItem(key) || ''; } catch { return ''; } }
function saveText(key, value) {
  try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); return true; } catch { return false; }
}

// ── formatting ──
const fmtDate = iso => new Date(iso).toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric' });
const fmtDateTime = iso => new Date(iso).toLocaleString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const daysAgo = iso => (Date.now() - new Date(iso).getTime()) / 864e5;
const safeUrl = u => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href : null; } catch { return null; } };
const roleClass = r => 'role-' + r.toLowerCase().replace(/[^a-z]+/g, '-');

function termRank(t) {
  const m = /^(Spring|Summer|Fall|Winter) (\d{4})$/.exec(t);
  if (t === 'Summer 2027') return -1e6; // the main target goes first
  if (m) return Number(m[2]) * 10 + { Winter: 0, Spring: 1, Summer: 2, Fall: 3 }[m[1]];
  if (/season not stated/.test(t)) return 1e6;
  if (/Year-round/.test(t)) return 2e6;
  return 3e6;
}

// ── data ──
async function load() {
  try {
    const res = await fetch('data/listings.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
  } catch (err) {
    els.refresh.textContent = 'Could not load listings. Try reloading the page.';
    console.error(err);
    return;
  }
  buildControls();
  render();
}

function buildControls() {
  // Header
  els.today.textContent = new Date().toLocaleDateString('en-US', { timeZone: TZ, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const regions = data.config?.regions || [];
  if (regions.length) els.regions.textContent = regions.map(r => r.label).join(' · ');
  if (data.lastSuccessfulRefresh) {
    els.refresh.innerHTML = '';
    els.refresh.append('Last successful refresh: ');
    const s = document.createElement('strong');
    s.textContent = fmtDateTime(data.lastSuccessfulRefresh);
    els.refresh.append(s);
  }

  // Tabs
  els.tabs.innerHTML = '';
  for (const sec of SECTIONS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tab';
    b.role = 'tab';
    b.dataset.section = sec.id;
    b.textContent = sec.label;
    const n = document.createElement('span');
    n.className = 'n';
    b.append(n);
    b.addEventListener('click', () => { filters.section = sec.id; persist(); render(); });
    els.tabs.append(b);
  }

  // Industry chips
  els.chips.innerHTML = '';
  for (const ind of ['', ...(data.config?.industryFilters || [])]) {
    const c = document.createElement('button');
    c.type = 'button';
    c.className = 'chip';
    c.dataset.industry = ind;
    c.textContent = ind || 'All industries';
    c.addEventListener('click', () => { filters.industry = ind; persist(); render(); });
    els.chips.append(c);
  }

  // Location select
  for (const r of regions) els.location.add(new Option(r.label, r.id));

  // Term select — built from the terms present in the data
  const terms = [...new Set(data.listings.map(l => l.term))].sort((a, b) => termRank(a) - termRank(b) || a.localeCompare(b));
  for (const t of terms) els.term.add(new Option(t, t));
  if (filters.term && !terms.includes(filters.term)) filters.term = '';
  // Only one term on the site (e.g. just Summer 2027): no need for a term picker.
  document.getElementById('termLabel').hidden = terms.length <= 1;
  const target = data.config?.targetTerms || [];
  if (target.length) document.getElementById('dek').textContent = `${target.join(' & ')} marketing, social, brand & sales internships, edited daily.`;

  // Sources summary
  const src = Object.values(data.sources || {});
  const bad = src.filter(s => !s.ok);
  els.sourcesSummary.textContent = `${data.sourcesOk ?? src.length - bad.length} of ${data.sourcesTotal ?? src.length} employer job boards refreshed successfully on the last run. Listings come straight from each employer's own job board (Greenhouse, Lever, Ashby, SmartRecruiters).`;
  els.sourceProblems.innerHTML = '';
  for (const s of bad) {
    const li = document.createElement('li');
    li.textContent = `${s.employer}: ${s.error || 'unavailable'} — showing results from ${s.lastSuccess ? fmtDate(s.lastSuccess) : 'the last good run'}.`;
    els.sourceProblems.append(li);
  }
  if (bad.length) {
    const note = document.createElement('span');
    note.textContent = ` · ${bad.length} source${bad.length > 1 ? 's' : ''} using older data`;
    els.refresh.append(note);
  }

  // Inputs
  els.search.value = filters.q;
  els.location.value = filters.location;
  els.term.value = filters.term;
  els.hideApplied.checked = filters.hideApplied;
  let t;
  els.search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { filters.q = els.search.value; persist(); render(); }, 120); });
  els.location.addEventListener('change', () => { filters.location = els.location.value; persist(); render(); });
  els.term.addEventListener('change', () => { filters.term = els.term.value; persist(); render(); });
  els.hideApplied.addEventListener('change', () => { filters.hideApplied = els.hideApplied.checked; persist(); render(); });
  els.clear.addEventListener('click', () => {
    filters = { ...defaults, section: filters.section };
    els.search.value = ''; els.location.value = ''; els.term.value = ''; els.hideApplied.checked = false;
    persist(); render();
  });
}

function persist() { saveJson(FILTER_KEY, filters); }

// ── statuses ──
function getStatus(id) { return statuses[id] || {}; }
function setStatus(listing, patch) {
  const cur = { ...getStatus(listing.id), ...patch };
  // Keep a small snapshot so a saved listing stays visible even after it disappears from the data.
  cur.snapshot = { title: listing.title, company: listing.company, applyUrl: listing.applyUrl, locations: listing.locations, term: listing.term, roles: listing.roles, industries: listing.industries };
  if (!cur.saved && !cur.applied) delete statuses[listing.id];
  else statuses[listing.id] = cur;
  saveJson(STATUS_KEY, statuses);
}

// ── filtering ──
function matchesSearch(l, q) {
  if (!q) return true;
  const hay = [l.title, l.company, ...(l.roles || []), ...(l.industries || []), l.term, ...(l.locations || []), l.description || ''].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}

function baseFilter(l, { ignoreSection = false } = {}) {
  if (filters.industry && !(l.industries || []).includes(filters.industry)) return false;
  if (filters.location && !(l.regions || []).includes(filters.location)) return false;
  if (filters.term && l.term !== filters.term) return false;
  if (!matchesSearch(l, filters.q)) return false;
  return ignoreSection || true;
}

function listingsForSection(section) {
  const byId = new Map(data.listings.map(l => [l.id, l]));
  if (section === 'saved' || section === 'applied') {
    const out = [];
    for (const [id, st] of Object.entries(statuses)) {
      if (section === 'saved' ? !st.saved : !st.applied) continue;
      const l = byId.get(id) || { id, ...st.snapshot, regions: [], status: 'gone', missing: true };
      out.push(l);
    }
    return out.filter(l => baseFilter(l)).sort(sortNewest);
  }
  return data.listings
    .filter(l => l.status === 'active')
    .filter(l => section === 'all' || (l.roles || []).includes(section))
    .filter(l => !(filters.hideApplied && getStatus(l.id).applied))
    .filter(l => baseFilter(l))
    .sort(sortNewest);
}

function sortNewest(a, b) {
  const da = a.postedAt || a.firstSeenAt || '';
  const db = b.postedAt || b.firstSeenAt || '';
  return db.localeCompare(da) || String(a.title).localeCompare(String(b.title));
}

// ── rendering ──
function render() {
  for (const b of els.tabs.children) {
    const sec = b.dataset.section;
    b.setAttribute('aria-selected', String(sec === filters.section));
    b.querySelector('.n').textContent = listingsForSection(sec).length;
  }
  for (const c of els.chips.children) c.setAttribute('aria-pressed', String(c.dataset.industry === filters.industry));

  const items = listingsForSection(filters.section);
  els.list.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const l of items) frag.append(renderCard(l));
  els.list.append(frag);

  const secLabel = SECTIONS.find(s => s.id === filters.section)?.label || 'All';
  els.count.textContent = `${items.length} ${items.length === 1 ? 'internship' : 'internships'}${filters.section === 'all' ? '' : ` · ${secLabel}`}${filters.industry ? ` · ${filters.industry}` : ''} · newest first`;
  els.empty.hidden = items.length > 0;
  if (!items.length) {
    els.empty.textContent = filters.section === 'saved' ? 'Nothing saved yet. Tap “Save” on any internship to keep it here.'
      : filters.section === 'applied' ? 'Nothing marked as applied yet.'
      : 'No internships match these filters right now. Try clearing a filter — new listings are added every morning.';
  }
}

function renderCard(l) {
  const node = els.tpl.content.firstElementChild.cloneNode(true);
  const st = getStatus(l.id);
  const closed = l.status === 'closed' || l.missing;
  if (closed) node.classList.add('is-closed');
  node.dataset.id = l.id;

  node.querySelector('.title').textContent = l.title || 'Untitled';
  node.querySelector('.company').textContent = l.company || '';
  node.querySelector('.ind').textContent = (l.industries || []).join(' · ');

  const badges = node.querySelector('.badges');
  const addBadge = (cls, text) => { const s = document.createElement('span'); s.className = `badge ${cls}`; s.textContent = text; badges.append(s); };
  if (closed) addBadge('closed', l.missing ? 'No longer listed' : 'Closed');
  else if (daysAgo(l.postedAt || l.firstSeenAt) <= NEW_DAYS) addBadge('new', 'New');
  if (st.applied) addBadge('is-applied', 'Applied');
  if (letters[l.id]?.text) addBadge('has-letter', 'Letter drafted');

  // Location + date line
  const meta = node.querySelector('.meta');
  const loc = (l.locations || []).join(' · ') || 'Location unavailable';
  const wp = l.workplace === 'hybrid' ? ' (hybrid)' : l.workplace === 'on-site' ? ' (on-site)' : '';
  meta.append(loc + wp);
  const dateSpan = document.createElement('span');
  if (l.postedAt) {
    dateSpan.textContent = `Posted ${fmtDate(l.postedAt)}`;
  } else if (l.firstSeenAt) {
    dateSpan.className = 'date-note';
    dateSpan.textContent = `First found ${fmtDate(l.firstSeenAt)} (posting date not provided)`;
  }
  if (dateSpan.textContent) {
    const sep = document.createElement('span'); sep.className = 'sep'; sep.textContent = '·';
    meta.append(sep, dateSpan);
  }

  // Tags
  const tags = node.querySelector('.tags');
  const addTag = (cls, text, title) => { const s = document.createElement('span'); s.className = `tag ${cls}`; s.textContent = text; if (title) s.title = title; tags.append(s); };
  if (l.term) addTag('term', l.termInferred ? `${l.term} (likely)` : l.term, l.termInferred ? 'The posting does not state the year; estimated from the season and posting date.' : '');
  for (const r of l.roles || []) addTag(roleClass(r), r);

  // Facts
  const facts = node.querySelector('.facts');
  const addFact = (label, value) => {
    if (!value || (Array.isArray(value) && !value.length)) return;
    const dt = document.createElement('dt'); dt.textContent = label;
    const dd = document.createElement('dd');
    if (Array.isArray(value)) {
      const ul = document.createElement('ul');
      for (const v of value) { const li = document.createElement('li'); li.textContent = v; ul.append(li); }
      dd.append(ul);
    } else if (value instanceof Node) dd.append(value);
    else dd.textContent = value;
    facts.append(dt, dd);
  };
  addFact('Pay', l.pay);
  addFact('Eligibility', l.eligibility);
  if (st.applied && st.appliedAt) addFact('You applied', fmtDate(st.appliedAt));
  if (l.status === 'closed' && l.closedAt) addFact('Closed', `Removed from the employer's job board on ${fmtDate(l.closedAt)}`);
  if (!facts.children.length) {
    const p = document.createElement('dd'); p.className = 'none'; p.textContent = 'Pay and eligibility not stated in the posting.';
    facts.append(p);
  }
  const postUrl = safeUrl(l.postingUrl);
  if (postUrl && postUrl !== safeUrl(l.applyUrl)) addFact('Posting', Object.assign(document.createElement('a'), { href: postUrl, target: '_blank', rel: 'noopener noreferrer', textContent: 'Read the full posting' }));

  // Details / Cover letter tabs
  const tabBtns = node.querySelectorAll('.card-tab');
  const showTab = name => {
    openTab.set(l.id, name);
    for (const b of tabBtns) b.setAttribute('aria-selected', String(b.dataset.panel === name));
    node.querySelector('.panel-details').hidden = name !== 'details';
    node.querySelector('.panel-letter').hidden = name !== 'letter';
    if (name === 'letter') renderLetterPanel(l, node.querySelector('.panel-letter'));
  };
  for (const b of tabBtns) b.addEventListener('click', () => showTab(b.dataset.panel));
  showTab(openTab.get(l.id) || 'details');

  // Actions
  const apply = node.querySelector('.apply');
  const url = safeUrl(l.applyUrl);
  if (url && !closed) {
    apply.href = url;
    apply.textContent = 'Apply';
    apply.setAttribute('aria-label', `Apply: ${l.title} at ${l.company} (opens employer site)`);
  } else {
    apply.removeAttribute('href');
    apply.setAttribute('aria-disabled', 'true');
    apply.textContent = closed ? 'No longer accepting' : 'No link';
  }

  const save = node.querySelector('.actions .save');
  save.setAttribute('aria-pressed', String(!!st.saved));
  save.textContent = st.saved ? '★ Saved' : '☆ Save';
  save.addEventListener('click', () => { setStatus(l, { saved: !getStatus(l.id).saved }); render(); });

  const appliedBtn = node.querySelector('.actions .applied');
  appliedBtn.setAttribute('aria-pressed', String(!!st.applied));
  appliedBtn.textContent = st.applied ? '✓ Applied' : 'Mark applied';
  appliedBtn.addEventListener('click', () => {
    const now = !getStatus(l.id).applied;
    setStatus(l, { applied: now, appliedAt: now ? new Date().toISOString() : null });
    render();
  });

  // Extra office-specific apply links when one internship is posted for several offices
  const more = node.querySelector('.more-links');
  const links = (l.applyLinks || []).filter(x => safeUrl(x.url) && x.url !== l.applyUrl);
  if (links.length && !closed) {
    more.append('Also posted for: ');
    for (const x of links) {
      const a = document.createElement('a');
      a.href = safeUrl(x.url); a.target = '_blank'; a.rel = 'noopener noreferrer';
      a.textContent = x.label || 'another office';
      more.append(a);
    }
  } else more.remove();

  return node;
}

// ── cover letters ──
// Written on demand by Claude with the visitor's own API key, straight from this browser.
// The resume, contact details, key and letters live only in localStorage.
const MODEL = 'claude-opus-5-5';
const PRICE_IN = 4 / 1e6, PRICE_OUT = 20 / 1e6, PRICE_CACHE_READ = 0.4 / 1e6, PRICE_CACHE_WRITE = 5 / 1e6;

const hasResume = () => !!((profile.resumeText || '').trim() || resumePdf?.data);
const profileReady = () => !!((profile.name || '').trim() && hasResume());

function fmtPhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  const t = d.length === 11 && d[0] === '1' ? d.slice(1) : d;
  return t.length === 10 ? `(${t.slice(0, 3)}) ${t.slice(3, 6)}-${t.slice(6)}` : String(p || '').trim();
}

function letterHeader(l) {
  const contact = [profile.location, fmtPhone(profile.phone), profile.email].map(s => (s || '').trim()).filter(Boolean).join(' · ');
  const today = new Date().toLocaleDateString('en-US', { timeZone: TZ, month: 'long', day: 'numeric', year: 'numeric' });
  const lines = [(profile.name || '').trim(), contact, (profile.links || '').trim(), '', today, '', 'Hiring Team', l.company];
  const loc = (l.locations || [])[0];
  if (loc) lines.push(loc);
  const showTerm = l.term && !/not stated|Year-round/.test(l.term) && !l.title.toLowerCase().includes(l.term.toLowerCase());
  lines.push('', `Re: ${l.title}${showTerm ? ` (${l.term})` : ''}`);
  return lines.filter((x, i, a) => !(x === '' && a[i - 1] === '')).join('\n').replace(/^\n+/, '') + '\n\n';
}

const SYSTEM_PROMPT = `You write cover letters for a college student applying to internships. Each letter must read as if the student wrote it for this one posting, and it must make a hiring manager want to interview them.

How to write it:
- Ground everything in the student's resume and notes. Use only experience, skills, numbers, schools, organizations and dates that appear there. Never invent or inflate anything: no made-up metrics, tools, clients, awards or titles. If something the posting asks for isn't in the resume, show related strengths or eagerness to learn instead; don't claim it.
- Tailor it to the posting. Pick the two or three resume experiences that best match what this role does day to day and the skills it asks for, and connect each one explicitly to a responsibility in the posting. Name the team, program or kind of work described in the posting.
- Show genuine, specific interest in the company: refer to what the posting says about the company, its brands, products, clients or audience. Don't state facts about the company that aren't in the posting or widely known, and never guess at recent news.
- Open with a confident first sentence that says which internship they're applying for and gives a concrete reason they fit. No clichés ("I am writing to express my interest", "I believe I would be a great fit", "passionate", "dynamic", "fast-paced", "hit the ground running").
- Voice: warm, professional, specific, written in the first person as a capable student. Plain American English. Vary sentence length. No em dashes. No bullet points.
- Length: 3 or 4 short paragraphs, 250 to 350 words for the body.
- Mention availability for the internship's term if it's known, and the student's school, major and graduation date if provided.

Format: Output only the letter, starting with the salutation and ending with the closing and the student's name. The page already adds the student's contact header, the date and the company address above it, so don't repeat those. Use "Dear Hiring Team," unless the posting names the hiring manager. Close with "Sincerely," and the student's full name. Plain text, paragraphs separated by one blank line, no markdown.`;

function profileBlocks() {
  const lines = [
    `Name: ${profile.name || ''}`,
    profile.location && `Based in: ${profile.location}`,
    profile.school && `School, major and graduation: ${profile.school}`,
    profile.links && `Links: ${profile.links}`,
  ].filter(Boolean);
  const blocks = [];
  if (resumePdf?.data) {
    blocks.push({ type: 'text', text: 'The student\'s resume is attached as a PDF.' });
    blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: resumePdf.data }, title: 'Resume' });
  }
  let text = `<student>\n${lines.join('\n')}\n</student>`;
  if ((profile.resumeText || '').trim()) text += `\n\n<resume>\n${profile.resumeText.trim()}\n</resume>`;
  if ((profile.about || '').trim()) text += `\n\n<student_notes>\n${profile.about.trim()}\n</student_notes>`;
  // Cache the (identical) profile prefix so a run of letters only pays for it once.
  blocks.push({ type: 'text', text, cache_control: { type: 'ephemeral' } });
  return blocks;
}

function postingText(l) {
  return [
    `Company: ${l.company}`,
    `Title: ${l.title}`,
    l.industries?.length && `Industry: ${l.industries.join(', ')}`,
    l.term && `Term: ${l.term}${l.termInferred ? ' (estimated)' : ''}`,
    l.locations?.length && `Location: ${l.locations.join(' / ')}${l.workplace === 'hybrid' ? ' (hybrid)' : ''}`,
    l.pay && `Pay: ${l.pay}`,
    l.eligibility?.length && `Eligibility: ${l.eligibility.join('; ')}`,
    '',
    l.description ? `Posting text:\n${l.description}` : 'The full posting text is not available; work from the title and company.',
  ].filter(x => x !== undefined && x !== false && x !== null).join('\n');
}

function friendlyError(err) {
  const status = err?.status;
  const msg = String(err?.error?.error?.message || err?.message || err || '');
  if (status === 401) return 'Claude did not accept your API key. Open My profile and paste the key again.';
  if (status === 403) return 'This API key is not allowed to make this request. Check the key in the Claude Console.';
  if (/credit balance/i.test(msg)) return 'Your Claude account is out of credit. Add credit under Billing in the Claude Console, then try again.';
  if (status === 429) return 'Too many requests right now. Wait a minute and try again.';
  if (status === 529 || status >= 500) return 'Claude is busy at the moment. Try again in a minute.';
  if (status === 413 || /too large/i.test(msg)) return 'Your resume file is too large to send. Try pasting the resume text instead of the PDF.';
  if (/Failed to fetch|NetworkError|Load failed|Connection error/i.test(msg)) return 'Could not reach Claude. Check your internet connection and try again.';
  return `Something went wrong: ${msg.slice(0, 200)}`;
}

async function writeLetter(l, note = '') {
  if (drafting.has(l.id)) return;
  const controller = new AbortController();
  const job = { text: '', abort: controller };
  drafting.set(l.id, job);
  refreshLetterPanel(l);
  const header = letterHeader(l);
  try {
    const { default: Anthropic } = await import('./vendor/anthropic-sdk.js');
    const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
    let ask = `Write my cover letter for this internship.\n\n<posting>\n${postingText(l)}\n</posting>`;
    const prev = letters[l.id]?.text;
    if (note.trim()) {
      ask += `\n\nAdjustments I'd like: ${note.trim()}`;
      if (prev) ask += `\n\nMy current draft, to revise rather than start over:\n<draft>\n${prev}\n</draft>`;
    }
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: 'medium' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: [...profileBlocks(), { type: 'text', text: ask }] }],
    }, { signal: controller.signal });
    stream.on('text', delta => { job.text += delta; updateDraftText(l.id, header + job.text); });
    const msg = await stream.finalMessage();
    if (msg.stop_reason === 'refusal') throw new Error('Claude declined to write this letter. Try editing your profile notes or the request.');
    const body = msg.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
    if (!body) throw new Error('Claude returned an empty letter. Try again.');
    const u = msg.usage || {};
    const cost = (u.input_tokens || 0) * PRICE_IN + (u.output_tokens || 0) * PRICE_OUT
      + (u.cache_read_input_tokens || 0) * PRICE_CACHE_READ + (u.cache_creation_input_tokens || 0) * PRICE_CACHE_WRITE;
    letters[l.id] = { text: `${header}${body}\n`, createdAt: new Date().toISOString(), cost, company: l.company, title: l.title };
    persistLetters();
    drafting.delete(l.id);
  } catch (err) {
    drafting.delete(l.id);
    if (controller.signal.aborted) { refreshLetterPanel(l); return; }
    console.error(err);
    // Our own errors (refusal, empty letter) read fine as-is; API and network errors get a plain-English version.
    const own = !err?.status && err instanceof Error && !/fetch|connection|network/i.test(err.message) && err.constructor === Error;
    letterErrors.set(l.id, own ? err.message : friendlyError(err));
  }
  render();
}

function persistLetters() {
  if (!saveJson(LETTERS_KEY, letters)) alert('Your browser storage is full, so this letter could not be saved. Download it now, or remove the resume PDF from your profile to free space.');
}

function refreshLetterPanel(l) {
  const card = els.list.querySelector(`.card[data-id="${CSS.escape(l.id)}"]`);
  const panel = card?.querySelector('.panel-letter');
  if (panel && !panel.hidden) renderLetterPanel(l, panel);
}
function updateDraftText(id, text) {
  const ta = els.list.querySelector(`.card[data-id="${CSS.escape(id)}"] .letter-text`);
  if (ta) { ta.value = text; }
}

function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter(k => k !== null && k !== undefined && k !== false));
  return n;
}

function renderLetterPanel(l, panel) {
  panel.innerHTML = '';
  const job = drafting.get(l.id);
  const saved = letters[l.id];
  const err = letterErrors.get(l.id);
  if (err) panel.append(el('p', { className: 'letter-error', role: 'alert', textContent: err }));

  if (job) {
    panel.append(el('p', { className: 'letter-status' }, el('span', { className: 'spinner' }), 'Claude is writing your letter for this posting…'));
    panel.append(el('textarea', { className: 'letter-text', readOnly: true, value: letterHeader(l) + job.text, 'aria-label': 'Cover letter (being written)' }));
    panel.append(el('div', { className: 'letter-tools' }, el('button', { type: 'button', textContent: 'Stop', onclick: () => job.abort.abort() })));
    return;
  }

  if (!saved) {
    const box = el('div', { className: 'letter-empty' });
    if (l.missing) {
      box.append(el('p', { textContent: 'This internship is no longer listed, so there’s no posting to write a letter for.' }));
    } else if (!profileReady() || !apiKey) {
      const missing = [!(profile.name || '').trim() && 'your name', !hasResume() && 'your resume', !apiKey && 'a Claude API key'].filter(Boolean);
      box.append(el('p', { textContent: `Get a cover letter written for this exact posting from your resume. First add ${missing.join(', ').replace(/, ([^,]*)$/, ' and $1')} in My profile (stored only in this browser).` }));
      box.append(el('button', { type: 'button', className: 'primary', textContent: 'Set up my profile', onclick: openProfile }));
    } else {
      box.append(el('p', { textContent: `Claude reads this posting and your resume and drafts a letter for ${l.company}. You can edit it after. Costs about 5–10¢ on your API key.` }));
      const note = el('input', { type: 'text', placeholder: 'Optional: anything to emphasize (e.g. my TikTok campaign)', 'aria-label': 'Anything to emphasize' });
      box.append(el('div', { className: 'rewrite-row' }, note,
        el('button', { type: 'button', className: 'primary write-letter', textContent: 'Write my cover letter', onclick: () => { letterErrors.delete(l.id); writeLetter(l, note.value); } })));
    }
    panel.append(box);
    return;
  }

  const ta = el('textarea', { className: 'letter-text', value: saved.text, spellcheck: true, 'aria-label': `Cover letter for ${l.title} at ${l.company}` });
  let t;
  ta.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => { letters[l.id] = { ...letters[l.id], text: ta.value, editedAt: new Date().toISOString() }; persistLetters(); }, 300);
  });
  panel.append(ta);

  const fileBase = `Cover letter - ${l.company} - ${l.title}`.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  const copyBtn = el('button', { type: 'button', textContent: 'Copy' });
  copyBtn.onclick = async () => {
    try { await navigator.clipboard.writeText(ta.value); } catch { ta.select(); document.execCommand('copy'); }
    copyBtn.textContent = 'Copied'; setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
  };
  panel.append(el('div', { className: 'letter-tools' },
    copyBtn,
    el('button', { type: 'button', textContent: 'Download .txt', onclick: () => download(`${fileBase}.txt`, ta.value, 'text/plain') }),
    el('button', { type: 'button', textContent: 'Print / PDF', onclick: () => printLetter(ta.value) }),
    el('button', { type: 'button', className: 'link-btn', textContent: 'Delete letter', onclick: () => {
      if (!confirm('Delete this cover letter?')) return;
      delete letters[l.id]; persistLetters(); render();
    } }),
  ));

  if (!l.missing && apiKey && profileReady()) {
    const note = el('input', { type: 'text', placeholder: 'Ask for changes: shorter, more about my retail job…', 'aria-label': 'Changes to make' });
    panel.append(el('div', { className: 'rewrite-row' }, note,
      el('button', { type: 'button', textContent: 'Rewrite', onclick: () => {
        if (!note.value.trim() && !confirm('Write a fresh letter? Your edits to this one will be replaced.')) return;
        letterErrors.delete(l.id); writeLetter(l, note.value);
      } })));
  }
  const bits = [`Drafted ${fmtDate(saved.createdAt)}`];
  if (saved.editedAt) bits.push(`edited ${fmtDate(saved.editedAt)}`);
  if (saved.cost) bits.push(`cost about ${saved.cost < 0.01 ? '<1' : Math.round(saved.cost * 100)}¢`);
  bits.push('Read it over before sending: check every detail is true and add anything personal.');
  panel.append(el('p', { className: 'letter-note', textContent: bits.join(' · ') }));
}

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function printLetter(text) {
  let area = document.getElementById('printArea');
  if (!area) { area = el('div', { id: 'printArea' }); document.body.append(area); }
  area.textContent = text;
  document.body.classList.add('printing-letter');
  const done = () => { document.body.classList.remove('printing-letter'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
  setTimeout(done, 1000);
}

// ── profile dialog ──
function updateProfileButton() {
  const ready = profileReady() && !!apiKey;
  els.profileBtn.classList.toggle('needs-setup', !ready);
  els.profileBtnLabel.textContent = ready ? (profile.name || 'My profile').split(' ')[0] + '’s profile' : 'Set up cover letters';
}

function showPdfName() {
  els.pdfName.textContent = resumePdf ? `Attached: ${resumePdf.name}` : '';
  els.pdfRemove.hidden = !resumePdf;
}

function openProfile() {
  const f = els.form.elements;
  for (const k of ['name', 'location', 'phone', 'email', 'links', 'school', 'resumeText', 'about']) f[k].value = profile[k] || '';
  f.apiKey.value = apiKey;
  showPdfName();
  if (typeof els.dialog.showModal === 'function') els.dialog.showModal(); else els.dialog.setAttribute('open', '');
}
function closeProfile() { if (els.dialog.open) els.dialog.close(); }

els.profileBtn.addEventListener('click', openProfile);
els.profileClose.addEventListener('click', closeProfile);
els.form.addEventListener('submit', e => {
  e.preventDefault();
  const f = els.form.elements;
  const next = {};
  for (const k of ['name', 'location', 'phone', 'email', 'links', 'school', 'resumeText', 'about']) next[k] = f[k].value.trim();
  profile = next;
  apiKey = f.apiKey.value.trim();
  const ok = saveJson(PROFILE_KEY, profile) && saveText(API_KEY_KEY, apiKey);
  if (!ok) { alert('Your browser would not save the profile (storage is full or blocked). Try removing the resume PDF.'); return; }
  closeProfile();
  updateProfileButton();
  render();
});
els.pdfInput.addEventListener('change', async () => {
  const file = els.pdfInput.files?.[0];
  els.pdfInput.value = '';
  if (!file) return;
  if (file.type && file.type !== 'application/pdf') { alert('Choose a PDF file.'); return; }
  if (file.size > 2.5 * 1024 * 1024) { alert('That PDF is over 2.5 MB. Paste your resume text instead, or export a smaller PDF.'); return; }
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  const next = { name: file.name, data: btoa(bin) };
  if (!saveJson(RESUME_PDF_KEY, next)) { alert('Your browser storage is full, so the PDF could not be saved. Paste the resume text instead.'); return; }
  resumePdf = next;
  showPdfName();
});
els.pdfRemove.addEventListener('click', () => {
  resumePdf = null;
  try { localStorage.removeItem(RESUME_PDF_KEY); } catch { /* ignore */ }
  showPdfName();
});
els.profileClear.addEventListener('click', () => {
  if (!confirm('Delete your profile, resume and API key from this browser? Your saved letters stay.')) return;
  profile = {}; apiKey = ''; resumePdf = null;
  for (const k of [PROFILE_KEY, API_KEY_KEY, RESUME_PDF_KEY]) { try { localStorage.removeItem(k); } catch { /* ignore */ } }
  els.form.reset(); showPdfName(); closeProfile(); updateProfileButton(); render();
});

// ── export / import ──
// The export holds marks, letters and profile, but never the API key.
els.exportBtn.addEventListener('click', () => {
  const payload = { exportedAt: new Date().toISOString(), statuses, letters, profile, resumePdf };
  download(`internship-list-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(payload, null, 1), 'application/json');
});
els.importInput.addEventListener('change', async () => {
  const file = els.importInput.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const incoming = parsed.statuses || (parsed.letters || parsed.profile ? {} : parsed);
    if (typeof incoming !== 'object' || Array.isArray(incoming)) throw new Error('bad file');
    let n = 0;
    for (const [id, st] of Object.entries(incoming)) {
      if (!st || typeof st !== 'object') continue;
      const cur = statuses[id] || {};
      statuses[id] = { ...cur, ...st, saved: !!(cur.saved || st.saved), applied: !!(cur.applied || st.applied) };
      n++;
    }
    saveJson(STATUS_KEY, statuses);
    let nl = 0;
    if (parsed.letters && typeof parsed.letters === 'object') {
      for (const [id, lt] of Object.entries(parsed.letters)) {
        if (!lt?.text || typeof lt.text !== 'string') continue;
        if (!letters[id] || (lt.editedAt || lt.createdAt || '') > (letters[id].editedAt || letters[id].createdAt || '')) { letters[id] = lt; nl++; }
      }
      persistLetters();
    }
    let gotProfile = false;
    if (parsed.profile && typeof parsed.profile === 'object' && !profileReady()) {
      profile = Object.fromEntries(Object.entries(parsed.profile).filter(([, v]) => typeof v === 'string'));
      saveJson(PROFILE_KEY, profile);
      gotProfile = true;
      if (parsed.resumePdf?.data && !resumePdf && saveJson(RESUME_PDF_KEY, parsed.resumePdf)) resumePdf = parsed.resumePdf;
    }
    updateProfileButton();
    render();
    alert(`Imported ${n} saved/applied internship${n === 1 ? '' : 's'}, ${nl} cover letter${nl === 1 ? '' : 's'}${gotProfile ? ' and your profile (add your API key again in My profile)' : ''}.`);
  } catch {
    alert('That file could not be imported. Choose a file made with “Export my list”.');
  }
  els.importInput.value = '';
});

updateProfileButton();
load();
