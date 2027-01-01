'use strict';

// Ensure a developer's .env or hosting shell cannot redirect tests to a live database.
// loadDotEnv preserves variables even when they were explicitly set to an empty string.
for (const key of ['MOBILE_AUTH_MODE','SUPABASE_PUBLISHABLE_KEY','SUPABASE_SECRET_KEY','SUPABASE_DB_URL','DATABASE_URL','ADMIN_EMAIL','ADMIN_PASSWORD','RESET_OWNER_PASSWORD']) {
  process.env[key] = '';
}

/**
 * QuoteDesk Data Persistence, Catalogue Seeding, Incremental Sync & Regression Suite
 *
 * Covers all 12 required scenarios end-to-end against a real SQLite database,
 * real Express server (including restarts), two separate authenticated sessions,
 * and the actual CSV / snapshot helper logic from public/app.js.
 */

process.env.QUOTEDESK_LOCAL_EMAIL = 'true';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawn } = require('node:child_process');

const { loadConfig } = require('../server/config');
const { initDatabase } = require('../server/db');
const { ensureCatalogueSeeded } = require('../server/catalogue-seed');

const PORT = 3461;
const BASE = `http://127.0.0.1:${PORT}`;
const JWT_SECRET = crypto.randomBytes(40).toString('base64url');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'quotedesk-persist-'));
const DB_FILE = path.join(TMP_DIR, 'persist.sqlite');

const OWNER_EMAIL = 'owner@quotedesk.test';
const OWNER_PW = 'OwnerPass!2026';
const SECOND_EMAIL = 'editor2@quotedesk.test';
const SECOND_PW = 'EditorPass!2026';

let serverProc = null;
let ownerJar = null;
let secondJar = null;

async function waitForServer(url, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${url}/api/ready`);
      if (r.ok) return;
    } catch {
      // booting
    }
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error('Server failed to start within timeout');
}

function startServer() {
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      DB_FILE,
      JWT_SECRET,
      COOKIE_SECURE: 'never',
      ALLOW_OPEN_SETUP: 'true',
      NODE_ENV: 'test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  return proc;
}

async function stopServer(proc) {
  if (!proc || proc.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch { /* ignore */ }
      resolve();
    }, 3000);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try { proc.kill('SIGTERM'); } catch { resolve(); }
  });
}

async function restartServer() {
  await stopServer(serverProc);
  serverProc = startServer();
  await waitForServer(BASE);
}

function parseSetCookies(res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const map = {};
  for (const raw of list) {
    const first = raw.split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) map[first.slice(0, eq).trim()] = first.slice(eq + 1).trim();
  }
  return map;
}

function cookieHeader(jar) {
  return Object.entries(jar)
    .filter(([, v]) => Boolean(v))
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function authHeaders(jar, extra = {}) {
  const h = { Cookie: cookieHeader(jar), ...extra };
  if (jar.qd_csrf) h['X-CSRF-Token'] = jar.qd_csrf;
  return h;
}

async function login(email, password) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  assert.equal(r.status, 200, `Login failed for ${email}`);
  return parseSetCookies(r);
}

async function logout(jar) {
  const r = await fetch(`${BASE}/api/auth/logout`, {
    method: 'POST',
    headers: authHeaders(jar)
  });
  assert.equal(r.status, 200);
}

async function pullAllChanges(jar, company, kind, limit = 200) {
  const all = [];
  let since = '';
  let afterId = '';
  let hasMore = true;
  let pages = 0;
  while (hasMore && pages < 50) {
    pages += 1;
    const qs = new URLSearchParams({ kind, limit: String(limit), includeDeleted: '0' });
    if (since) qs.set('since', since);
    if (afterId) qs.set('afterId', afterId);
    const r = await fetch(`${BASE}/api/${company}/changes?${qs.toString()}`, {
      headers: authHeaders(jar)
    });
    assert.equal(r.status, 200);
    const data = await r.json();
    all.push(...data.items);
    if (data.nextCursor) {
      since = data.nextCursor.updatedAt;
      afterId = data.nextCursor.id;
    }
    hasMore = Boolean(data.hasMore);
  }
  return { items: all, pages };
}

/**
 * Extracts and executes the real CSV parser/mapper/planner functions from public/app.js
 * inside an isolated VM context so Test 10 exercises production frontend code directly.
 */
function loadFrontendCsvHelpers(existingProducts) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const extractFn = (name) => {
    const startIdx = src.indexOf(`function ${name}(`);
    assert.ok(startIdx >= 0, `Could not find function ${name} in public/app.js`);
    let i = src.indexOf('{', startIdx);
    let depth = 0;
    for (; i < src.length; i++) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') {
        depth -= 1;
        if (depth === 0) return src.slice(startIdx, i + 1);
      }
    }
    throw new Error(`Unclosed function ${name}`);
  };
  const ctx = vm.createContext({
    db: { products: JSON.parse(JSON.stringify(existingProducts)) },
    page: 'products',
    uid: () => 'csv-' + crypto.randomUUID(),
    safeNum: (v, min = 0, max = Infinity) => {
      const n = Number(v);
      if (!Number.isFinite(n)) return Math.max(min, 0);
      return Math.min(max, Math.max(min, n));
    }
  });
  vm.runInContext(
    `${extractFn('parseCsvRows')}\n${extractFn('mapCsvProducts')}\n${extractFn('buildCsvImportPlan')}`,
    ctx
  );
  return {
    parseCsvRows: ctx.parseCsvRows,
    mapCsvProducts: ctx.mapCsvProducts,
    buildCsvImportPlan: ctx.buildCsvImportPlan
  };
}

test.before(async () => {
  serverProc = startServer();
  await waitForServer(BASE);

  // Create owner account via first-run setup
  const setupRes = await fetch(`${BASE}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Test Owner', email: OWNER_EMAIL, password: OWNER_PW })
  });
  assert.equal(setupRes.status, 201);
  ownerJar = parseSetCookies(setupRes);

  // Create second authorized editor account (simulating another user/device)
  const userRes = await fetch(`${BASE}/api/auth/users`, {
    method: 'POST',
    headers: authHeaders(ownerJar, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      name: 'Second Editor',
      email: SECOND_EMAIL,
      password: SECOND_PW,
      role: 'editor',
      companies: ['alliance', 'green-gallery']
    })
  });
  assert.equal(userRes.status, 201);
  secondJar = await login(SECOND_EMAIL, SECOND_PW);
});

test.after(async () => {
  await stopServer(serverProc);
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('Catalogue initialized once with all 301 products (54 Alliance, 226 GG plants, 21 GG others)', async () => {
  const allBoot = await (await fetch(`${BASE}/api/alliance/bootstrap`, { headers: authHeaders(ownerJar) })).json();
  const ggBoot = await (await fetch(`${BASE}/api/green-gallery/bootstrap`, { headers: authHeaders(ownerJar) })).json();

  assert.equal(allBoot.products.length, 54, 'Alliance must have 54 predefined products');
  const ggPlants = ggBoot.products.filter((p) => p.itemType !== 'other');
  const ggOthers = ggBoot.products.filter((p) => p.itemType === 'other');
  assert.equal(ggPlants.length, 226, 'Green Gallery must have 226 predefined plants');
  assert.equal(ggOthers.length, 21, 'Green Gallery must have 21 predefined other items');
  assert.equal(allBoot.products.length + ggBoot.products.length, 301, 'Total must be 301 products');
});

test('Test 1: Change Alliance Cuplock Vertical from Rs.70 to Rs.85, reload, restart & reject stale seed overwrite', async () => {
  const getRes = await fetch(`${BASE}/api/alliance/products/all-cuplock-v30`, { headers: authHeaders(ownerJar) });
  assert.equal(getRes.status, 200);
  const original = await getRes.json();
  assert.equal(original.rate, 70);

  const putRes = await fetch(`${BASE}/api/alliance/products/all-cuplock-v30`, {
    method: 'PUT',
    headers: authHeaders(ownerJar, {
      'Content-Type': 'application/json',
      'If-Match': `"${original.version}"`
    }),
    body: JSON.stringify({ ...original, rate: 85 })
  });
  assert.equal(putRes.status, 200);
  const updated = await putRes.json();
  assert.equal(updated.record.rate, 85);
  assert.equal(updated.version, original.version + 1);

  // Attempt stale unversioned catalogue-seed overwrite via /sync (the exact old bug!)
  const staleSync = await fetch(`${BASE}/api/alliance/sync`, {
    method: 'POST',
    headers: authHeaders(ownerJar, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      changes: {
        products: [{ ...original, rate: 70 }] // No baseVersion!
      }
    })
  });
  assert.equal(staleSync.status, 200);
  const staleResult = await staleSync.json();
  assert.equal(staleResult.applied.products.length, 0, 'Unversioned stale seed must NOT overwrite DB');
  assert.equal(staleResult.conflicts.length, 1, 'Conflict must be reported');

  // Restart server and verify Rs.85 remains authoritative
  await restartServer();
  ownerJar = await login(OWNER_EMAIL, OWNER_PW);
  const afterRestart = await (await fetch(`${BASE}/api/alliance/products/all-cuplock-v30`, { headers: authHeaders(ownerJar) })).json();
  assert.equal(afterRestart.rate, 85);
  assert.equal(afterRestart.gst, original.gst);
  assert.equal(afterRestart.unit, original.unit);
});

test('Test 2: Update Green Gallery plant height, bag size, and rate; verify persistence after reload', async () => {
  const getRes = await fetch(`${BASE}/api/green-gallery/products/gg-ng-1`, { headers: authHeaders(ownerJar) });
  assert.equal(getRes.status, 200);
  const plant = await getRes.json();

  const putRes = await fetch(`${BASE}/api/green-gallery/products/gg-ng-1`, {
    method: 'PUT',
    headers: authHeaders(ownerJar, {
      'Content-Type': 'application/json',
      'If-Match': `"${plant.version}"`
    }),
    body: JSON.stringify({
      ...plant,
      height: '5 ft',
      bagSize: '18 Inch Pot',
      rate: 675,
      category: 'Indoor Foliage'
    })
  });
  assert.equal(putRes.status, 200);

  // Verify via bootstrap (simulating reload) and ensure Alliance is untouched
  const ggBoot = await (await fetch(`${BASE}/api/green-gallery/bootstrap`, { headers: authHeaders(ownerJar) })).json();
  const reloaded = ggBoot.products.find((p) => p.id === 'gg-ng-1');
  assert.equal(reloaded.height, '5 ft');
  assert.equal(reloaded.bagSize, '18 Inch Pot');
  assert.equal(reloaded.rate, 675);
  assert.equal(reloaded.category, 'Indoor Foliage');
  assert.equal(reloaded.itemType, 'plant');

  const allBoot = await (await fetch(`${BASE}/api/alliance/bootstrap`, { headers: authHeaders(ownerJar) })).json();
  assert.equal(allBoot.products.length, 54, 'Alliance workspace must stay isolated');
});

test('Test 3: Delete a predefined product, restart server, verify it remains deleted', async () => {
  const targetRes = await fetch(`${BASE}/api/alliance/products/all-cuplock-v30`, { headers: authHeaders(ownerJar) });
  const target = await targetRes.json();
  // Delete a different predefined product so Test 1/5/10 keep using all-cuplock-v30
  const list = await (await fetch(`${BASE}/api/alliance/products`, { headers: authHeaders(ownerJar) })).json();
  const toDelete = list.find((p) => p.id !== 'all-cuplock-v30');
  assert.ok(toDelete);

  const delRes = await fetch(`${BASE}/api/alliance/products/${toDelete.id}`, {
    method: 'DELETE',
    headers: authHeaders(ownerJar, { 'If-Match': `"${toDelete.version}"` })
  });
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.equal(delBody.deleted, 1);

  // Restart server (re-runs startup migration / ensureCatalogueSeeded check)
  await restartServer();
  ownerJar = await login(OWNER_EMAIL, OWNER_PW);

  const afterList = await (await fetch(`${BASE}/api/alliance/products`, { headers: authHeaders(ownerJar) })).json();
  assert.ok(!afterList.some((p) => p.id === toDelete.id), 'Deleted predefined product must NOT be recreated');
  assert.equal(afterList.length, 53);

  // Verify stale re-insert without baseVersion is blocked as record_deleted conflict
  const resurrectAttempt = await fetch(`${BASE}/api/alliance/sync`, {
    method: 'POST',
    headers: authHeaders(ownerJar, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ changes: { products: [toDelete] } })
  });
  const resBody = await resurrectAttempt.json();
  assert.equal(resBody.applied.products.length, 0);
  assert.equal(resBody.conflicts[0].reason, 'record_deleted');
});

test('Test 4: Create a new product, logout and login, verify it remains available', async () => {
  const newProd = {
    id: 'custom-scaffold-clamp-99',
    name: 'Heavy Swivel Clamp',
    code: 'ALL-SWIVEL-99',
    hsn: '73084000',
    unit: 'Nos',
    rate: 145,
    gst: 18,
    sizeWeight: '40x40mm | 1.1 Kg',
    description: 'Drop-forged steel swivel coupler',
    category: 'Clamps'
  };
  const createRes = await fetch(`${BASE}/api/alliance/products/${newProd.id}`, {
    method: 'PUT',
    headers: authHeaders(ownerJar, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(newProd)
  });
  assert.equal(createRes.status, 200);

  await logout(ownerJar);
  const unauthRes = await fetch(`${BASE}/api/alliance/products/${newProd.id}`, { headers: authHeaders(ownerJar) });
  assert.equal(unauthRes.status, 401);

  ownerJar = await login(OWNER_EMAIL, OWNER_PW);
  const fetchRes = await fetch(`${BASE}/api/alliance/products/${newProd.id}`, { headers: authHeaders(ownerJar) });
  assert.equal(fetchRes.status, 200);
  const persisted = await fetchRes.json();
  assert.equal(persisted.name, 'Heavy Swivel Clamp');
  assert.equal(persisted.rate, 145);
  assert.equal(persisted.category, 'Clamps');
});

test('Test 5: Historical quotation retains old rate and company/bank snapshot after catalogue & settings change', async () => {
  const quoteId = 'ALL-HIST-001';
  const createQuote = await fetch(`${BASE}/api/alliance/quotes/${quoteId}`, {
    method: 'PUT',
    headers: authHeaders(ownerJar, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      id: quoteId,
      clientCompany: 'Monday Steel Buyers',
      clientState: 'Maharashtra',
      bank: 'Original Bank',
      holder: 'Alliance Original',
      account: '111122223333',
      ifsc: 'ORIG0001111',
      bankDetails: { bank: 'Original Bank', holder: 'Alliance Original', account: '111122223333', ifsc: 'ORIG0001111' },
      companySnapshot: { name: 'Alliance Old Name', address: 'Old Address Pune', state: 'Maharashtra', gstin: '27OLDGST00001Z1' },
      items: [{
        productId: 'all-cuplock-v30',
        name: 'Cuplock Vertical (3.0 mtr)',
        unit: 'Kg',
        qty: 100,
        rate: 70,
        gst: 18
      }]
    })
  });
  assert.equal(createQuote.status, 200);

  // Now update catalogue product rate to Rs.95
  const prod = await (await fetch(`${BASE}/api/alliance/products/all-cuplock-v30`, { headers: authHeaders(ownerJar) })).json();
  await fetch(`${BASE}/api/alliance/products/all-cuplock-v30`, {
    method: 'PUT',
    headers: authHeaders(ownerJar, { 'Content-Type': 'application/json', 'If-Match': `"${prod.version}"` }),
    body: JSON.stringify({ ...prod, rate: 95 })
  });

  // Historical quotation MUST retain Rs.70/kg, total 8260, and its original snapshot!
  const histQuote = await (await fetch(`${BASE}/api/alliance/quotes/${quoteId}`, { headers: authHeaders(ownerJar) })).json();
  assert.equal(histQuote.items[0].rate, 70);
  assert.equal(histQuote.total, 8260);
  assert.equal(histQuote.companySnapshot.name, 'Alliance Old Name');
  assert.equal(histQuote.bankDetails.account, '111122223333');
});

test('Test 6: Update a product from session 1 and verify latest rate is visible from session 2', async () => {
  secondJar = await login(SECOND_EMAIL, SECOND_PW);
  const p1 = await (await fetch(`${BASE}/api/alliance/products/all-cuplock-v30`, { headers: authHeaders(ownerJar) })).json();
  const updRes = await fetch(`${BASE}/api/alliance/products/all-cuplock-v30`, {
    method: 'PUT',
    headers: authHeaders(ownerJar, { 'Content-Type': 'application/json', 'If-Match': `"${p1.version}"` }),
    body: JSON.stringify({ ...p1, rate: 92 })
  });
  assert.equal(updRes.status, 200);

  const p2 = await (await fetch(`${BASE}/api/alliance/products/all-cuplock-v30`, { headers: authHeaders(secondJar) })).json();
  assert.equal(p2.rate, 92);
  assert.equal(p2.version, p1.version + 1);
});

test('Test 7: Update company settings and bank details; restart server and verify persistence', async () => {
  const settingsPayload = {
    id: 'company-settings',
    name: 'Alliance Steel Fab Ltd',
    prefix: 'ALL',
    state: 'Maharashtra',
    gstin: '27CHJPP4491G1ZW',
    address: 'Plot 42, Talawade MIDC, Pune',
    phone: '9822001122',
    email: 'sales@alliance.test',
    validity: 21,
    bank: 'HDFC Bank',
    holder: 'Alliance Steel Fab Ltd',
    account: '998877665544',
    ifsc: 'HDFC0001234',
    banks: [{
      id: 'bank-hdfc-1',
      label: 'HDFC Current',
      bank: 'HDFC Bank',
      holder: 'Alliance Steel Fab Ltd',
      account: '998877665544',
      ifsc: 'HDFC0001234',
      isDefault: true
    }]
  };

  const putRes = await fetch(`${BASE}/api/alliance/settings/company-settings`, {
    method: 'PUT',
    headers: authHeaders(ownerJar, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(settingsPayload)
  });
  assert.equal(putRes.status, 200);

  await restartServer();
  ownerJar = await login(OWNER_EMAIL, OWNER_PW);

  const allBoot = await (await fetch(`${BASE}/api/alliance/bootstrap`, { headers: authHeaders(ownerJar) })).json();
  const s = allBoot.settings[0];
  assert.equal(s.name, 'Alliance Steel Fab Ltd');
  assert.equal(s.address, 'Plot 42, Talawade MIDC, Pune');
  assert.equal(s.banks[0].account, '998877665544');
  assert.equal(s.banks[0].ifsc, 'HDFC0001234');

  // Ensure Green Gallery settings remain completely separate
  const ggBoot = await (await fetch(`${BASE}/api/green-gallery/bootstrap`, { headers: authHeaders(ownerJar) })).json();
  assert.equal(ggBoot.settings.length, 0);
});

test('Test 8: Synchronize more than 500 quotations via batched pushes and paginated cursor pulls', async () => {
  const TOTAL = 530;
  const batchSize = 50;
  for (let start = 0; start < TOTAL; start += batchSize) {
    const quotes = [];
    for (let i = start; i < Math.min(TOTAL, start + batchSize); i++) {
      quotes.push({
        id: `ALL-BULK-${String(i).padStart(4, '0')}`,
        clientCompany: `Bulk Client ${i}`,
        items: [{ name: 'Bulk Steel Beam', qty: 1, rate: 100 + i, gst: 18 }]
      });
    }
    const r = await fetch(`${BASE}/api/alliance/sync`, {
      method: 'POST',
      headers: authHeaders(ownerJar, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ changes: { quotes }, deletes: [], returnRecords: false })
    });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.applied.quotes.length, quotes.length);
  }

  // Pull all quotes using paginated /changes endpoint (limit=200 -> multiple pages)
  const pulled = await pullAllChanges(ownerJar, 'alliance', 'quotes', 200);
  const bulkIds = new Set(pulled.items.filter((q) => q.id.startsWith('ALL-BULK-')).map((q) => q.id));
  assert.equal(bulkIds.size, TOTAL, 'All 530 bulk quotations must be returned with zero skipped rows');
  assert.ok(pulled.pages >= 3, 'Should paginate across at least 3 pages');
});

test('Test 9: Failed / unauthenticated save never reports false success', async () => {
  // Unauthenticated mutation must fail with 401
  const r = await fetch(`${BASE}/api/alliance/products/all-cuplock-v30`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Should Fail', rate: 999 })
  });
  assert.equal(r.status, 401);

  // Verify frontend app.js save() explicitly returns false when unauthenticated and tracks dirty/failed states
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.ok(appSrc.includes("if (!isCloudAuthenticated()) {\n      persistState = 'signed_out';"), 'save() must reject when signed out');
  assert.ok(appSrc.includes('async function persistRecord('), 'Must use async persistRecord awaiting DB confirmation');
  assert.ok(appSrc.includes("if (r.status === 409)"), 'Must handle 409 conflicts without silently discarding');
  assert.ok(appSrc.includes("persistState = 'failed'"), 'Must set failed state on unsuccessful save');
});

test('Test 10: CSV import with only product codes and rates updates rates while preserving all other fields', () => {
  const existing = [
    {
      id: 'all-cuplock-v30',
      company: 'alliance',
      name: 'Cuplock Vertical (3.0 mtr)',
      code: 'ALL-CUPLOCK-V30',
      hsn: '73084000',
      unit: 'Kg',
      rate: 70,
      gst: 18,
      sizeWeight: 'Size: 3.0 mtr | Weight: 13.5 Kg Approx.',
      description: 'Cup lock Vertical tube',
      image: 'data:image/jpeg;base64,AAA',
      category: 'Scaffolding',
      itemType: 'plant'
    },
    {
      id: 'gg-ng-1',
      company: 'green-gallery',
      name: 'Calathea',
      code: 'GG-NG-01',
      hsn: '060290',
      unit: 'Nos',
      rate: 400,
      gst: 0,
      height: '3 ft',
      bagSize: 'Nursery Bag',
      description: 'Ornamental plant',
      itemType: 'plant'
    }
  ];

  const { parseCsvRows, mapCsvProducts, buildCsvImportPlan } = loadFrontendCsvHelpers(existing);
  const csv = 'code,rate\n"ALL-CUPLOCK-V30",88\n"UNKNOWN-CODE",120\n';
  const parsed = mapCsvProducts(parseCsvRows(csv));
  const plan = buildCsvImportPlan(parsed.items, 'alliance', true);

  assert.equal(plan.length, 2);
  assert.equal(plan[0].action, 'update');
  assert.equal(plan[0].matchBy, 'code');
  assert.deepEqual(Object.keys(plan[0].patch), ['rate'], 'Only rate column should be patched');
  assert.equal(plan[0].patch.rate, 88);

  // Merge patch onto target and confirm EVERY other field is preserved untouched
  const merged = { ...plan[0].target, ...plan[0].patch };
  assert.equal(merged.gst, 18, 'GST must NOT be reset to 0');
  assert.equal(merged.unit, 'Kg');
  assert.equal(merged.hsn, '73084000');
  assert.equal(merged.sizeWeight, 'Size: 3.0 mtr | Weight: 13.5 Kg Approx.');
  assert.equal(merged.description, 'Cup lock Vertical tube');
  assert.equal(merged.image, 'data:image/jpeg;base64,AAA');
  assert.equal(merged.category, 'Scaffolding');

  // Unknown code without a name column must be skipped (no bogus duplicate/blank product created)
  assert.equal(plan[1].action, 'skip');
});

test('Test 11: Repeated and concurrent catalogue initialization causes no duplicates or overwrites', async () => {
  const testDbFile = path.join(TMP_DIR, 'seed-idemp.sqlite');
  const cfg = { ...loadConfig(), dbFile: testDbFile, databaseUrl: '' };
  const dbLayer = await initDatabase(cfg);

  try {
    // Run 5 concurrent initializations simultaneously
    const runs = await Promise.all([
      ensureCatalogueSeeded(dbLayer, { forceCheck: true }),
      ensureCatalogueSeeded(dbLayer, { forceCheck: true }),
      ensureCatalogueSeeded(dbLayer, { forceCheck: true }),
      ensureCatalogueSeeded(dbLayer, { forceCheck: true }),
      ensureCatalogueSeeded(dbLayer, { forceCheck: true })
    ]);

    const totalAllInserted = runs.reduce((acc, r) => acc + r.alliance.inserted, 0);
    const totalGgInserted = runs.reduce((acc, r) => acc + r['green-gallery'].inserted, 0);
    assert.equal(totalAllInserted, 54, 'Alliance must be inserted exactly once across concurrent runs');
    assert.equal(totalGgInserted, 247, 'Green Gallery must be inserted exactly once across concurrent runs');

    // Edit one product directly in DB and soft-delete another, then add a new seed version with 1 extra item
    const row = await dbLayer.stmts.getRecordById.get('alliance', 'products', 'alliance:products:all-cuplock-v30');
    const parsedRow = JSON.parse(row.data);
    parsedRow.rate = 111;
    await dbLayer.stmts.updateRecord.run(JSON.stringify(parsedRow), new Date().toISOString(), 2, 'tester', row.id, 'alliance', 'products');

    const delId = 'alliance:products:all-cuplock-v20';
    const delRow = await dbLayer.stmts.getRecordById.get('alliance', 'products', delId);
    if (delRow) {
      await dbLayer.stmts.softDeleteRecord.run(new Date().toISOString(), new Date().toISOString(), 2, 'tester', 'alliance', 'products', delId, 'all-cuplock-v20');
    }

    const v2SeedPath = path.join(TMP_DIR, 'seed-v2.json');
    const baseSeed = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'catalogue-seed.json'), 'utf8'));
    baseSeed.version = '3.3.0-test';
    baseSeed.alliance.push({
      id: 'all-new-v33-item',
      company: 'alliance',
      name: 'New V3.3 Beam',
      code: 'ALL-V33-BEAM',
      hsn: '73084000',
      unit: 'Nos',
      rate: 555,
      gst: 18,
      description: 'Added in migration 3.3.0'
    });
    fs.writeFileSync(v2SeedPath, JSON.stringify(baseSeed));

    const migSummary = await ensureCatalogueSeeded(dbLayer, { seedFilePath: v2SeedPath, forceCheck: true });
    assert.equal(migSummary.alliance.inserted, 1, 'Migration must insert ONLY the 1 genuinely new product');

    const afterEdit = JSON.parse((await dbLayer.stmts.getRecordById.get('alliance', 'products', 'alliance:products:all-cuplock-v30')).data);
    assert.equal(afterEdit.rate, 111, 'Edited product rate must NOT be overwritten by migration');

    if (delRow) {
      const afterDel = await dbLayer.stmts.getRecordById.get('alliance', 'products', delId);
      assert.ok(afterDel.deleted_at, 'Soft-deleted product must NOT be resurrected by migration');
    }
  } finally {
    dbLayer.close();
  }
});

test('Test 12: Concurrent edits from two authorized users detect conflict with no silent overwrite', async () => {
  secondJar = await login(SECOND_EMAIL, SECOND_PW);
  const baseProd = await (await fetch(`${BASE}/api/alliance/products/all-cuplock-v30`, { headers: authHeaders(ownerJar) })).json();

  // Both users edit based on the exact same baseVersion simultaneously
  const [res1, res2] = await Promise.all([
    fetch(`${BASE}/api/alliance/products/all-cuplock-v30`, {
      method: 'PUT',
      headers: authHeaders(ownerJar, {
        'Content-Type': 'application/json',
        'If-Match': `"${baseProd.version}"`
      }),
      body: JSON.stringify({ ...baseProd, rate: 101 })
    }),
    fetch(`${BASE}/api/alliance/products/all-cuplock-v30`, {
      method: 'PUT',
      headers: authHeaders(secondJar, {
        'Content-Type': 'application/json',
        'If-Match': `"${baseProd.version}"`
      }),
      body: JSON.stringify({ ...baseProd, rate: 202 })
    })
  ]);

  const statuses = [res1.status, res2.status].sort();
  assert.deepEqual(statuses, [200, 409], 'Exactly one concurrent edit must win (200) and the other must get 409');

  const loserBody = res1.status === 409 ? await res1.json() : await res2.json();
  assert.equal(loserBody.serverVersion, baseProd.version + 1);
  assert.ok(loserBody.record, 'Conflict response must include latest server record for user resolution');

  const winnerRate = res1.status === 200 ? 101 : 202;
  const finalProd = await (await fetch(`${BASE}/api/alliance/products/all-cuplock-v30`, { headers: authHeaders(ownerJar) })).json();
  assert.equal(finalProd.rate, winnerRate, 'Winning update must remain intact');
});
