const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasSandbox, makeMockThread } = require('./helpers/gas-sandbox');

const AXIS_CSV = [
  'Account Number : 918010012345678',
  'Customer Name : VARUN',
  'Statement Period : 28-05-2026 to 28-11-2026',
  '',
  'Tran Date,Chq No,Particulars,Debit,Credit,Balance,Init. Br',
  '28-05-2026,-,UPI/P2M/43219876/SWIGGY/Pay via UPI,450.00,,124530.50,MUMBAI',
  '29-05-2026,-,NEFT/ACME CORP/SALARY,,95000.00,219530.50,MUMBAI',
  '15-11-2026,-,UPI/DR/987654/ramesh@okaxis/YESB/Payment,700.00,,218830.50,MUMBAI',
  '20-11-2026,-,BIL/ONL/CREDIT CARD BILL PAYMENT,18450.00,,200380.50,MUMBAI',
  '28-11-2026,-,UPI/P2M/111111/METRO,50.00,,200330.50,MUMBAI',
  '28-11-2026,-,UPI/P2M/222222/METRO,50.00,,200280.50,MUMBAI',
  'Closing Balance,,,,,200280.50,'
].join('\n');

test('parses Axis Bank CSV preamble, DD-MM-YYYY dates, UPI merchants, Transfers, and skips Closing Balance footer', () => {
  const { ctx } = createGasSandbox();
  const parsed = ctx.parseBankStatementCsv(AXIS_CSV);

  assert.equal(parsed.accountKey, 'AXIS-XX5678');
  assert.equal(parsed.institution, 'Axis Bank');
  assert.equal(parsed.totalParsed, 6);

  assert.equal(parsed.rows[0].dateOnly, '2026-05-28');
  assert.equal(parsed.rows[0].txType, 'Debit');
  assert.equal(parsed.rows[0].merchant, 'SWIGGY');
  assert.equal(parsed.rows[0].amount, 450);

  assert.equal(parsed.rows[1].txType, 'Credit');
  assert.equal(parsed.rows[1].amount, 95000);

  assert.equal(parsed.rows[2].merchant, 'ramesh@okaxis');
  assert.equal(parsed.rows[3].txType, 'Transfer');
  assert.equal(parsed.rows[3].amount, 18450);
});

test('supports HDFC and ICICI CSV statement column formats', () => {
  const { ctx } = createGasSandbox();

  const hdfcCsv = [
    'Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance',
    '28/11/26,POS 4111XXXXXXXX1234 AMAZON PAY INDIA,0001,28/11/26,"1,299.00",,"50,000.00"'
  ].join('\n');
  const hdfc = ctx.parseBankStatementCsv(hdfcCsv, { institutionCode: 'HDFC', institution: 'HDFC Bank', last4: '4321' });
  assert.equal(hdfc.accountKey, 'HDFC-XX4321');
  assert.equal(hdfc.rows[0].amount, 1299);
  assert.equal(hdfc.rows[0].merchant, 'AMAZON PAY INDIA');
  assert.equal(hdfc.rows[0].extractedBalance, 50000);

  const iciciCsv = [
    'S No.,Value Date,Transaction Date,Cheque Number,Transaction Remarks,Withdrawal Amount (INR ),Deposit Amount (INR ),Balance (INR )',
    '1,28-Nov-2026,28-Nov-2026,-,UPI/555555/ZOMATO,625.00,,81200.00'
  ].join('\n');
  const icici = ctx.parseBankStatementCsv(iciciCsv, { institutionCode: 'ICICI', institution: 'ICICI Bank', last4: '8811' });
  assert.equal(icici.rows[0].dateOnly, '2026-11-28');
  assert.equal(icici.rows[0].merchant, 'ZOMATO');
  assert.equal(icici.rows[0].amount, 625);
});

test('deduplicates across Gmail + same-day multiple identical amounts and prevents re-import duplicates', () => {
  const { ctx } = createGasSandbox({
    gmailThreads: [
      makeMockThread('th1', [
        {
          messageId: 'm-metro-1',
          date: new Date('2026-11-28T09:00:00+05:30'),
          from: 'alerts@axisbank.com',
          subject: 'Axis Bank Debit',
          body: 'INR 50.00 debited from A/c no. XX5678 on 28-11-2026. Info: UPI/P2M/111111/METRO. Avl Bal: INR 2,00,330.50'
        }
      ])
    ]
  });

  ctx.setupFinanceTracker();
  const key = ctx.ensureAccessKey_();
  ctx.syncGmailTransactions();

  // Preview Axis CSV: 1 of the two Rs.50 METRO rides matches Gmail -> 5 new to import, 1 skipped!
  const preview = ctx.apiPreviewStatementCsv(key, {
    csvText: AXIS_CSV,
    options: { onlyCurrentMonthPending: false }
  });
  assert.equal(preview.totalParsed, 6);
  assert.equal(preview.toImportCount, 5);
  assert.equal(preview.skippedDuplicates, 1);

  // Import CSV (leaving updateAccountBalance=false so email balance 2,00,330.50 remains untouched)
  const state1 = ctx.apiImportStatementCsv(key, {
    csvText: AXIS_CSV,
    options: { onlyCurrentMonthPending: false, updateAccountBalance: false }
  }, '2026-11');
  assert.equal(state1.importResult.importedCount, 5);
  assert.equal(state1.investments.cashBalance, 200330.5);

  // Re-importing the exact same CSV adds 0 rows and skips all 6!
  const state2 = ctx.apiImportStatementCsv(key, {
    csvText: AXIS_CSV,
    options: { onlyCurrentMonthPending: false }
  }, '2026-11');
  assert.equal(state2.importResult.importedCount, 0);
  assert.equal(state2.importResult.skippedDuplicates, 6);

  // Also test optional account balance update when explicitly enabled
  const state3 = ctx.apiImportStatementCsv(key, {
    csvText: AXIS_CSV,
    options: { updateAccountBalance: true }
  }, '2026-11');
  assert.equal(state3.investments.cashBalance, 200280.5);
});

test('onlyCurrentMonthPending keeps older unclear rows as Other while queuing current month unclear rows', () => {
  const { ctx } = createGasSandbox();
  ctx.setupFinanceTracker();
  const curMonth = ctx.formatIstMonthKey(new Date());
  const curYear = curMonth.slice(0, 4);
  const curMonNum = curMonth.slice(5, 7);

  const mixedCsv = [
    'Tran Date,Particulars,Debit,Credit,Balance',
    '10-01-2025,UPI/P2M/1001/OLD SHOP,250.00,,10000.00',
    `05-${curMonNum}-${curYear},UPI/P2M/1002/CURRENT SHOP,400.00,,9600.00`
  ].join('\n');

  const res = ctx.importBankStatementCsv(mixedCsv, {
    institutionCode: 'AXIS',
    last4: '5678',
    onlyCurrentMonthPending: true
  });

  assert.equal(res.importedCount, 2);
  assert.equal(res.pendingCount, 1);
  const pending = ctx.getPendingTransactionsList();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].Merchant, 'CURRENT SHOP');
});

test('parses Axis DR,CR,BAL,SOL export with UTIB preamble and auto-corrects swapped DR/CR columns', () => {
  const realAxisSample = [
    'Name :- TEST HOLDER',
    'IFSC Code :- UTIB0000999',
    'Statement of Account No - 917000000001234 for the period (From : 01-11-2026  To : 28-11-2026)',
    '',
    'Tran Date,CHQNO,PARTICULARS,DR,CR,BAL,SOL',
    '01-11-2026,-,UPI/P2A/667187530001/JOHN DOE/UPI/BANK OF INDIA, ,               258.00,            64511.56,999',
    '01-11-2026,-,NEFT/MB/AXOMB00000000001/JANE DOE/BANK OF INDIA/Family, ,             10000.00,            54511.56,999',
    '02-11-2026,-,UPI/P2M/104385550002/ZERODHA BROKING LIMIT/iDIrBC/HDFC BANK LTD, ,              7000.00,            47511.56,999',
    '04-11-2026,-,UPI/P2A/667455620003/ALICE S/ICIC/UPI/,              1234.00, ,            48745.56,999',
    '09-11-2026,-,ACH-DR-Sample Life Insura-POL000000012345-U, ,               940.00,            47805.56,999',
    '10-11-2026,-,IMPS/P2A/631409720004/TESTUSER/STATEBAN/Refund/9100000000000001,             70000.00, ,           117805.56,999',
    '',
    'Registered Office - AXIS BANK LTD,TRISHUL, Ahmedabad.',
    'This is a system generated output and requires no signature.'
  ].join('\n');

  const { ctx } = createGasSandbox();
  ctx.setupFinanceTracker();
  const key = ctx.ensureAccessKey_();
  const preview = ctx.apiPreviewStatementCsv(key, { csvText: realAxisSample, options: { onlyCurrentMonthPending: false } });

  assert.equal(preview.accountKey, 'AXIS-XX1234');
  assert.equal(preview.institution, 'Axis Bank');
  assert.equal(preview.columnsSwappedCorrected, true);
  assert.equal(preview.totalParsed, 6);
  assert.equal(preview.debitCount, 3);
  assert.equal(preview.creditCount, 2);
  assert.equal(preview.transferCount, 1); // ZERODHA starter rule overrides to Transfer

  const state = ctx.apiImportStatementCsv(key, { csvText: realAxisSample, options: { onlyCurrentMonthPending: false } }, '2026-11');
  assert.equal(state.importResult.importedCount, 6);
  assert.equal(state.spending.totalSpent, 11198); // 258 + 10000 + 940
  assert.equal(state.spending.totalIncome, 71234); // 1234 + 70000
  assert.equal(state.spending.totalTransfers, 7000); // ZERODHA
});

test('rowToObject converts Google Sheets Date cells back to IST strings so google.script.run never receives Date instances', () => {
  const { ctx } = createGasSandbox();
  const obj = ctx.rowToObject(ctx.HEADERS.TRANSACTIONS, [
    'TX-1',
    new Date('2026-11-28T12:00:00+05:30'),
    new Date('2026-11-01T00:00:00+05:30'),
    450,
    'Debit'
  ], 2);

  assert.equal(typeof obj.TxDate, 'string');
  assert.equal(obj.TxDate, '2026-11-28 12:00:00');
  assert.equal(typeof obj.MonthKey, 'string');
  assert.equal(obj.MonthKey, '2026-11');
});

test('CSV import adjusts non-zero Manual Balance account only for post-anchor non-duplicate rows', () => {
  const { ctx } = createGasSandbox();
  ctx.setupFinanceTracker();
  const key = ctx.ensureAccessKey_();

  // Set manual balance = 10,000 effective from 2026-11-15
  ctx.apiSaveAccountBalance(key, {
    accountKey: 'AXIS-XX5678',
    institution: 'Axis Bank',
    accountType: 'Savings / Bank',
    balance: 10000,
    balanceMode: 'Manual',
    effectiveAt: '2026-11-15 00:00:00'
  }, '2026-11');

  const csv = [
    'Tran Date,Particulars,Debit,Credit,Balance',
    '10-11-2026,UPI/P2M/1001/PRE ANCHOR SHOP,1000.00,,80000.00',
    '20-11-2026,UPI/P2M/1002/POST ANCHOR MART,200.00,,85000.00',
    '22-11-2026,NEFT/REFUND,0.00,500.00,85500.00'
  ].join('\n');

  const state1 = ctx.apiImportStatementCsv(key, {
    csvText: csv,
    options: { institutionCode: 'AXIS', last4: '5678', onlyCurrentMonthPending: false, updateAccountBalance: true }
  }, '2026-11');

  const axisAcct = state1.accounts.find(a => a.AccountKey === 'AXIS-XX5678');
  // 10-11 skipped (pre-anchor), -200 (20-11) + 500 (22-11) = 10300; CSV closing balance 85500 ignored in Manual mode
  assert.equal(axisAcct.LatestBalance, 10300);

  // Re-importing the exact same CSV skips duplicates and keeps 10300
  const state2 = ctx.apiImportStatementCsv(key, {
    csvText: csv,
    options: { institutionCode: 'AXIS', last4: '5678', onlyCurrentMonthPending: false }
  }, '2026-11');
  assert.equal(state2.accounts.find(a => a.AccountKey === 'AXIS-XX5678').LatestBalance, 10300);
});
