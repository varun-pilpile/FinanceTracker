const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasSandbox, makeMockThread } = require('./helpers/gas-sandbox');

test('end-to-end Gmail sync, latest email balance only, 7 PM notification with 1-tap key, and no-reprompt after categorization', () => {
  const threads = [
    makeMockThread('th1', [
      {
        messageId: 'msg-swiggy',
        date: new Date('2026-11-28T13:00:00+05:30'),
        from: 'alerts@hdfcbank.net',
        subject: 'UPI txn alert',
        body: 'Rs. 450.00 is debited from account **4321 to VPA swiggy@okicici on 28-11-26. Available Balance is Rs. 1,24,530.50.'
      },
      {
        messageId: 'msg-ramesh',
        date: new Date('2026-11-28T16:30:00+05:30'),
        from: 'alerts@hdfcbank.net',
        subject: 'UPI txn alert',
        body: 'Rs. 700.00 is debited from account **4321 to VPA ramesh@okaxis on 28-11-26.'
      }
    ]),
    makeMockThread('th2', [
      {
        messageId: 'msg-cc',
        date: new Date('2026-11-28T17:15:00+05:30'),
        from: 'alerts@icicibank.com',
        subject: 'Credit Card Alert',
        body: 'Your ICICI Bank Credit Card XX7744 has been used for a transaction of INR 1,200.00 at LOCAL BAKERY. Available Credit Limit: INR 88,800.00.'
      }
    ])
  ];

  const sandbox = createGasSandbox({
    gmailThreads: threads,
    initialProperties: {
      TELEGRAM_BOT_TOKEN: '12345:TEST_TOKEN',
      TELEGRAM_CHAT_ID: '99887766',
      WEB_APP_URL: 'https://script.google.com/macros/s/TEST/exec'
    }
  });
  const { ctx, fetchLog } = sandbox;

  ctx.setupFinanceTracker();
  const accessKey = ctx.ensureAccessKey_();
  const syncRes = ctx.syncGmailTransactions();

  assert.equal(syncRes.importedCount, 3);
  assert.equal(syncRes.newPendingCount, 2);

  const state1 = ctx.apiGetDashboardState(accessKey, '2026-11');
  const hdfc = state1.accounts.find(a => a.AccountKey === 'HDFC-XX4321');
  const iciciCc = state1.accounts.find(a => a.AccountKey === 'ICICI-CC-7744');
  assert.equal(hdfc.LatestBalance, 124530.5);
  assert.equal(iciciCc.LatestBalance, 88800);
  assert.equal(state1.investments.cashBalance, 124530.5);

  const check1 = ctx.runDailyEveningCheck({ skipSync: false });
  assert.equal(check1.notified, true);
  assert.equal(check1.pendingCount, 2);
  assert.equal(check1.totalPendingAmount, 1900);
  assert.equal(fetchLog.length, 1);
  assert.ok(fetchLog[0].url.includes('12345:TEST_TOKEN/sendMessage'));
  const tgPayload = JSON.parse(fetchLog[0].params.payload);
  assert.ok(tgPayload.text.includes('ramesh@okaxis'));
  assert.ok(tgPayload.text.includes('LOCAL BAKERY'));
  assert.equal(
    tgPayload.reply_markup.inline_keyboard[0][0].url,
    'https://script.google.com/macros/s/TEST/exec?page=categorize&key=' + encodeURIComponent(accessKey)
  );

  const rameshTx = state1.pending.find(p => p.Merchant === 'ramesh@okaxis');
  const bakeryTx = state1.pending.find(p => p.Merchant === 'LOCAL BAKERY');
  const state2 = ctx.apiCategorizePending(accessKey, [
    { txId: rameshTx.TxId, category: 'Rent & Housing', note: 'House help', createRule: true },
    { txId: bakeryTx.TxId, category: 'Food & Dining', note: 'Snacks', createRule: false }
  ], '2026-11');

  assert.equal(state2.pending.length, 0);

  threads.push(
    makeMockThread('th3', [
      {
        messageId: 'msg-ramesh-2',
        date: new Date('2026-11-29T10:00:00+05:30'),
        from: 'alerts@hdfcbank.net',
        subject: 'UPI txn alert',
        body: 'Rs. 700.00 is debited from account **4321 to VPA ramesh@okaxis on 29-11-26. Available Balance is Rs. 1,23,830.50.'
      }
    ])
  );
  const check2 = ctx.runDailyEveningCheck({ skipSync: false });
  assert.equal(check2.notified, false);
  assert.equal(check2.pendingCount, 0);
  assert.equal(fetchLog.length, 1);

  const state3 = ctx.apiGetDashboardState(accessKey, '2026-11');
  assert.equal(state3.spending.totalSpent, 3050);
  const foodCat = state3.spending.byCategory.find(c => c.category === 'Food & Dining');
  const rentCat = state3.spending.byCategory.find(c => c.category === 'Rent & Housing');
  assert.equal(foodCat.amount, 1650);
  assert.equal(rentCat.amount, 1400);
  const hdfcUpdated = state3.accounts.find(a => a.AccountKey === 'HDFC-XX4321');
  assert.equal(hdfcUpdated.LatestBalance, 123830.5);
});

test('1-tap Access Key blocks unauthenticated doGet and API calls while granting access with valid key', () => {
  const { ctx } = createGasSandbox();
  ctx.setupFinanceTracker();
  const validKey = ctx.ensureAccessKey_();

  const missingRes = ctx.doGet({ parameter: { page: 'categorize' } });
  assert.equal(missingRes.authorized, false);
  assert.ok(missingRes.html.includes('Unlock Dashboard'));

  const wrongRes = ctx.doGet({ parameter: { page: 'categorize', key: 'wrong-key' } });
  assert.equal(wrongRes.authorized, false);
  assert.ok(wrongRes.html.includes('Invalid access key'));

  const okRes = ctx.doGet({ parameter: { page: 'categorize', key: validKey } });
  assert.equal(okRes.authorized, true);

  assert.throws(() => ctx.apiGetDashboardState('', '2026-11'), /Unauthorized/);
  assert.throws(() => ctx.apiGetDashboardState('bad-key', '2026-11'), /Unauthorized/);

  const rotated = ctx.apiRotateAccessKey(validKey);
  assert.notEqual(rotated.accessKey, validKey);
  assert.throws(() => ctx.apiGetDashboardState(validKey, '2026-11'), /Unauthorized/);
  const okAfterRotate = ctx.apiGetDashboardState(rotated.accessKey, '2026-11');
  assert.equal(okAfterRotate.monthKey, '2026-11');
});

test('manual category edit directly in Google Sheet promotes status so 7 PM check never re-prompts', () => {
  const threads = [
    makeMockThread('th1', [
      {
        messageId: 'msg-unclear',
        date: new Date('2026-11-28T14:00:00+05:30'),
        from: 'alerts@sbi.co.in',
        subject: 'SBI Debit',
        body: 'Your A/c no. XX5678 is debited for Rs. 999.00 on 28-11-26 and credited to VPA unknown.shop@ybl.'
      }
    ])
  ];

  const { ctx } = createGasSandbox({
    gmailThreads: threads,
    initialProperties: { TELEGRAM_BOT_TOKEN: 'T', TELEGRAM_CHAT_ID: 'C' }
  });

  ctx.setupFinanceTracker();
  ctx.syncGmailTransactions();

  const sheet = ctx.getSpreadsheet().getSheetByName('Transactions');
  const colIdx = ctx.getColIndexMap(ctx.HEADERS.TRANSACTIONS).Category + 1;
  sheet.getRange(2, colIdx).setValue('Shopping');

  const check = ctx.runDailyEveningCheck({ skipSync: true });
  assert.equal(check.pendingCount, 0);
  assert.equal(check.notified, false);
});

test('setupTriggers registers hourly, 7 PM IST, and 9 PM IST triggers idempotently', () => {
  const { ctx, triggers } = createGasSandbox();
  ctx.setupTriggers();
  ctx.setupTriggers();
  assert.equal(triggers.length, 3);
  const names = triggers.map(t => t.getHandlerFunction()).sort();
  assert.deepEqual(names, ['runDailyEveningCheck', 'refreshMarketPricesAndBenchmarks', 'syncGmailTransactions'].sort());
});

test('excludes Transfer (CC bill payment) and Credit from monthly totalSpent', () => {
  const { ctx } = createGasSandbox();
  const summary = ctx.computeMonthlySpendingSummary([
    { MonthKey: '2026-11', Amount: 1200, TxType: 'Debit', Category: 'Food & Dining', Status: 'Auto-Categorized' },
    { MonthKey: '2026-11', Amount: 18450, TxType: 'Transfer', Category: 'Transfer / CC Bill', Status: 'Auto-Categorized' },
    { MonthKey: '2026-11', Amount: 95000, TxType: 'Credit', Category: 'Income', Status: 'Auto-Categorized' }
  ], '2026-11');

  assert.equal(summary.totalSpent, 1200);
  assert.equal(summary.totalTransfers, 18450);
  assert.equal(summary.totalIncome, 95000);
});

test('Overview dashboard formulas reference exact KPI cells on Spending and Investment dashboards', () => {
  const { ctx } = createGasSandbox();
  ctx.setupFinanceTracker();
  const ss = ctx.getSpreadsheet();
  const ov = ss.getSheetByName('Overview');
  const formulas = ov.getRange('B3:B8').getValues().map(r => r[0]);
  assert.deepEqual(formulas, [
    "='Spending Dashboard'!B3",
    "='Spending Dashboard'!B5",
    "='Investment Dashboard'!B3",
    "='Investment Dashboard'!B4",
    "='Investment Dashboard'!B5",
    "='Investment Dashboard'!B7"
  ]);
});

test('syncGmailTransactions falls back to HTML body when getPlainBody is empty', () => {
  const threads = [
    makeMockThread('th-html', [
      {
        messageId: 'msg-html-only',
        date: new Date('2026-11-28T18:00:00+05:30'),
        from: 'alerts@icicibank.com',
        subject: 'ICICI Bank Account Alert',
        plainBody: '',
        htmlBody: '<html><body><table><tr><td>Dear Customer, INR 1,450.00 debited from A/c XX8811 towards ZOMATO on 28-11-2026. Avl Bal: INR 54,320.00.</td></tr></table></body></html>'
      }
    ])
  ];

  const { ctx } = createGasSandbox({ gmailThreads: threads });
  ctx.setupFinanceTracker();
  const key = ctx.ensureAccessKey_();
  const res = ctx.syncGmailTransactions();

  assert.equal(res.importedCount, 1);
  const state = ctx.apiGetDashboardState(key, '2026-11');
  assert.equal(state.spending.totalSpent, 1450);
  assert.equal(state.investments.cashBalance, 54320);
});

test('apiReclassifyTransaction fixes wrongly classified spending, updates existing rules, and supports bulk merchant fix', () => {
  const { ctx } = createGasSandbox();
  ctx.setupFinanceTracker();
  const key = ctx.ensureAccessKey_();

  const csv = [
    'Tran Date,CHQNO,PARTICULARS,DR,CR,BAL,SOL',
    '06-11-2026,-,UPI/P2M/631094558279/CRED Club /paymen/AXIS BANK, , 2963.73, 7597.83,103',
    '12-11-2026,-,UPI/P2M/668203092540/CRED Club /paymen/AXIS BANK, , 199.00, 7398.83,103',
    '14-11-2026,-,UPI/P2M/668493850160/Blinkit /UPIInt/HDFC BANK, , 430.00, 6968.83,103'
  ].join('\n');

  const importedState = ctx.apiImportStatementCsv(key, { csvText: csv, options: { onlyCurrentMonthPending: false } }, '2026-11');
  assert.equal(importedState.spending.totalSpent, 3592.73);

  const credTx = importedState.spending.transactions.find(t => t.Merchant === 'CRED Club');
  const afterFix = ctx.apiReclassifyTransaction(key, {
    txId: credTx.TxId,
    category: 'Transfer / CC Bill',
    txType: 'Transfer',
    note: 'CC Bill Payment',
    createRule: true,
    rulePattern: 'CRED Club',
    applyToMatching: true
  }, '2026-11');

  assert.equal(afterFix.spending.totalSpent, 430);
  assert.equal(afterFix.spending.totalTransfers, 3162.73);

  const blinkitTx = afterFix.spending.transactions.find(t => t.Merchant === 'Blinkit');
  const afterRuleUpdate = ctx.apiReclassifyTransaction(key, {
    txId: blinkitTx.TxId,
    category: 'Food & Dining',
    txType: 'Debit',
    createRule: true,
    rulePattern: 'blinkit',
    applyToMatching: false
  }, '2026-11');

  const foodCat = afterRuleUpdate.spending.byCategory.find(c => c.category === 'Food & Dining');
  assert.equal(foodCat.amount, 430);
  const rules = ctx.readSheetObjects(ctx.SHEET_NAMES.CATEGORY_RULES, ctx.HEADERS.CATEGORY_RULES);
  const blinkitRules = rules.filter(r => String(r.Pattern).toLowerCase() === 'blinkit');
  assert.equal(blinkitRules.length, 1);
  assert.equal(blinkitRules[0].Category, 'Food & Dining');
});

test('Rules tab APIs support listing, creating, editing, applying to pending, and deleting rules', () => {
  const { ctx } = createGasSandbox();
  ctx.setupFinanceTracker();
  const key = ctx.ensureAccessKey_();

  const csv = [
    'Tran Date,CHQNO,PARTICULARS,DR,CR,BAL,SOL',
    '14-11-2026,-,UPI/P2M/123000/swiggy/UPI/YES BANK, , 200.00, 71793.97,103',
    '15-11-2026,-,UPI/P2M/123456/Tobox Ventures Privat/UPI/YES BANK, , 115.50, 71678.47,103'
  ].join('\n');
  const s1 = ctx.apiImportStatementCsv(key, { csvText: csv, options: { onlyCurrentMonthPending: false } }, '2026-11');
  assert.equal(s1.pending.length, 1);
  assert.ok(s1.rules.length >= 26);

  const s2 = ctx.apiSaveCategoryRule(key, {
    Pattern: 'Tobox',
    MatchType: 'contains',
    Category: 'Food & Dining',
    TxTypeOverride: '',
    Priority: 95,
    Active: true
  }, '2026-11');
  const toboxRule = s2.rules.find(r => r.Pattern === 'Tobox');
  assert.ok(toboxRule);
  assert.equal(toboxRule.Category, 'Food & Dining');

  const s3 = ctx.apiSaveCategoryRule(key, {
    RuleId: toboxRule.RuleId,
    Pattern: 'Tobox Ventures',
    MatchType: 'contains',
    Category: 'Subscriptions',
    TxTypeOverride: '',
    Priority: 98,
    Active: true
  }, '2026-11');
  const editedRule = s3.rules.find(r => r.RuleId === toboxRule.RuleId);
  assert.equal(editedRule.Pattern, 'Tobox Ventures');
  assert.equal(editedRule.Category, 'Subscriptions');

  const s4 = ctx.apiApplyRulesToPending(key, '2026-11');
  assert.equal(s4.pending.length, 0);
  const tx = s4.spending.transactions.find(t => t.Merchant === 'Tobox Ventures Privat');
  assert.equal(tx.Category, 'Subscriptions');

  const s5 = ctx.apiDeleteCategoryRule(key, toboxRule.RuleId, '2026-11');
  assert.equal(s5.rules.some(r => r.RuleId === toboxRule.RuleId), false);
});

test('UI templates have valid script syntax and disable save-rule / row-save options by default', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');

  const indexHtml = fs.readFileSync(path.join(__dirname, '../src/ui/Index.html'), 'utf8');
  const appScriptHtml = fs.readFileSync(path.join(__dirname, '../src/ui/AppScript.html'), 'utf8');
  const js = appScriptHtml.replace(/^\s*<script>/, '').replace(/<\/script>\s*$/, '');
  new vm.Script(js);

  assert.ok(!appScriptHtml.includes('class="pending-rule-chk" checked'));
  assert.ok(!indexHtml.includes('id="eTxCreateRule" type="checkbox" checked'));
  assert.ok(appScriptHtml.includes("document.getElementById('eTxCreateRule').checked = false"));
  assert.ok(indexHtml.includes('id="btnSaveNewRule" onclick="submitNewRule()" disabled'));
  assert.ok(appScriptHtml.includes('class="btn btn-primary btn-sm rule-save-btn" onclick="saveRuleRow(\'${esc(r.RuleId)}\')" disabled'));
});
