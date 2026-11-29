/**
 * Pure parser for Indian bank, UPI, debit card, and credit card alert emails.
 * Extracts transaction details and latest available balance without synthetic math.
 */

var STRICT_NOISE_PATTERNS = [
  /\b(?:one[\s-]*time[\s-]*password|otp\s+(?:is|for)|do\s+not\s+share\s+(?:this\s+)?otp|verification\s+code)\b/i,
  /\b(?:transaction\s+(?:has\s+)?(?:failed|declined|unsuccessful)|was\s+declined|payment\s+failed)\b/i
];

var SOFT_NOISE_PATTERNS = [
  /\b(?:e-?statement|statement\s+(?:is\s+ready|for\s+the\s+month)|total\s+amount\s+due|minimum\s+amount\s+due)\b/i,
  /\b(?:pre-?approved\s+loan|apply\s+now|instant\s+loan\s+offer|zero\s+processing\s+fee)\b/i
];

var TRANSFER_PATTERNS = [
  /\b(?:credit\s+card\s+(?:bill\s+)?payment|payment\s+towards\s+(?:your\s+)?credit\s+card|bill\s+payment\s+for\s+card)\b/i,
  /\bpayment\s+of\s+(?:Rs\.?|INR|₹)[\d,.]+\s+(?:has\s+been\s+)?received\s+towards\s+your\s+.*credit\s+card\b/i,
  /\b(?:self[\s-]*transfer|own[\s-]*account\s+transfer|transfer\s+to\s+own\s+account)\b/i
];

var CREDIT_PATTERNS = [
  /\b(?:credited|received|deposited|refund(?:ed)?|cashback\s+credited|salary\s+credited|reversed\s+to|credit\s+of)\b/i
];

var DEBIT_PATTERNS = [
  /\b(?:debited|spent|paid|withdrawn|deducted|charged|used\s+(?:at|for)|purchase\s+of|debit\s+(?:of|by\s+transfer)|sent\s+(?:via|Rs\.?|INR|₹))\b/i
];

var INSTITUTION_MAP = [
  { match: /hdfc/i, name: 'HDFC Bank', code: 'HDFC' },
  { match: /icici/i, name: 'ICICI Bank', code: 'ICICI' },
  { match: /\bsbi\b|state\s+bank\s+of\s+india/i, name: 'SBI', code: 'SBI' },
  { match: /axis|utib/i, name: 'Axis Bank', code: 'AXIS' },
  { match: /kotak/i, name: 'Kotak Mahindra Bank', code: 'KOTAK' },
  { match: /idfc/i, name: 'IDFC First Bank', code: 'IDFC' },
  { match: /yes\s*bank|yesbank/i, name: 'Yes Bank', code: 'YES' },
  { match: /indusind/i, name: 'IndusInd Bank', code: 'INDUSIND' },
  { match: /amex|american\s+express/i, name: 'American Express', code: 'AMEX' },
  { match: /federal/i, name: 'Federal Bank', code: 'FEDERAL' },
  { match: /rbl/i, name: 'RBL Bank', code: 'RBL' },
  { match: /au\s*small\s*finance|aubank/i, name: 'AU Bank', code: 'AU' }
];

function stripHtmlTags(raw) {
  return String(raw || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function isNoiseEmail(subject, text) {
  var head = (subject + ' ' + text.slice(0, 350)).trim();
  for (var i = 0; i < STRICT_NOISE_PATTERNS.length; i++) {
    if (STRICT_NOISE_PATTERNS[i].test(head)) {
      return true;
    }
  }
  var hasAlertKeywordInHead = DEBIT_PATTERNS.some(function(r) { return r.test(head); }) ||
    CREDIT_PATTERNS.some(function(r) { return r.test(head); }) ||
    TRANSFER_PATTERNS.some(function(r) { return r.test(head); });
  for (var j = 0; j < SOFT_NOISE_PATTERNS.length; j++) {
    if (SOFT_NOISE_PATTERNS[j].test(subject)) {
      return true;
    }
    if (!hasAlertKeywordInHead && SOFT_NOISE_PATTERNS[j].test(head)) {
      return true;
    }
  }
  return false;
}

function extractBalanceFromText(text) {
  var balanceRegex = /(?:Avl\.?\s*Bal(?:ance)?|Available\s*(?:Bal(?:ance)?|Cr\.?\s*Limit|Credit\s*Limit)|Clr\.?\s*Bal|Clear\s*Balance|Closing\s*Balance|Total\s*Bal(?:ance)?)\s*(?:is|:|of)?\s*(?:Rs\.?|INR|₹)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i;
  var match = balanceRegex.exec(text);
  if (!match) {
    return { balance: null, balanceType: null, matchedText: '' };
  }
  var val = parseAmountNumber(match[1]);
  if (!isFinite(val)) {
    return { balance: null, balanceType: null, matchedText: '' };
  }
  var isCreditLimit = /credit\s*limit|cr\.?\s*limit/i.test(match[0]);
  return {
    balance: round2(val),
    balanceType: isCreditLimit ? 'Available Credit Limit' : 'Available Balance',
    matchedText: match[0]
  };
}

function extractTransactionAmount(text, balanceMatchedText) {
  var textWithoutBalance = balanceMatchedText
    ? text.replace(balanceMatchedText, ' ')
    : text;

  var actionPatterns = [
    /(?:debited|credited|spent|paid|withdrawn|deducted|charged|sent|debit\s+of|credit\s+of|purchase\s+of|transaction\s+of|txn\s+of|payment\s+of|by\s+transfer\s+of)\s*(?:for|with|of|is|by)?\s*(?:Rs\.?|INR|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
    /(?:Rs\.?|INR|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:is|has\s+been|was)?\s*(?:debited|credited|spent|paid|withdrawn|deducted|charged)/i,
    /(?:Rs\.?|INR|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i
  ];

  for (var i = 0; i < actionPatterns.length; i++) {
    var m = actionPatterns[i].exec(textWithoutBalance);
    if (m && m[1]) {
      var amt = parseAmountNumber(m[1]);
      if (amt > 0) return round2(amt);
    }
  }
  return 0;
}

function detectInstitution(from, subject, text) {
  var combined = [from, subject, text].join(' ');
  for (var i = 0; i < INSTITUTION_MAP.length; i++) {
    if (INSTITUTION_MAP[i].match.test(combined)) {
      return { name: INSTITUTION_MAP[i].name, code: INSTITUTION_MAP[i].code };
    }
  }
  return { name: 'Bank / Card', code: 'BANK' };
}

function detectPaymentMode(subject, text) {
  var combined = subject + ' ' + text;
  if (/\bcredit\s+card\b|\bcc\s+ending\b|\bcardmember\b/i.test(combined)) {
    return 'Credit Card';
  }
  if (/\bupi\b|\bvpa\b|@(?:ok[a-z]+|ybl|ibl|axl|paytm|icici|hdfcbank|sbi)/i.test(combined)) {
    return 'UPI';
  }
  if (/\bdebit\s+card\b|\batm\s+card\b/i.test(combined)) {
    return 'Debit Card';
  }
  if (/\batm\s+withdrawal\b|\bcash\s+withdrawn\b/i.test(combined)) {
    return 'ATM';
  }
  if (/\b(?:neft|imps|rtgs|netbanking)\b/i.test(combined)) {
    return 'NetBanking';
  }
  return 'Other';
}

function detectAccountKey(institutionCode, paymentMode, text) {
  var patterns = [
    /(?:A\/?C|Account|Acct)\s*(?:no\.?|number|ending(?:\s+in|\s+with)?|#)?\s*[:\-]?\s*[xX*\.]*\s*([0-9]{4})\b/i,
    /(?:Credit\s*Card|Debit\s*Card|Card)\s*(?:no\.?|number|ending(?:\s+in|\s+with)?|#)?\s*[:\-]?\s*[xX*\.]*\s*([0-9]{4})\b/i,
    /(?:\*\*|xx|XX|X+|\*)([0-9]{4})\b/
  ];
  var digits = 'XXXX';
  for (var i = 0; i < patterns.length; i++) {
    var m = patterns[i].exec(text);
    if (m && m[1]) {
      digits = m[1];
      break;
    }
  }
  var suffix = paymentMode === 'Credit Card' ? '-CC-' : '-XX';
  return institutionCode + suffix + digits;
}

function detectTxType(subject, text) {
  var combined = subject + ' ' + text;
  for (var i = 0; i < TRANSFER_PATTERNS.length; i++) {
    if (TRANSFER_PATTERNS[i].test(combined)) {
      return 'Transfer';
    }
  }
  var hasDebit = DEBIT_PATTERNS.some(function(r) { return r.test(combined); });
  var hasCredit = CREDIT_PATTERNS.some(function(r) { return r.test(combined); });

  if (hasDebit && !hasCredit) return 'Debit';
  if (hasCredit && !hasDebit) return 'Credit';
  // Common phrase: "debited from A/c ... and credited to VPA" -> Debit from user's perspective
  if (hasDebit && hasCredit) {
    if (/debited\s+(?:from|for)|debit\s+by\s+transfer/i.test(combined)) return 'Debit';
    return 'Credit';
  }
  return '';
}

function extractMerchant(text, subject, txType) {
  var patterns = [
    /(?:towards|to)\s+UPI\/(?:P2[MP]\/)?(?:[0-9]+\/)?([A-Za-z0-9 &._@-]{2,45}?)(?=\.\s|\s+(?:Avl|Available|Clr|Ref|on\s+\d)|$)/i,
    /Info:\s*UPI\/(?:P2[MP]\/)?(?:[0-9]+\/)?([A-Za-z0-9 &._@-]{2,45}?)(?=\.\s|\s+(?:Avl|Available|Clr|Ref|on\s+\d)|$)/i,
    /\bVPA\s+([A-Za-z0-9._-]+@[A-Za-z0-9]+)/i,
    /Transfer\s+to\s+([A-Za-z0-9 &._@-]{2,45}?)(?=\s*(?:\.|Avl|Available|on\s+\d|$))/i,
    /\b(?:at|towards|to)\s+([A-Za-z0-9][A-Za-z0-9 &*._\/@-]{1,45}?)(?=\s+(?:on\s+\d|via\s+|for\s+|using\s+|with\s+|Ref|UPI|Avl|Available|Info:|$))/i,
    /Info:\s*([A-Za-z0-9 &*._\/-]{2,50}?)(?=\s*(?:\.|Avl|Available|$))/i
  ];

  for (var i = 0; i < patterns.length; i++) {
    var m = patterns[i].exec(text);
    if (m && m[1]) {
      var cleaned = m[1]
        .replace(/\s*\(UPI.*$/i, '')
        .replace(/[.,:;]+$/, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned && !/^(?:your|account|card|rs|inr|bank)$/i.test(cleaned)) {
        return cleaned;
      }
    }
  }

  if (txType === 'Transfer') return 'Credit Card / Self Transfer';
  return String(subject || 'Unknown Merchant').slice(0, 50).trim();
}

function buildDedupSignature(dateStr, amount, accountKey, merchant) {
  var normMerchant = normalizeRuleText(merchant).replace(/[^a-z0-9@]/g, '').slice(0, 24);
  return [dateStr, Number(amount).toFixed(2), accountKey, normMerchant].join('|');
}

/**
 * Parses a Gmail email object into a normalized transaction, or returns null if non-transactional.
 */
function parseTransactionEmail(email) {
  if (!email) return null;
  var subject = String(email.subject || '').trim();
  var rawBody = String(email.body || email.plainBody || email.snippet || '');
  var text = stripHtmlTags(rawBody);
  var combined = (subject + ' ' + text).trim();

  if (!combined || isNoiseEmail(subject, text)) {
    return null;
  }

  var txType = detectTxType(subject, text);
  if (!txType) {
    return null;
  }

  var balanceInfo = extractBalanceFromText(text);
  var amount = extractTransactionAmount(combined, balanceInfo.matchedText);
  if (!(amount > 0)) {
    return null;
  }

  var txDateObj = email.date instanceof Date ? email.date : new Date(email.date || Date.now());
  var txDate = formatIstDateTime(txDateObj);
  var dateOnly = formatIstDate(txDateObj);
  var monthKey = formatIstMonthKey(txDateObj);
  var inst = detectInstitution(email.from || '', subject, text);
  var paymentMode = detectPaymentMode(subject, text);
  var accountKey = detectAccountKey(inst.code, paymentMode, combined);
  var merchant = extractMerchant(text, subject, txType);
  var dedupSignature = buildDedupSignature(dateOnly, amount, accountKey, merchant);

  return {
    gmailMessageId: String(email.messageId || ''),
    threadId: String(email.threadId || ''),
    txDate: txDate,
    dateOnly: dateOnly,
    monthKey: monthKey,
    amount: amount,
    txType: txType,
    paymentMode: paymentMode,
    accountKey: accountKey,
    institution: inst.name,
    merchant: merchant,
    description: text.slice(0, 180),
    subject: subject,
    extractedBalance: balanceInfo.balance,
    balanceType: balanceInfo.balanceType,
    dedupSignature: dedupSignature
  };
}
