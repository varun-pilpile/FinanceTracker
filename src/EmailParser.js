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
  /\b(?:credited|received|deposited|refund(?:ed)?|cashback\s+credited|salary\s+credited|reversed\s+to|credit\s+of|amount\s+credited)\b/i
];

var DEBIT_PATTERNS = [
  /\b(?:debited|spent|paid|withdrawn|deducted|charged|used\s+(?:at|for)|purchase\s+of|debit\s+(?:of|by\s+transfer)|sent\s+(?:via|Rs\.?|INR|₹)|amount\s+debited)\b/i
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

function stripHtmlPreserveLines(raw) {
  return String(raw || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<\/(?:tr|p|div|li|h[1-6]|table|section|article)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .split('\n')
    .map(function(line) { return line.replace(/[ \t\r]+/g, ' ').trim(); })
    .filter(function(line) { return line.length > 0; })
    .join('\n');
}

function stripHtmlTags(raw) {
  return stripHtmlPreserveLines(raw).replace(/\n+/g, ' ').trim();
}

function extractLabeledField_(lineText, labelPattern) {
  var re = new RegExp('(?:^|\\n)\\s*(?:' + labelPattern + ')\\s*[:\\-]?\\s*\\n?\\s*([^\\n]+)', 'i');
  var m = re.exec(lineText);
  return m && m[1] ? m[1].trim() : '';
}

/**
 * Shared parser for structured bank Transaction Info / statement narration strings
 * (e.g. "UPI/P2M/633914787341/NEW BHAVANI SUPER M", "NEFT/MB/.../NAME", "POS ... MERCHANT").
 */
function parseNarrationDetails(rawInfo, txType) {
  var desc = String(rawInfo || '').trim();
  if (!desc) {
    return {
      merchant: txType === 'Transfer' ? 'Credit Card / Self Transfer' : 'Bank Transaction',
      mode: ''
    };
  }

  // UPI/P2M/633914787341/NEW BHAVANI SUPER M or UPI/DR/123456/vpa/Bank
  var upiMatch = /^UPI\/(?:P2[MP]|P2A|DR|CR)\/(?:\d+\/)?([^\/]+)/i.exec(desc);
  if (upiMatch && upiMatch[1]) {
    var candidate = upiMatch[1].trim();
    if (candidate && !/^\d+$/.test(candidate)) {
      return { merchant: candidate.replace(/\s+/g, ' '), mode: 'UPI' };
    }
  }
  // UPI/123456/MERCHANT
  var upiNumMatch = /^UPI\/\d+\/([^\/]+)/i.exec(desc);
  if (upiNumMatch && upiNumMatch[1]) {
    return { merchant: upiNumMatch[1].trim().replace(/\s+/g, ' '), mode: 'UPI' };
  }
  if (/^UPI\//i.test(desc)) {
    var upiParts = desc.split('/').map(function(p) { return p.trim(); });
    for (var u = 1; u < upiParts.length; u++) {
      if (upiParts[u] && !/^(?:P2[MP]|P2A|DR|CR|\d+)$/i.test(upiParts[u])) {
        return { merchant: upiParts[u].replace(/\s+/g, ' '), mode: 'UPI' };
      }
    }
  }
  // POS 4111XXXXXXXX1234 AMAZON PAY INDIA
  var posMatch = /^POS\s+[0-9X*]+\s+(.+)/i.exec(desc);
  if (posMatch && posMatch[1]) {
    return { merchant: posMatch[1].trim().slice(0, 50), mode: 'Debit Card' };
  }
  // ACH-DR-Sample Life Insura-POL000000012345-U
  var achMatch = /^ACH[-\/](?:DR|CR)[-\/]([^-\/]+)/i.exec(desc);
  if (achMatch && achMatch[1]) {
    return { merchant: achMatch[1].trim().slice(0, 50), mode: 'NetBanking' };
  }
  // NEFT/MB/AXOMB00000000001/JANE DOE/BANK OF INDIA/Family
  if (/^(?:NEFT|IMPS|RTGS)[-\/]/i.test(desc)) {
    var modeMatch = /^(NEFT|IMPS|RTGS)/i.exec(desc);
    var parts = desc.split(/[-\/]/).map(function(p) { return p.trim(); });
    for (var i = 1; i < parts.length; i++) {
      var seg = parts[i];
      if (!seg) continue;
      if (/^(?:MB|IB|CR|DR|P2A|P2P|P2M|INB|TRF)$/i.test(seg)) continue;
      if (/\d{4,}/.test(seg) || /^[A-Z0-9]{10,}$/.test(seg)) continue;
      return { merchant: seg.slice(0, 50), mode: modeMatch ? 'NetBanking' : '' };
    }
  }
  // RD/926000000000001/ACCOUNT HOLDER
  if (/^RD\/\d+\//i.test(desc)) {
    return { merchant: ('RD - ' + desc.split('/').slice(2).join(' ')).trim().slice(0, 50), mode: 'Other' };
  }
  return { merchant: desc.replace(/\s+/g, ' ').slice(0, 50).trim(), mode: '' };
}

function parseEmailDateTime_(rawDateStr) {
  var s = String(rawDateStr || '').trim();
  if (!s) return null;
  var m = /(\d{1,2})[-\/](\d{1,2})[-\/](\d{2,4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i.exec(s);
  if (!m) return null;

  var day = parseInt(m[1], 10);
  var mon = parseInt(m[2], 10);
  var year = parseInt(m[3], 10);
  if (year < 100) year += 2000;
  if (mon < 1 || mon > 12 || day < 1 || day > 31) return null;

  var hh = m[4] !== undefined ? parseInt(m[4], 10) : 12;
  var mm = m[5] !== undefined ? parseInt(m[5], 10) : 0;
  var ss = m[6] !== undefined ? parseInt(m[6], 10) : 0;
  var ampm = m[7] ? m[7].toUpperCase() : '';
  if (ampm === 'PM' && hh < 12) hh += 12;
  if (ampm === 'AM' && hh === 12) hh = 0;

  var pad = function(n) { return (n < 10 ? '0' : '') + n; };
  var isoIst = year + '-' + pad(mon) + '-' + pad(day) + 'T' + pad(hh) + ':' + pad(mm) + ':' + pad(ss) + '+05:30';
  var d = new Date(isoIst);
  return isNaN(d.getTime()) ? null : d;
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
  var balanceRegex = /(?:Avl\.?\s*(?:Bal(?:ance)?|(?:Cr\.?|Credit)?\s*Limit)|Available\s*(?:Bal(?:ance)?|(?:Cr\.?|Credit)?\s*Limit)|Clr\.?\s*Bal|Clear\s*Balance|Closing\s*Balance|Total\s*Bal(?:ance)?)\s*(?:is|:|of)?\s*(?:Rs\.?|INR|₹)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i;
  var match = balanceRegex.exec(text);
  if (!match) {
    return { balance: null, balanceType: null, matchedText: '' };
  }
  var val = parseAmountNumber(match[1]);
  if (!isFinite(val)) {
    return { balance: null, balanceType: null, matchedText: '' };
  }
  var isCreditLimit = /limit/i.test(match[0]);
  return {
    balance: round2(val),
    balanceType: isCreditLimit ? 'Available Credit Limit' : 'Available Balance',
    matchedText: match[0]
  };
}

function extractTotalCreditLimitFromText(text, balanceMatchedText) {
  var cleaned = balanceMatchedText ? String(text || '').replace(balanceMatchedText, ' ') : String(text || '');
  var limitRegex = /(?:Total\s*(?:Cr\.?|Credit)?\s*Limit|(?:Credit\s*)?Card\s*Limit|\bCredit\s*Limit)\s*(?:is|:|of)?\s*(?:Rs\.?|INR|₹)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/ig;
  var match;
  while ((match = limitRegex.exec(cleaned)) !== null) {
    var prefix = cleaned.slice(Math.max(0, match.index - 15), match.index);
    if (/\b(?:avl\.?|available|remaining)\s*$/i.test(prefix)) {
      continue;
    }
    var val = parseAmountNumber(match[1]);
    if (isFinite(val) && val > 0) {
      return { totalLimit: round2(val), matchedText: match[0] };
    }
  }
  return { totalLimit: null, matchedText: '' };
}

function extractTransactionAmount(text, excludedMatchedTexts) {
  var textWithoutBalance = String(text || '');
  var excludes = Array.isArray(excludedMatchedTexts)
    ? excludedMatchedTexts
    : (excludedMatchedTexts ? [excludedMatchedTexts] : []);
  for (var e = 0; e < excludes.length; e++) {
    if (excludes[e]) {
      textWithoutBalance = textWithoutBalance.replace(excludes[e], ' ');
    }
  }

  var actionPatterns = [
    /(?:debited|credited|spent|paid|withdrawn|deducted|charged|sent|debit\s+of|credit\s+of|purchase\s+of|transaction\s+of|txn\s+of|payment\s+of|by\s+transfer\s+of)\s*(?::|for|with|of|is|by)?\s*(?:Rs\.?|INR|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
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

function detectPaymentMode(subject, text, infoMode) {
  if (infoMode) return infoMode;
  var combined = subject + ' ' + text;
  var isBankBillPayOutflow = /\b(?:from\s+(?:a\/?c|account|acct)|(?:a\/?c|account|acct)\s*(?:no\.?|number)?\s*[:\-]?\s*[xX*\d]+)\b/i.test(combined) &&
    TRANSFER_PATTERNS.some(function(r) { return r.test(combined); }) &&
    !/available\s*(?:cr\.?|credit)?\s*limit/i.test(combined);
  if (!isBankBillPayOutflow && /\bcredit\s+card\b|\bcc\s+ending\b|\bcardmember\b/i.test(combined)) {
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

function detectEmailCashFlowSign(txType, combinedText) {
  if (txType === 'Credit') return 1;
  if (txType === 'Debit') return -1;
  var text = String(combinedText || '');
  var hasDebit = DEBIT_PATTERNS.some(function(r) { return r.test(text); });
  var hasCredit = CREDIT_PATTERNS.some(function(r) { return r.test(text); });
  if ((hasCredit || /received\s+towards/i.test(text)) && !hasDebit) {
    return 1;
  }
  return -1;
}

function extractMerchant(text, subject, txType, txInfoField) {
  if (txInfoField) {
    var infoParsed = parseNarrationDetails(txInfoField, txType);
    if (infoParsed.merchant) {
      return infoParsed.merchant;
    }
  }

  var patterns = [
    /(?:towards|to)\s+(UPI\/[^\n.]+?)(?=\.\s|\s+(?:Avl|Available|Clr|Ref|on\s+\d)|$)/i,
    /Info:\s*(UPI\/[^\n.]+?)(?=\.\s|\s+(?:Avl|Available|Clr|Ref|on\s+\d)|$)/i,
    /\bVPA\s+([A-Za-z0-9._-]+@[A-Za-z0-9]+)/i,
    /Transfer\s+to\s+([A-Za-z0-9 &._@-]{2,45}?)(?=\s*(?:\.|Avl|Available|on\s+\d|$))/i,
    /\b(?:at|towards|to)\s+([A-Za-z0-9][A-Za-z0-9 &*._\/@-]{1,45}?)(?=\s+(?:on\s+\d|via\s+|for\s+|using\s+|with\s+|Ref|UPI|Avl|Available|Info:|$))/i,
    /Info:\s*([A-Za-z0-9 &*._\/-]{2,50}?)(?=\s*(?:\.|Avl|Available|$))/i
  ];

  for (var i = 0; i < patterns.length; i++) {
    var m = patterns[i].exec(text);
    if (m && m[1]) {
      var rawVal = m[1]
        .replace(/\s*\(UPI.*$/i, '')
        .replace(/[.,:;]+$/, '')
        .replace(/\s+/g, ' ')
        .trim();
      var cleaned = /^UPI\//i.test(rawVal)
        ? parseNarrationDetails(rawVal, txType).merchant
        : rawVal;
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
  var lineText = stripHtmlPreserveLines(rawBody);
  var text = lineText.replace(/\n+/g, ' ').trim();
  var combined = (subject + ' ' + text).trim();

  if (!combined || isNoiseEmail(subject, text)) {
    return null;
  }

  var txType = detectTxType(subject, text);
  if (!txType) {
    return null;
  }

  var balanceInfo = extractBalanceFromText(text);
  var totalLimitInfo = extractTotalCreditLimitFromText(text, balanceInfo.matchedText);
  var amount = extractTransactionAmount(combined, [balanceInfo.matchedText, totalLimitInfo.matchedText]);
  if (!(amount > 0)) {
    return null;
  }

  var dateField = extractLabeledField_(lineText, 'Date\\s*(?:&|and)?\\s*Time|Transaction\\s*Date');
  var parsedBodyDate = parseEmailDateTime_(dateField);
  var txDateObj = parsedBodyDate || (email.date instanceof Date ? email.date : new Date(email.date || Date.now()));
  var txDate = formatIstDateTime(txDateObj);
  var dateOnly = formatIstDate(txDateObj);
  var monthKey = formatIstMonthKey(txDateObj);

  var txInfoField = extractLabeledField_(lineText, 'Transaction\\s*Info|Txn\\s*Info|Remarks');
  var txInfoDetails = txInfoField ? parseNarrationDetails(txInfoField, txType) : { merchant: '', mode: '' };

  var inst = detectInstitution(email.from || '', subject, text);
  var paymentMode = detectPaymentMode(subject, text, txInfoDetails.mode);
  var accountKey = detectAccountKey(inst.code, paymentMode, combined);
  var merchant = extractMerchant(text, subject, txType, txInfoField);
  var dedupSignature = buildDedupSignature(dateOnly, amount, accountKey, merchant);
  var description = txInfoField
    ? ('Transaction Info: ' + txInfoField).slice(0, 180)
    : text.slice(0, 180);

  return {
    gmailMessageId: String(email.messageId || ''),
    threadId: String(email.threadId || ''),
    txDate: txDate,
    dateOnly: dateOnly,
    monthKey: monthKey,
    amount: amount,
    txType: txType,
    cashFlowSign: detectEmailCashFlowSign(txType, combined),
    paymentMode: paymentMode,
    accountKey: accountKey,
    institution: inst.name,
    merchant: merchant,
    description: description,
    subject: subject,
    extractedBalance: balanceInfo.balance,
    extractedTotalLimit: totalLimitInfo.totalLimit,
    balanceType: balanceInfo.balanceType,
    dedupSignature: dedupSignature
  };
}
