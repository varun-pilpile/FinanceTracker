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
  assert.ok(appScriptHtml.includes('Mode:'));
  assert.ok(appScriptHtml.includes('Details:'));
  assert.ok(appScriptHtml.includes('Transaction Info:'));
  assert.ok(indexHtml.includes('id="balanceModal"'));
  assert.ok(indexHtml.includes('id="mTxAccount"'));
  assert.ok(appScriptHtml.includes('openAccountBalanceModal('));
  assert.ok(appScriptHtml.includes('apiSaveAccountBalance'));
  assert.ok(indexHtml.includes('id="btnDeleteAccount"'));
  assert.ok(appScriptHtml.includes('apiDeleteAccount'));
  assert.ok(indexHtml.includes('id="balCreditLimitFields"'));
  assert.ok(indexHtml.includes('id="balTotalLimit"'));
  assert.ok(indexHtml.includes('id="balLimitUsed"'));
  assert.ok(appScriptHtml.includes('cc-bar-track'));
  assert.ok(appScriptHtml.includes('Limit used:'));
  assert.ok(appScriptHtml.includes('Total Limit:'));
  assert.ok(appScriptHtml.includes('Balance (Total'));
  assert.ok(indexHtml.includes('id="btnDeleteEditTx"'));
  assert.ok(appScriptHtml.includes('deleteTransactionRow('));
  assert.ok(appScriptHtml.includes('apiDeleteTransaction'));
  assert.ok(indexHtml.includes('id="mTxPaymentMode"'));
  assert.ok(indexHtml.includes('id="eTxPaymentMode"'));
  assert.ok(indexHtml.includes('id="eTxAccount"'));
  assert.ok(appScriptHtml.includes('onTxPaymentModeChange('));
  assert.ok(indexHtml.includes('id="eTxMerchant"'));
  assert.ok(indexHtml.includes('id="eTxDescription"'));
  assert.ok(appScriptHtml.includes('pending-merchant-input'));

  // Execute client renderAccounts() against both Savings/Bank (even with -CC- key) and Credit Card accounts
  const domStubs = {
    totalCashPill: { textContent: '' },
    accountsGrid: { innerHTML: '' }
  };
  const uiSandbox = {
    document: { getElementById: (id) => domStubs[id] || { textContent: '', innerHTML: '', value: '' } },
    window: { addEventListener: () => {} },
    Chart: undefined
  };
  const uiCtx = vm.createContext(uiSandbox);
  vm.runInContext(js, uiCtx);
  uiCtx.renderAccounts([
    {
      AccountKey: 'AXIS-XX5782',
      Institution: 'Axis Bank',
      AccountType: 'Savings / Bank',
      IncludeInCashBalance: true,
      LatestBalance: 50000,
      BalanceUpdatedAt: '2026-12-05 12:34:00'
    },
    {
      AccountKey: 'AXIS-CC-9999',
      Institution: 'Axis Bank',
      AccountType: 'Savings / Bank',
      IncludeInCashBalance: true,
      LatestBalance: 12000,
      BalanceUpdatedAt: '2026-12-05 12:34:00'
    },
    {
      AccountKey: 'ICICI-CC-7744',
      Institution: 'ICICI Bank',
      AccountType: 'Credit Card',
      IncludeInCashBalance: false,
      LatestBalance: 88000,
      TotalLimit: 100000,
      BalanceUpdatedAt: '2026-12-05 12:34:00'
    }
  ], 62000);

  const cards = domStubs.accountsGrid.innerHTML.split('<div class="account-card');
  // cards[1] = AXIS-XX5782 (Savings / Bank), cards[2] = AXIS-CC-9999 (Savings / Bank), cards[3] = ICICI-CC-7744 (Credit Card)
  assert.ok(cards[1].includes('Axis Bank • Savings / Bank'));
  assert.ok(!cards[1].includes('cc-bar-wrap'));
  assert.ok(!cards[1].includes('Limit used:'));

  assert.ok(cards[2].includes('Axis Bank • Savings / Bank'));
  assert.ok(!cards[2].includes('cc-bar-wrap'));
  assert.ok(!cards[2].includes('Limit used:'));

  assert.ok(cards[3].includes('ICICI Bank • Credit Card'));
  assert.ok(cards[3].includes('cc-bar-wrap'));
  assert.ok(cards[3].includes('Limit used:'));
  assert.ok(cards[3].includes('Total Limit:'));
  assert.ok(cards[3].includes('width:12%'));

  // Test client resolveClientAccountForMode_ mapping
  vm.runInContext(`appState = {
    accounts: [
      { AccountKey: 'CASH', AccountType: 'Cash' },
      { AccountKey: 'AXIS-XX5782', AccountType: 'Savings / Bank' },
      { AccountKey: 'ICICI-CC-7744', AccountType: 'Credit Card' }
    ]
  };`, uiCtx);
  assert.equal(uiCtx.resolveClientAccountForMode_('Cash', 'AXIS-XX5782'), 'CASH');
  assert.equal(uiCtx.resolveClientAccountForMode_('Credit Card', 'CASH'), 'ICICI-CC-7744');
  assert.equal(uiCtx.resolveClientAccountForMode_('UPI', 'CASH'), 'AXIS-XX5782');
});

test('Axis structured HTML email syncs with Transaction Info details and formats Telegram alert with Mode/Details/Debited/Date', () => {
  const threads = [
    makeMockThread('th-axis-info', [
      {
        messageId: 'msg-axis-info',
        date: new Date('2026-12-05T12:35:00+05:30'),
        from: 'alerts@axis.bank.in',
        subject: 'Debit Notification',
        // Flattened plainBody vs structured htmlBody tests htmlBody preference!
        plainBody: 'Amount Debited: INR 183.00 Account Number: XX1234 Date & Time: 05-12-26, 12:34:00 IST Transaction Info: UPI/P2M/633914787341/NEW BHAVANI SUPER M Disclaimer footer text',
        htmlBody: '<table><tr><td>Amount Debited:</td><td>INR 183.00</td></tr><tr><td>Account Number:</td><td>XX1234</td></tr><tr><td>Date &amp; Time:</td><td>05-12-26, 12:34:00 IST</td></tr><tr><td>Transaction Info:</td><td>UPI/P2M/633914787341/NEW BHAVANI SUPER M</td></tr></table><p>Disclaimer footer text</p>'
      }
    ])
  ];

  const sandbox = createGasSandbox({
    gmailThreads: threads,
    initialProperties: {
      TELEGRAM_BOT_TOKEN: '12345:TEST',
      TELEGRAM_CHAT_ID: '9988',
      WEB_APP_URL: 'https://script.google.com/macros/s/TEST/exec'
    }
  });
  const { ctx, fetchLog } = sandbox;
  ctx.setupFinanceTracker();
  const key = ctx.ensureAccessKey_();

  const check = ctx.runDailyEveningCheck({ skipSync: false });
  assert.equal(check.notified, true);
  assert.equal(check.pendingCount, 1);

  const state = ctx.apiGetDashboardState(key, '2026-12');
  assert.equal(state.pending.length, 1);
  assert.equal(state.pending[0].PaymentMode, 'UPI');
  assert.equal(state.pending[0].Merchant, 'NEW BHAVANI SUPER M');
  assert.equal(state.pending[0].Amount, 183);
  assert.equal(state.pending[0].TxType, 'Debit');
  assert.equal(state.pending[0].TxDate, '2026-12-05 12:34:00');
  assert.equal(state.pending[0].Description, 'Transaction Info: UPI/P2M/633914787341/NEW BHAVANI SUPER M');

  const tgPayload = JSON.parse(fetchLog[0].params.payload);
  assert.ok(tgPayload.text.includes('Debited INR 183.00'));
  assert.ok(tgPayload.text.includes('Mode:</b> UPI'));
  assert.ok(tgPayload.text.includes('Details:</b> NEW BHAVANI SUPER M'));
  assert.ok(tgPayload.text.includes('2026-12-05 12:34:00'));
});

test('manual Cash & Bank balances increase/decrease when non-zero, ignore email Available Balance, and pause when zero', () => {
  const threads = [];
  const sandbox = createGasSandbox({ gmailThreads: threads });
  const { ctx, setGmailThreads } = sandbox;
  ctx.setupFinanceTracker();
  const key = ctx.ensureAccessKey_();
  const todayIst = ctx.formatIstDate(new Date());
  const curMonth = ctx.formatIstMonthKey(new Date());

  // 1. User manually adds Cash Wallet (CASH = 5000) without passing effectiveAt (same-day flow)
  // Also verify Savings / Bank account with -CC- in AccountKey is NOT treated as a Credit Card
  const bankWithCcKeyState = ctx.apiSaveAccountBalance(key, {
    accountKey: 'AXIS-CC-0001',
    institution: 'Axis Bank',
    accountType: 'Savings / Bank',
    balance: 1000,
    balanceMode: 'Manual',
    includeInCashBalance: true
  }, curMonth);
  const bankWithCcKey = bankWithCcKeyState.accounts.find(a => a.AccountKey === 'AXIS-CC-0001');
  assert.equal(bankWithCcKey.AccountType, 'Savings / Bank');
  assert.equal(bankWithCcKey.CreditMetrics, undefined);
  ctx.apiDeleteAccount(key, 'AXIS-CC-0001', curMonth);

  const s1 = ctx.apiSaveAccountBalance(key, {
    accountKey: 'CASH',
    institution: 'Cash Wallet',
    accountType: 'Cash',
    balance: 5000,
    balanceMode: 'Manual',
    includeInCashBalance: true
  }, curMonth);
  let cashAcct = s1.accounts.find(a => a.AccountKey === 'CASH');
  assert.equal(cashAcct.LatestBalance, 5000);
  assert.equal(cashAcct.BalanceMode, 'Manual');
  assert.equal(s1.investments.cashBalance, 5000);

  // Adding a same-day Debit & Credit on CASH immediately updates the non-zero balance
  const s2 = ctx.apiAddManualTransaction(key, {
    date: todayIst,
    amount: 250,
    merchant: 'Tea Stall',
    category: 'Food & Dining',
    txType: 'Debit',
    accountKey: 'CASH'
  }, curMonth);
  cashAcct = s2.accounts.find(a => a.AccountKey === 'CASH');
  assert.equal(cashAcct.LatestBalance, 4750);

  const s3 = ctx.apiAddManualTransaction(key, {
    date: todayIst,
    amount: 1000,
    merchant: 'Cash Topup',
    category: 'Income',
    txType: 'Credit',
    accountKey: 'CASH'
  }, curMonth);
  cashAcct = s3.accounts.find(a => a.AccountKey === 'CASH');
  assert.equal(cashAcct.LatestBalance, 5750);

  // 2. User manually sets Axis bank balance = 50,000 as of 2026-12-05 10:00:00
  ctx.apiSaveAccountBalance(key, {
    accountKey: 'AXIS-XX5782',
    institution: 'Axis Bank',
    accountType: 'Savings / Bank',
    balance: 50000,
    balanceMode: 'Manual',
    effectiveAt: '2026-12-05 10:00:00',
    includeInCashBalance: true
  }, '2026-12');

  // Reverse thread order in Gmail: newer 15:00 email (with Avl Bal 99,999 that MUST be ignored!),
  // earlier post-anchor 12:34 debit email, and pre-anchor 08:00 email (must NOT subtract).
  setGmailThreads([
    makeMockThread('th-credit-new', [
      {
        messageId: 'm-credit-1500',
        date: new Date('2026-12-05T15:00:00+05:30'),
        from: 'alerts@axis.bank.in',
        subject: 'Credit Alert',
        body: 'Amount Credited:\nINR 500.00\nAccount Number:\nXX5782\nDate & Time:\n05-12-26, 15:00:00 IST\nTransaction Info:\nUPI/P2A/111222/REFUND FRIEND\nAvailable Balance: INR 99,999.00'
      }
    ]),
    makeMockThread('th-debit-1234', [
      {
        messageId: 'm-debit-1234',
        date: new Date('2026-12-05T12:34:00+05:30'),
        from: 'alerts@axis.bank.in',
        subject: 'Debit Alert',
        body: 'Amount Debited:\nINR 183.00\nAccount Number:\nXX5782\nDate & Time:\n05-12-26, 12:34:00 IST\nTransaction Info:\nUPI/P2M/633914787341/NEW BHAVANI SUPER M'
      }
    ]),
    makeMockThread('th-pre-anchor', [
      {
        messageId: 'm-debit-0800',
        date: new Date('2026-12-05T08:00:00+05:30'),
        from: 'alerts@axis.bank.in',
        subject: 'Early Debit Alert',
        body: 'Amount Debited:\nINR 999.00\nAccount Number:\nXX5782\nDate & Time:\n05-12-26, 08:00:00 IST\nTransaction Info:\nUPI/P2M/000111/MORNING SHOP'
      }
    ])
  ]);

  const syncRes = ctx.syncGmailTransactions();
  assert.equal(syncRes.importedCount, 3);

  const s4 = ctx.apiGetDashboardState(key, '2026-12');
  const axisAcct = s4.accounts.find(a => a.AccountKey === 'AXIS-XX5782');
  // 50000 - 183 (12:34) + 500 (15:00) = 50317; 99999 Avl Bal and 08:00 pre-anchor debit both ignored
  assert.equal(axisAcct.LatestBalance, 50317);
  assert.equal(s4.investments.cashBalance, 56067); // 5750 + 50317

  // Re-syncing does not double count
  const reSync = ctx.syncGmailTransactions();
  assert.equal(reSync.importedCount, 0);
  const s4Again = ctx.apiGetDashboardState(key, '2026-12');
  assert.equal(s4Again.accounts.find(a => a.AccountKey === 'AXIS-XX5782').LatestBalance, 50317);

  // Flipping a post-anchor transaction from Debit to Credit updates manual balance by +2 * amount
  const bhavaniTx = s4Again.spending.transactions.find(t => t.Merchant === 'NEW BHAVANI SUPER M');
  const s5 = ctx.apiReclassifyTransaction(key, {
    txId: bhavaniTx.TxId,
    category: 'Income',
    txType: 'Credit',
    createRule: false
  }, '2026-12');
  assert.equal(s5.accounts.find(a => a.AccountKey === 'AXIS-XX5782').LatestBalance, 50683); // 50317 + 366

  // 3. Zero-balance guard: when balance is 0, Debits & Credits leave it at 0
  ctx.apiSaveAccountBalance(key, {
    accountKey: 'PETTY',
    institution: 'Petty Wallet',
    accountType: 'Cash',
    balance: 0,
    balanceMode: 'Manual',
    effectiveAt: '2026-12-01 00:00:00'
  }, curMonth);
  ctx.apiAddManualTransaction(key, {
    date: todayIst,
    amount: 100,
    merchant: 'Snacks',
    category: 'Food & Dining',
    txType: 'Debit',
    accountKey: 'PETTY'
  }, curMonth);
  const s6 = ctx.apiAddManualTransaction(key, {
    date: todayIst,
    amount: 500,
    merchant: 'Gift',
    category: 'Income',
    txType: 'Credit',
    accountKey: 'PETTY'
  }, curMonth);
  assert.equal(s6.accounts.find(a => a.AccountKey === 'PETTY').LatestBalance, 0);

  // 4. Direct Sheet cell edit via onEdit switches account into Manual mode
  const acctSheet = ctx.getSpreadsheet().getSheetByName('Accounts');
  const colBal = ctx.getColIndexMap(ctx.HEADERS.ACCOUNTS).LatestBalance + 1;
  acctSheet.getRange(4, colBal).setValue(250);
  ctx.onEdit({
    range: acctSheet.getRange(4, colBal),
    value: 250
  });
  const afterSheetEdit = ctx.apiGetDashboardState(key, curMonth);
  const pettyEdited = afterSheetEdit.accounts.find(a => a.AccountKey === 'PETTY');
  assert.equal(pettyEdited.LatestBalance, 250);
  assert.equal(pettyEdited.BalanceMode, 'Manual');

  // 5. Large debit clamps balance at 0, after which zero-balance guard pauses subsequent transactions
  ctx.apiSaveAccountBalance(key, {
    accountKey: 'WALLET',
    institution: 'Travel Wallet',
    accountType: 'Cash',
    balance: 100,
    balanceMode: 'Manual'
  }, curMonth);
  ctx.apiAddManualTransaction(key, {
    date: todayIst,
    amount: 150,
    merchant: 'Cab',
    category: 'Transport & Fuel',
    txType: 'Debit',
    accountKey: 'WALLET'
  }, curMonth);
  const s7 = ctx.apiAddManualTransaction(key, {
    date: todayIst,
    amount: 50,
    merchant: 'Cashback',
    category: 'Income',
    txType: 'Credit',
    accountKey: 'WALLET'
  }, curMonth);
  assert.equal(s7.accounts.find(a => a.AccountKey === 'WALLET').LatestBalance, 0);

  // 6. Manual deletion removes account from balance display & Cash Balance while keeping Transactions intact
  const txCountBefore = s7.spending.transactions.length;
  const s8 = ctx.apiDeleteAccount(key, 'CASH', curMonth);
  assert.equal(s8.accounts.some(a => a.AccountKey === 'CASH'), false);
  assert.equal(s8.accounts.some(a => a.AccountKey === 'AXIS-XX5782'), true);
  assert.equal(s8.spending.transactions.length, txCountBefore);

  // Re-running sync on already-imported Gmail messages does NOT resurrect deleted accounts
  ctx.apiDeleteAccount(key, 'AXIS-XX5782', curMonth);
  const resyncAfterDelete = ctx.syncGmailTransactions();
  assert.equal(resyncAfterDelete.importedCount, 0);
  const s9 = ctx.apiGetDashboardState(key, curMonth);
  assert.equal(s9.accounts.some(a => a.AccountKey === 'AXIS-XX5782'), false);
});

test('Credit Card accounts track Limit used, Total Limit, Balance (Total - Used), and horizontal bar graph percentages', () => {
  const threads = [
    makeMockThread('th-cc-init', [
      {
        messageId: 'm-cc-1',
        date: new Date('2026-12-05T11:00:00+05:30'),
        from: 'credit_cards@icicibank.com',
        subject: 'ICICI Credit Card Alert',
        body: 'Your ICICI Bank Credit Card XX7744 has been used for INR 2,000.00 at BLINKIT. Total Credit Limit: INR 1,00,000.00. Available Credit Limit: INR 88,000.00.'
      }
    ])
  ];

  const sandbox = createGasSandbox({ gmailThreads: threads });
  const { ctx, setGmailThreads } = sandbox;
  ctx.setupFinanceTracker();
  const key = ctx.ensureAccessKey_();
  ctx.syncGmailTransactions();

  const state1 = ctx.apiGetDashboardState(key, '2026-12');
  const cc1 = state1.accounts.find(a => a.AccountKey === 'ICICI-CC-7744');
  assert.equal(cc1.AccountType, 'Credit Card');
  assert.equal(cc1.TotalLimit, 100000);
  assert.equal(cc1.LatestBalance, 88000);
  assert.deepEqual(cc1.CreditMetrics, {
    hasTotalLimit: true,
    totalLimit: 100000,
    limitUsed: 12000,
    balance: 88000,
    usedPct: 12,
    availPct: 88
  });
  assert.equal(state1.investments.cashBalance, 0);

  // Manual Credit Card setup specifying Total Limit + Limit Used -> Balance = Total - Used
  const state2 = ctx.apiSaveAccountBalance(key, {
    accountKey: 'AXIS-CC-5566',
    institution: 'Axis Bank',
    accountType: 'Credit Card',
    totalLimit: 200000,
    limitUsed: 50000,
    balanceMode: 'Manual',
    effectiveAt: '2026-12-05 10:00:00',
    includeInCashBalance: false
  }, '2026-12');

  let cc2 = state2.accounts.find(a => a.AccountKey === 'AXIS-CC-5566');
  assert.equal(cc2.LatestBalance, 150000);
  assert.deepEqual(cc2.CreditMetrics, {
    hasTotalLimit: true,
    totalLimit: 200000,
    limitUsed: 50000,
    balance: 150000,
    usedPct: 25,
    availPct: 75
  });

  // Subsequent CC spend (+Debit) and CC bill payment received (+Credit) adjust Limit used & Balance automatically
  setGmailThreads([
    makeMockThread('th-axis-cc-spend', [
      {
        messageId: 'm-cc-spend',
        date: new Date('2026-12-05T12:00:00+05:30'),
        from: 'alerts@axis.bank.in',
        subject: 'Axis Bank Credit Card Alert',
        body: 'Transaction of INR 10,000.00 spent on Axis Bank Credit Card XX5566 at MAKEMYTRIP.'
      },
      {
        messageId: 'm-cc-repay',
        date: new Date('2026-12-05T16:00:00+05:30'),
        from: 'alerts@axis.bank.in',
        subject: 'Credit Card Payment Received',
        body: 'Payment of INR 20,000.00 has been received towards your Axis Bank Credit Card XX5566.'
      }
    ])
  ]);
  ctx.syncGmailTransactions();

  const state3 = ctx.apiGetDashboardState(key, '2026-12');
  cc2 = state3.accounts.find(a => a.AccountKey === 'AXIS-CC-5566');
  // 150000 - 10000 + 20000 = 160000 available -> limitUsed = 40000 (20%)
  assert.deepEqual(cc2.CreditMetrics, {
    hasTotalLimit: true,
    totalLimit: 200000,
    limitUsed: 40000,
    balance: 160000,
    usedPct: 20,
    availPct: 80
  });
});

test('apiDeleteTransaction deletes transactions, reverses Manual non-zero balance, skips pre-anchor reversals, and blocks Gmail re-sync', () => {
  const threads = [
    makeMockThread('th-del-1', [
      {
        messageId: 'm-pre-anchor',
        date: new Date('2026-12-05T08:00:00+05:30'),
        from: 'alerts@axis.bank.in',
        subject: 'Early Debit',
        body: 'Amount Debited:\nINR 500.00\nAccount Number:\nXX5782\nDate & Time:\n05-12-26, 08:00:00 IST\nTransaction Info:\nUPI/P2M/000001/OLD COFFEE'
      },
      {
        messageId: 'm-post-anchor',
        date: new Date('2026-12-05T12:34:00+05:30'),
        from: 'alerts@axis.bank.in',
        subject: 'Post Debit',
        body: 'Amount Debited:\nINR 183.00\nAccount Number:\nXX5782\nDate & Time:\n05-12-26, 12:34:00 IST\nTransaction Info:\nUPI/P2M/633914787341/NEW BHAVANI SUPER M'
      }
    ])
  ];

  const sandbox = createGasSandbox({ gmailThreads: threads });
  const { ctx } = sandbox;
  ctx.setupFinanceTracker();
  const key = ctx.ensureAccessKey_();
  const curMonth = ctx.formatIstMonthKey(new Date());
  const todayIst = ctx.formatIstDate(new Date());

  // Set Manual balance for AXIS-XX5782 after 08:00 and before 12:34, plus Cash Wallet
  ctx.apiSaveAccountBalance(key, {
    accountKey: 'AXIS-XX5782',
    institution: 'Axis Bank',
    accountType: 'Savings / Bank',
    balance: 10000,
    balanceMode: 'Manual',
    effectiveAt: '2026-12-05 10:00:00',
    includeInCashBalance: true
  }, '2026-12');

  ctx.syncGmailTransactions();

  let state = ctx.apiGetDashboardState(key, '2026-12');
  // Only post-anchor 183 subtracted -> 9817; both tx exist in Transactions (and pending)
  assert.equal(state.accounts.find(a => a.AccountKey === 'AXIS-XX5782').LatestBalance, 9817);
  assert.equal(state.spending.transactions.length, 2);
  assert.equal(state.spending.totalSpent, 683);

  // Deleting post-anchor Gmail transaction removes it from pending & Transactions, reverses +183 -> 10000
  const postTx = state.spending.transactions.find(t => t.Merchant === 'NEW BHAVANI SUPER M');
  state = ctx.apiDeleteTransaction(key, postTx.TxId, '2026-12');
  assert.equal(state.spending.transactions.length, 1);
  assert.equal(state.pending.length, 1);
  assert.equal(state.spending.totalSpent, 500);
  assert.equal(state.accounts.find(a => a.AccountKey === 'AXIS-XX5782').LatestBalance, 10000);

  // Re-syncing Gmail must NOT re-import deleted m-post-anchor
  const syncAgain = ctx.syncGmailTransactions();
  assert.equal(syncAgain.importedCount, 0);
  state = ctx.apiGetDashboardState(key, '2026-12');
  assert.equal(state.spending.transactions.length, 1);

  // Deleting pre-anchor transaction removes it WITHOUT altering current Manual balance (still 10000)
  const preTx = state.spending.transactions.find(t => t.Merchant === 'OLD COFFEE');
  state = ctx.apiDeleteTransaction(key, preTx.TxId, '2026-12');
  assert.equal(state.spending.transactions.length, 0);
  assert.equal(state.pending.length, 0);
  assert.equal(state.accounts.find(a => a.AccountKey === 'AXIS-XX5782').LatestBalance, 10000);

  // Deleting manual CASH Debit reverses Cash Balance cleanly
  ctx.apiSaveAccountBalance(key, {
    accountKey: 'CASH',
    institution: 'Cash Wallet',
    accountType: 'Cash',
    balance: 2000,
    balanceMode: 'Manual',
    includeInCashBalance: true
  }, curMonth);
  let cashState = ctx.apiAddManualTransaction(key, {
    date: todayIst,
    amount: 350,
    merchant: 'Fruit Vendor',
    category: 'Groceries',
    txType: 'Debit',
    accountKey: 'CASH'
  }, curMonth);
  assert.equal(cashState.accounts.find(a => a.AccountKey === 'CASH').LatestBalance, 1650);
  const cashTx = cashState.spending.transactions.find(t => t.Merchant === 'Fruit Vendor');
  cashState = ctx.apiDeleteTransaction(key, cashTx.TxId, curMonth);
  assert.equal(cashState.accounts.find(a => a.AccountKey === 'CASH').LatestBalance, 2000);
});

test('updating PaymentMode manually auto-links matching Account and adjusts non-zero balances across Cash, Bank, and Credit Card', () => {
  const { ctx } = createGasSandbox();
  ctx.setupFinanceTracker();
  const key = ctx.ensureAccessKey_();
  const curMonth = ctx.formatIstMonthKey(new Date());
  const todayIst = ctx.formatIstDate(new Date());

  ctx.apiSaveAccountBalance(key, {
    accountKey: 'CASH',
    institution: 'Cash Wallet',
    accountType: 'Cash',
    balance: 5000,
    balanceMode: 'Manual',
    effectiveAt: '2026-12-01 00:00:00',
    includeInCashBalance: true
  }, curMonth);
  ctx.apiSaveAccountBalance(key, {
    accountKey: 'AXIS-XX5782',
    institution: 'Axis Bank',
    accountType: 'Savings / Bank',
    balance: 20000,
    balanceMode: 'Manual',
    effectiveAt: '2026-12-01 00:00:00',
    includeInCashBalance: true
  }, curMonth);
  ctx.apiSaveAccountBalance(key, {
    accountKey: 'HDFC-XX4321',
    institution: 'HDFC Bank',
    accountType: 'Savings / Bank',
    balance: 15000,
    balanceMode: 'Manual',
    effectiveAt: '2026-12-01 00:00:00',
    includeInCashBalance: true
  }, curMonth);
  ctx.apiSaveAccountBalance(key, {
    accountKey: 'ICICI-CC-7744',
    institution: 'ICICI Bank',
    accountType: 'Credit Card',
    totalLimit: 100000,
    limitUsed: 10000,
    balanceMode: 'Manual',
    effectiveAt: '2026-12-01 00:00:00',
    includeInCashBalance: false
  }, curMonth);

  // 1. Add manual tx selecting paymentMode = 'UPI' (auto-links to first bank AXIS-XX5782)
  let state = ctx.apiAddManualTransaction(key, {
    date: todayIst,
    amount: 1000,
    merchant: 'Grocery Store',
    category: 'Groceries',
    txType: 'Debit',
    paymentMode: 'UPI'
  }, curMonth);
  let tx = state.spending.transactions.find(t => t.Merchant === 'Grocery Store');
  assert.equal(tx.PaymentMode, 'UPI');
  assert.equal(tx.AccountKey, 'AXIS-XX5782');
  assert.equal(state.accounts.find(a => a.AccountKey === 'AXIS-XX5782').LatestBalance, 19000);

  // 2. Update paymentMode to 'Cash' -> auto-links to CASH, restores AXIS-XX5782 (20000) & deducts CASH (4000)
  state = ctx.apiReclassifyTransaction(key, {
    txId: tx.TxId,
    category: 'Groceries',
    txType: 'Debit',
    paymentMode: 'Cash'
  }, curMonth);
  tx = state.spending.transactions.find(t => t.TxId === tx.TxId);
  assert.equal(tx.PaymentMode, 'Cash');
  assert.equal(tx.AccountKey, 'CASH');
  assert.equal(state.accounts.find(a => a.AccountKey === 'AXIS-XX5782').LatestBalance, 20000);
  assert.equal(state.accounts.find(a => a.AccountKey === 'CASH').LatestBalance, 4000);

  // 3. Update paymentMode to 'Credit Card' -> restores CASH (5000) & deducts ICICI-CC-7744 (limitUsed 10000 -> 11000)
  state = ctx.apiReclassifyTransaction(key, {
    txId: tx.TxId,
    category: 'Groceries',
    txType: 'Debit',
    paymentMode: 'Credit Card'
  }, curMonth);
  tx = state.spending.transactions.find(t => t.TxId === tx.TxId);
  assert.equal(tx.PaymentMode, 'Credit Card');
  assert.equal(tx.AccountKey, 'ICICI-CC-7744');
  assert.equal(state.accounts.find(a => a.AccountKey === 'CASH').LatestBalance, 5000);
  const ccAfterDebit = state.accounts.find(a => a.AccountKey === 'ICICI-CC-7744');
  assert.equal(ccAfterDebit.LatestBalance, 89000);
  assert.equal(ccAfterDebit.CreditMetrics.limitUsed, 11000);

  // 4. Flip to Credit (refund) on Credit Card -> increases available balance (89000 + 2000 = 91000, limitUsed = 9000)
  state = ctx.apiReclassifyTransaction(key, {
    txId: tx.TxId,
    category: 'Income',
    txType: 'Credit',
    paymentMode: 'Credit Card',
    accountKey: 'ICICI-CC-7744'
  }, curMonth);
  const ccAfterCredit = state.accounts.find(a => a.AccountKey === 'ICICI-CC-7744');
  assert.equal(ccAfterCredit.LatestBalance, 91000);
  assert.equal(ccAfterCredit.CreditMetrics.limitUsed, 9000);

  // 5. Explicit accountKey override to second bank (HDFC-XX4321) + Debit -> reverses Credit Card (-1000 -> 90000) & deducts HDFC (14000)
  state = ctx.apiReclassifyTransaction(key, {
    txId: tx.TxId,
    category: 'Groceries',
    txType: 'Debit',
    paymentMode: 'UPI',
    accountKey: 'HDFC-XX4321'
  }, curMonth);
  assert.equal(state.accounts.find(a => a.AccountKey === 'ICICI-CC-7744').LatestBalance, 90000);
  assert.equal(state.accounts.find(a => a.AccountKey === 'HDFC-XX4321').LatestBalance, 14000);
  assert.equal(state.accounts.find(a => a.AccountKey === 'AXIS-XX5782').LatestBalance, 20000);
  assert.equal(state.accounts.find(a => a.AccountKey === 'CASH').LatestBalance, 5000);
});

test('matches accounts by last 4 digits across AXIS-CC-5782 and AXIS-XX5782 without duplicates and supports manual Merchant/Details editing', () => {
  const threads = [
    makeMockThread('th-5782-1', [
      {
        messageId: 'm-5782-upi',
        date: new Date('2026-12-06T12:34:00+05:30'),
        from: 'alerts@axis.bank.in',
        subject: 'Debit Alert',
        body: 'Amount Debited:\nINR 250.00\nAccount Number:\nXX5782\nDate & Time:\n06-12-26, 12:34:00 IST\nTransaction Info:\nUPI/P2M/999000111/PAYTMQR887766'
      }
    ])
  ];

  const sandbox = createGasSandbox({ gmailThreads: threads });
  const { ctx, setGmailThreads } = sandbox;
  ctx.setupFinanceTracker();
  const key = ctx.ensureAccessKey_();
  const todayIst = ctx.formatIstDate(new Date());

  // User already has Axis Savings stored under AXIS-CC-5782 (from earlier CC bill pay email) with Manual balance = 25,000
  ctx.apiSaveAccountBalance(key, {
    accountKey: 'AXIS-CC-5782',
    institution: 'Axis Bank',
    accountType: 'Savings / Bank',
    balance: 25000,
    balanceMode: 'Manual',
    effectiveAt: '2026-12-06 09:00:00',
    includeInCashBalance: true
  }, '2026-12');

  // Ensure different known banks sharing last 4 digits (HDFC-XX1234 vs SBI-XX1234) stay distinct
  ctx.apiSaveAccountBalance(key, {
    accountKey: 'HDFC-XX1234',
    institution: 'HDFC Bank',
    accountType: 'Savings / Bank',
    balance: 10000,
    balanceMode: 'Manual',
    effectiveAt: '2026-12-06 09:00:00'
  }, '2026-12');
  assert.equal(ctx.findMatchingAccountKey_([
    { AccountKey: 'AXIS-CC-5782' },
    { AccountKey: 'HDFC-XX1234' }
  ], 'SBI-XX1234'), '');
  assert.equal(ctx.findMatchingAccountKey_([
    { AccountKey: 'AXIS-CC-5782' },
    { AccountKey: 'HDFC-XX1234' }
  ], 'AXIS-XX5782'), 'AXIS-CC-5782');

  // Sync Gmail email parsed as AXIS-XX5782: must match AXIS-CC-5782 by last 4 digits, NOT create duplicate AXIS-XX5782!
  const syncRes = ctx.syncGmailTransactions();
  assert.equal(syncRes.importedCount, 1);

  let state = ctx.apiGetDashboardState(key, '2026-12');
  assert.equal(state.accounts.some(a => a.AccountKey === 'AXIS-XX5782'), false);
  const axisSaved = state.accounts.find(a => a.AccountKey === 'AXIS-CC-5782');
  assert.equal(axisSaved.LatestBalance, 24750); // 25000 - 250

  // Also test pre-existing historical tx labeled AXIS-XX5782 when editing TxType/deleting still resolves AXIS-CC-5782
  const importedTx = state.spending.transactions[0];
  assert.equal(importedTx.AccountKey, 'AXIS-CC-5782');
  const origDedupSig = importedTx.DedupSignature;

  // Edit Merchant name & Description manually + save rule (rule should still learn original raw merchant PAYTMQR887766)
  state = ctx.apiCategorizePending(key, [{
    txId: importedTx.TxId,
    category: 'Food & Dining',
    merchant: 'Tea & Snacks Corner',
    description: 'Chai with colleagues',
    note: 'Morning chai',
    createRule: true
  }], '2026-12');

  const editedTx = state.spending.transactions.find(t => t.TxId === importedTx.TxId);
  assert.equal(editedTx.Merchant, 'Tea & Snacks Corner');
  assert.equal(editedTx.Description, 'Chai with colleagues');
  assert.equal(editedTx.Category, 'Food & Dining');
  assert.equal(editedTx.DedupSignature, origDedupSig);

  // Also edit via Edit Transaction modal API (apiReclassifyTransaction)
  state = ctx.apiReclassifyTransaction(key, {
    txId: importedTx.TxId,
    category: 'Income',
    txType: 'Credit',
    merchant: 'Snacks Refund',
    description: 'Refunded via UPI'
  }, '2026-12');
  const updatedTx = state.spending.transactions.find(t => t.TxId === importedTx.TxId);
  assert.equal(updatedTx.Merchant, 'Snacks Refund');
  assert.equal(updatedTx.Description, 'Refunded via UPI');
  // Debit -250 flipped to Credit +250 on AXIS-CC-5782 -> 24750 + 500 = 25250
  assert.equal(state.accounts.find(a => a.AccountKey === 'AXIS-CC-5782').LatestBalance, 25250);

  // New email with same raw merchant PAYTMQR887766 matches auto-created rule from originalMerchant
  setGmailThreads([
    makeMockThread('th-5782-2', [
      {
        messageId: 'm-5782-upi-2',
        date: new Date('2026-12-06T14:00:00+05:30'),
        from: 'alerts@axis.bank.in',
        subject: 'Debit Alert',
        body: 'Amount Debited:\nINR 100.00\nAccount Number:\nXX5782\nDate & Time:\n06-12-26, 14:00:00 IST\nTransaction Info:\nUPI/P2M/999000222/PAYTMQR887766'
      }
    ])
  ]);
  const syncRes2 = ctx.syncGmailTransactions();
  assert.equal(syncRes2.importedCount, 1);
  assert.equal(syncRes2.newPendingCount, 0);

  // Manual entry targeting AXIS-XX5782 also resolves to AXIS-CC-5782 by last 4 digits
  state = ctx.apiAddManualTransaction(key, {
    date: todayIst,
    amount: 150,
    merchant: 'Manual Bus Ticket',
    category: 'Transport & Fuel',
    txType: 'Debit',
    paymentMode: 'UPI',
    accountKey: 'AXIS-XX5782'
  }, '2026-12');
  // 25250 - 100 - 150 = 25000
  assert.equal(state.accounts.find(a => a.AccountKey === 'AXIS-CC-5782').LatestBalance, 25000);
});
