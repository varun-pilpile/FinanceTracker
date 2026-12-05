const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasSandbox } = require('./helpers/gas-sandbox');

test('parses HDFC UPI debit with Indian comma balance', () => {
  const { ctx } = createGasSandbox();
  const parsed = ctx.parseTransactionEmail({
    messageId: 'm1',
    threadId: 't1',
    date: new Date('2026-11-28T13:45:00+05:30'),
    from: 'alerts@hdfcbank.net',
    subject: 'You have done a UPI txn. Check details!',
    body: 'Dear Customer, Rs. 450.00 is debited from account **4321 to VPA swiggy@okicici on 28-11-26. Your UPI transaction reference number is 633210984321. Available Balance is Rs. 1,24,530.50.'
  });

  assert.ok(parsed);
  assert.equal(parsed.amount, 450);
  assert.equal(parsed.txType, 'Debit');
  assert.equal(parsed.paymentMode, 'UPI');
  assert.equal(parsed.accountKey, 'HDFC-XX4321');
  assert.equal(parsed.merchant, 'swiggy@okicici');
  assert.equal(parsed.extractedBalance, 124530.5);
  assert.equal(parsed.balanceType, 'Available Balance');
  assert.equal(parsed.monthKey, '2026-11');
});

test('parses ICICI Credit Card spend and marks available credit limit separately', () => {
  const { ctx } = createGasSandbox();
  const parsed = ctx.parseTransactionEmail({
    messageId: 'm2',
    threadId: 't2',
    date: new Date('2026-11-28T16:10:00+05:30'),
    from: 'credit_cards@icicibank.com',
    subject: 'Transaction alert for your ICICI Bank Credit Card',
    body: 'Your ICICI Bank Credit Card XX7744 has been used for a transaction of INR 2,499.00 on Nov 28, 2026 at AMAZON PAY INDIA. Available Credit Limit: INR 88,750.00.'
  });

  assert.ok(parsed);
  assert.equal(parsed.amount, 2499);
  assert.equal(parsed.txType, 'Debit');
  assert.equal(parsed.paymentMode, 'Credit Card');
  assert.equal(parsed.accountKey, 'ICICI-CC-7744');
  assert.equal(parsed.merchant, 'AMAZON PAY INDIA');
  assert.equal(parsed.extractedBalance, 88750);
  assert.equal(parsed.balanceType, 'Available Credit Limit');
});

test('parses SBI debit email without available balance as null extractedBalance', () => {
  const { ctx } = createGasSandbox();
  const parsed = ctx.parseTransactionEmail({
    messageId: 'm3',
    threadId: 't3',
    date: new Date('2026-11-28T18:10:00+05:30'),
    from: 'alerts@sbi.co.in',
    subject: 'SBI UPI Alert',
    body: 'Your A/c no. XX5678 is debited for Rs.650.00 on 28-11-26 and credited to VPA ramesh@ybl (UPI Ref no 6332001122).'
  });

  assert.ok(parsed);
  assert.equal(parsed.amount, 650);
  assert.equal(parsed.txType, 'Debit');
  assert.equal(parsed.accountKey, 'SBI-XX5678');
  assert.equal(parsed.merchant, 'ramesh@ybl');
  assert.equal(parsed.extractedBalance, null);
});

test('detects credit card bill payment as Transfer to avoid double counting', () => {
  const { ctx } = createGasSandbox();
  const parsed = ctx.parseTransactionEmail({
    messageId: 'm4',
    threadId: 't4',
    date: new Date('2026-11-27T11:00:00+05:30'),
    from: 'alerts@hdfcbank.net',
    subject: 'Credit card bill payment alert',
    body: 'Dear Customer, Rs. 18,450.00 is debited from account XX4321 towards Credit Card Bill Payment for card XX9012 on 27-11-2026. Avl Bal: Rs. 1,06,080.50.'
  });

  assert.ok(parsed);
  assert.equal(parsed.txType, 'Transfer');
  assert.equal(parsed.accountKey, 'HDFC-XX4321');
  assert.equal(parsed.amount, 18450);
  assert.equal(parsed.extractedBalance, 106080.5);
});

test('ignores OTP, failed transactions, e-statements, and promotional emails', () => {
  const { ctx } = createGasSandbox();
  const samples = [
    {
      subject: 'OTP for HDFC Bank transaction',
      body: 'Your OTP for transaction of Rs. 2,499.00 on HDFC Bank Card is 482910. Do not share OTP.'
    },
    {
      subject: 'Credit Card e-Statement',
      body: 'Your HDFC Bank Credit Card e-Statement for Nov 2026 is ready. Total Amount Due: Rs. 18,450.00.'
    },
    {
      subject: 'Transaction Declined',
      body: 'Your transaction of Rs. 500.00 at SWIGGY using Card XX9012 was declined due to incorrect PIN.'
    },
    {
      subject: 'Pre-approved Personal Loan',
      body: 'Get pre-approved Personal Loan of Rs. 5,00,000 today! Apply now.'
    }
  ];

  samples.forEach((s) => {
    assert.equal(ctx.parseTransactionEmail({ messageId: 'x', date: new Date(), ...s }), null);
  });
});

test('handles IST timezone boundary cleanly for early morning transactions', () => {
  const { ctx } = createGasSandbox();
  // 2026-11-28T01:15:00+05:30 is 2026-11-27T19:45:00Z in UTC
  const parsed = ctx.parseTransactionEmail({
    messageId: 'm5',
    date: new Date('2026-11-28T01:15:00+05:30'),
    from: 'alerts@axisbank.com',
    subject: 'Axis Bank Debit Alert',
    body: 'INR 300.00 debited from A/c no. XX3399 on 28-11-2026. Info: UPI/P2M/1234/ZOMATO. Avl Bal: INR 50,000.00'
  });

  assert.ok(parsed);
  assert.equal(parsed.dateOnly, '2026-11-28');
  assert.equal(parsed.monthKey, '2026-11');
});

test('does not drop real bank debit alert that contains promotional or e-statement footer text', () => {
  const { ctx } = createGasSandbox();
  const parsed = ctx.parseTransactionEmail({
    messageId: 'm6',
    threadId: 't6',
    date: new Date('2026-11-28T15:00:00+05:30'),
    from: 'alerts@hdfcbank.net',
    subject: 'Alert: Update on your HDFC Bank Account',
    body: 'Dear Customer, Debit of INR 850.00 from A/c XX4321 towards SWIGGY on 28-11-2026. Avl Bal: INR 1,20,000.00. To download your monthly e-Statement or apply now for a pre-approved loan, visit netbanking.'
  });

  assert.ok(parsed);
  assert.equal(parsed.amount, 850);
  assert.equal(parsed.txType, 'Debit');
  assert.equal(parsed.merchant, 'SWIGGY');
  assert.equal(parsed.extractedBalance, 120000);
});

test('parses structured Axis Bank HTML table email with Amount Debited, Date & Time, and Transaction Info', () => {
  const { ctx } = createGasSandbox();
  const parsed = ctx.parseTransactionEmail({
    messageId: 'm-axis-structured',
    threadId: 't-axis-structured',
    date: new Date('2026-12-05T12:35:00+05:30'),
    from: 'alerts@axis.bank.in',
    subject: 'Transaction Alert on your Axis Bank Account',
    body: [
      '<html><body><table>',
      '<tr><td>Amount Debited:</td><td>INR 183.00</td></tr>',
      '<tr><td>Account Number:</td><td>XX1234</td></tr>',
      '<tr><td>Date &amp; Time:</td><td>05-12-26, 12:34:00 IST</td></tr>',
      '<tr><td>Transaction Info:</td><td>UPI/P2M/633914787341/NEW BHAVANI SUPER M</td></tr>',
      '</table><p>For any query contact Axis Bank.</p></body></html>'
    ].join('')
  });

  assert.ok(parsed);
  assert.equal(parsed.paymentMode, 'UPI');
  assert.equal(parsed.merchant, 'NEW BHAVANI SUPER M');
  assert.equal(parsed.amount, 183);
  assert.equal(parsed.txType, 'Debit');
  assert.equal(parsed.accountKey, 'AXIS-XX1234');
  assert.equal(parsed.txDate, '2026-12-05 12:34:00');
  assert.equal(parsed.monthKey, '2026-12');
  assert.equal(parsed.description, 'Transaction Info: UPI/P2M/633914787341/NEW BHAVANI SUPER M');
});

test('parses structured Amount Credited alert as Credit with UPI details', () => {
  const { ctx } = createGasSandbox();
  const parsed = ctx.parseTransactionEmail({
    messageId: 'm-axis-credit',
    threadId: 't-axis-credit',
    date: new Date('2026-12-05T14:00:00+05:30'),
    from: 'alerts@axis.bank.in',
    subject: 'Credit Alert on your Axis Bank Account',
    body: 'Amount Credited:\nINR 500.00\nAccount Number:\nXX1234\nDate & Time:\n05-12-26, 13:59:10 IST\nTransaction Info:\nUPI/P2A/633914000001/JOHN DOE'
  });

  assert.ok(parsed);
  assert.equal(parsed.txType, 'Credit');
  assert.equal(parsed.amount, 500);
  assert.equal(parsed.paymentMode, 'UPI');
  assert.equal(parsed.merchant, 'JOHN DOE');
  assert.equal(parsed.txDate, '2026-12-05 13:59:10');
});

test('extracts Total Credit Limit and Available Credit Limit from Credit Card alert without confusing amount', () => {
  const { ctx } = createGasSandbox();
  const parsed = ctx.parseTransactionEmail({
    messageId: 'm-cc-limit',
    threadId: 't-cc-limit',
    date: new Date('2026-12-05T19:00:00+05:30'),
    from: 'alerts@hdfcbank.net',
    subject: 'Alert: HDFC Bank Credit Card Transaction',
    body: 'INR 1,500.00 spent on HDFC Bank Credit Card XX9012 at SWIGGY on 05-12-26. Total Credit Limit: Rs. 1,50,000.00. Avl Credit Limit: Rs. 1,35,000.00.'
  });

  assert.ok(parsed);
  assert.equal(parsed.amount, 1500);
  assert.equal(parsed.accountKey, 'HDFC-CC-9012');
  assert.equal(parsed.paymentMode, 'Credit Card');
  assert.equal(parsed.extractedBalance, 135000);
  assert.equal(parsed.extractedTotalLimit, 150000);
  assert.equal(parsed.balanceType, 'Available Credit Limit');
});
