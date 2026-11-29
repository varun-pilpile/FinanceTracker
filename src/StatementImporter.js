/**
 * Bank Statement CSV Importer for Axis, HDFC, ICICI, SBI, Kotak, and generic CSVs.
 * Supports multi-line preamble headers, Indian DD-MM-YYYY dates, UPI/NEFT/ACH narration cleaning,
 * automatic BAL-delta verification (handling swapped DR/CR headers like Axis CSVs),
 * occurrence-aware deduplication, and preview-before-import.
 */

var MONTH_ABBR_MAP = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', sept: '09', oct: '10', nov: '11', dec: '12'
};

/**
 * RFC-4180 style CSV parser handling quoted fields, commas inside quotes, and CRLF/LF.
 */
function parseCsvText(csvText) {
  var text = String(csvText || '').replace(/^\uFEFF/, '');
  var rows = [];
  var row = [];
  var field = '';
  var inQuotes = false;

  for (var i = 0; i < text.length; i++) {
    var ch = text.charAt(i);
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text.charAt(i + 1) === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field.trim());
        field = '';
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && i + 1 < text.length && text.charAt(i + 1) === '\n') {
          i++;
        }
        row.push(field.trim());
        if (row.some(function(cell) { return cell !== ''; })) {
          rows.push(row);
        }
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }
  row.push(field.trim());
  if (row.some(function(cell) { return cell !== ''; })) {
    rows.push(row);
  }
  return rows;
}

/**
 * Parses DD-MM-YYYY, DD/MM/YYYY, DD-MM-YY, DD-MMM-YYYY, or YYYY-MM-DD into { dateOnly, monthKey, txDate }.
 */
function parseStatementDate(raw) {
  var s = String(raw || '').trim();
  if (!s) return null;
  var datePart = s.split(/\s+/)[0];

  var y, m, d;
  var mIso = /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/.exec(datePart);
  if (mIso) {
    y = parseInt(mIso[1], 10);
    m = parseInt(mIso[2], 10);
    d = parseInt(mIso[3], 10);
  } else {
    var mDmy = /^(\d{1,2})[-\/](\d{1,2})[-\/](\d{2,4})$/.exec(datePart);
    if (mDmy) {
      d = parseInt(mDmy[1], 10);
      m = parseInt(mDmy[2], 10);
      y = parseInt(mDmy[3], 10);
      if (y < 100) y += 2000;
    } else {
      var mText = /^(\d{1,2})[-\/\s]([A-Za-z]{3,4})[-\/\s](\d{2,4})$/.exec(s);
      if (!mText) return null;
      d = parseInt(mText[1], 10);
      m = parseInt(MONTH_ABBR_MAP[mText[2].toLowerCase()] || '0', 10);
      y = parseInt(mText[3], 10);
      if (y < 100) y += 2000;
    }
  }

  if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null;
  var mm = (m < 10 ? '0' : '') + m;
  var dd = (d < 10 ? '0' : '') + d;
  var dateOnly = y + '-' + mm + '-' + dd;
  return {
    dateOnly: dateOnly,
    monthKey: y + '-' + mm,
    txDate: dateOnly + ' 12:00:00'
  };
}

function normalizeHeaderCell_(h) {
  return String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function findColumnIndex_(normHeaders, candidates) {
  for (var c = 0; c < candidates.length; c++) {
    var target = candidates[c];
    for (var i = 0; i < normHeaders.length; i++) {
      if (normHeaders[i] === target) return i;
    }
  }
  for (var c2 = 0; c2 < candidates.length; c2++) {
    var partial = candidates[c2];
    if (partial.length < 3) continue; // avoid matching 'dr' or 'cr' inside unrelated words like 'credit'/'address'
    for (var j = 0; j < normHeaders.length; j++) {
      if (normHeaders[j].indexOf(partial) !== -1) return j;
    }
  }
  return -1;
}

/**
 * Locates the statement table header row (skipping bank account preamble rows) and maps columns.
 */
function detectStatementColumns(rows) {
  for (var r = 0; r < Math.min(rows.length, 45); r++) {
    var norm = rows[r].map(normalizeHeaderCell_);
    var dateIdx = findColumnIndex_(norm, ['trandate', 'txndate', 'transactiondate', 'valuedate', 'valuedt', 'date']);
    var descIdx = findColumnIndex_(norm, ['particulars', 'narration', 'transactionremarks', 'description', 'remarks', 'details']);
    var debitIdx = findColumnIndex_(norm, ['debit', 'dr', 'withdrawalamt', 'withdrawalamountinr', 'withdrawalamount', 'withdrawal', 'dramount']);
    var creditIdx = findColumnIndex_(norm, ['credit', 'cr', 'depositamt', 'depositamountinr', 'depositamount', 'deposit', 'cramount']);
    var amountIdx = findColumnIndex_(norm, ['amount', 'transactionamount', 'txnamount']);
    var typeIdx = findColumnIndex_(norm, ['type', 'drcr', 'crdr', 'transactiontype']);
    var balIdx = findColumnIndex_(norm, ['balance', 'closingbalance', 'balanceinr', 'avlbal', 'availablebalance', 'bal']);

    if (dateIdx !== -1 && descIdx !== -1 && (debitIdx !== -1 || creditIdx !== -1 || amountIdx !== -1)) {
      return {
        headerRowIndex: r,
        dateIdx: dateIdx,
        descIdx: descIdx,
        debitIdx: debitIdx,
        creditIdx: creditIdx,
        amountIdx: amountIdx,
        typeIdx: typeIdx,
        balIdx: balIdx
      };
    }
  }
  return null;
}

function detectInstitutionFromHeaders_(normHeaders) {
  var joined = normHeaders.join(',');
  if (
    joined.indexOf('trandate') !== -1 &&
    joined.indexOf('particulars') !== -1 &&
    (joined.indexOf('initbr') !== -1 || joined.indexOf('sol') !== -1)
  ) {
    return { institution: 'Axis Bank', institutionCode: 'AXIS' };
  }
  if (joined.indexOf('narration') !== -1 && joined.indexOf('withdrawalamt') !== -1 && joined.indexOf('valuedt') !== -1) {
    return { institution: 'HDFC Bank', institutionCode: 'HDFC' };
  }
  if (joined.indexOf('transactionremarks') !== -1 && joined.indexOf('withdrawalamountinr') !== -1) {
    return { institution: 'ICICI Bank', institutionCode: 'ICICI' };
  }
  if (joined.indexOf('txndate') !== -1 && joined.indexOf('refnochequeno') !== -1) {
    return { institution: 'SBI', institutionCode: 'SBI' };
  }
  return { institution: '', institutionCode: '' };
}

function detectPreambleMetadata_(rows, headerRowIndex) {
  var text = rows.slice(0, headerRowIndex).map(function(r) { return r.join(' '); }).join(' ');
  var inst = detectInstitution('', '', text);
  var acctMatch = /(?:Statement\s+of\s+)?(?:Account\s*(?:No\.?|Number)|A\/?C\s*No\.?|Card\s*No\.?)\s*[:\-]?\s*[xX*\d]*(\d{4})\b/i.exec(text);
  var headerHint = inst.code === 'BANK'
    ? detectInstitutionFromHeaders_(rows[headerRowIndex].map(normalizeHeaderCell_))
    : { institution: '', institutionCode: '' };

  return {
    institution: inst.name !== 'Bank / Card' ? inst.name : headerHint.institution,
    institutionCode: inst.code !== 'BANK' ? inst.code : headerHint.institutionCode,
    last4: acctMatch ? acctMatch[1] : ''
  };
}

function cleanStatementNarration_(rawDesc, txType) {
  var desc = String(rawDesc || '').trim();
  if (!desc) return txType === 'Transfer' ? 'Credit Card / Self Transfer' : 'Bank Transaction';

  // UPI/P2M/630585899771/Merchant/Bank or UPI/DR/123456/vpa/Bank
  var upiMatch = /^UPI\/(?:P2[MP]|P2A|DR|CR)\/(?:\d+\/)?([^\/]+)/i.exec(desc);
  if (upiMatch && upiMatch[1]) {
    var candidate = upiMatch[1].trim();
    if (candidate && !/^\d+$/.test(candidate)) {
      return candidate.replace(/\s+/g, ' ');
    }
  }
  // UPI/123456/MERCHANT
  var upiNumMatch = /^UPI\/\d+\/([^\/]+)/i.exec(desc);
  if (upiNumMatch && upiNumMatch[1]) {
    return upiNumMatch[1].trim().replace(/\s+/g, ' ');
  }
  // POS 4111XXXXXXXX1234 AMAZON PAY INDIA
  var posMatch = /^POS\s+[0-9X*]+\s+(.+)/i.exec(desc);
  if (posMatch && posMatch[1]) {
    return posMatch[1].trim().slice(0, 50);
  }
  // ACH-DR-Sample Life Insura-POL000000012345-U
  var achMatch = /^ACH[-\/](?:DR|CR)[-\/]([^-\/]+)/i.exec(desc);
  if (achMatch && achMatch[1]) {
    return achMatch[1].trim().slice(0, 50);
  }
  // NEFT/MB/AXOMB00000000001/JANE DOE/BANK OF INDIA/Family
  if (/^(?:NEFT|IMPS|RTGS)[-\/]/i.test(desc)) {
    var parts = desc.split(/[-\/]/).map(function(p) { return p.trim(); });
    for (var i = 1; i < parts.length; i++) {
      var seg = parts[i];
      if (!seg) continue;
      if (/^(?:MB|IB|CR|DR|P2A|P2P|P2M|INB|TRF)$/i.test(seg)) continue;
      if (/\d{4,}/.test(seg) || /^[A-Z0-9]{10,}$/.test(seg)) continue;
      return seg.slice(0, 50);
    }
  }
  // RD/926000000000001/ACCOUNT HOLDER
  if (/^RD\/\d+\//i.test(desc)) {
    return ('RD - ' + desc.split('/').slice(2).join(' ')).trim().slice(0, 50);
  }
  return desc.replace(/\s+/g, ' ').slice(0, 50).trim();
}

function detectStatementPaymentMode_(rawDesc, accountKey) {
  if (/-CC-/i.test(accountKey)) return 'Credit Card';
  var d = String(rawDesc || '');
  if (/\bUPI\b|@/i.test(d)) return 'UPI';
  if (/\bPOS\b|\bECOM\b|\bDEBIT\s*CARD\b/i.test(d)) return 'Debit Card';
  if (/\bATM\b|\bCASH\s*WDL\b/i.test(d)) return 'ATM';
  if (/\b(?:NEFT|IMPS|RTGS|INB|ACH)\b/i.test(d)) return 'NetBanking';
  return 'Other';
}

function detectStatementTxType_(rawDesc, debitAmt, creditAmt, rawTypeCell) {
  var desc = String(rawDesc || '');
  for (var i = 0; i < TRANSFER_PATTERNS.length; i++) {
    if (TRANSFER_PATTERNS[i].test(desc)) return 'Transfer';
  }
  if (/\b(?:CC\s*BILL|CREDIT\s*CARD\s*PYMT|AUTOPAY\s*CC|SELF\s*TRF)\b/i.test(desc)) {
    return 'Transfer';
  }
  if (debitAmt > 0 && !(creditAmt > 0)) return 'Debit';
  if (creditAmt > 0 && !(debitAmt > 0)) return 'Credit';

  var tCell = String(rawTypeCell || '').trim().toUpperCase();
  if (tCell === 'DR' || tCell === 'DEBIT' || tCell === 'D') return 'Debit';
  if (tCell === 'CR' || tCell === 'CREDIT' || tCell === 'C') return 'Credit';
  return '';
}

/**
 * Checks whether the Debit and Credit columns are swapped relative to the running Balance column
 * (e.g. Axis Bank CSV exports labeled DR,CR where DR holds deposits and CR holds withdrawals).
 */
function shouldSwapDebitCreditColumns_(rawEntries) {
  if (!rawEntries || rawEntries.length < 2) return false;
  var isDescending = rawEntries[0].dateOnly > rawEntries[rawEntries.length - 1].dateOnly;
  var normalVotes = 0;
  var swappedVotes = 0;

  for (var i = 1; i < rawEntries.length; i++) {
    var prev = rawEntries[i - 1];
    var curr = rawEntries[i];
    if (prev.bal === null || curr.bal === null) continue;

    var target = isDescending ? prev : curr;
    var delta = isDescending ? round2(prev.bal - curr.bal) : round2(curr.bal - prev.bal);

    if (target.colDebitAmt > 0 && target.colCreditAmt === 0) {
      if (Math.abs(delta + target.colDebitAmt) < 0.05) normalVotes++;
      else if (Math.abs(delta - target.colDebitAmt) < 0.05) swappedVotes++;
    } else if (target.colCreditAmt > 0 && target.colDebitAmt === 0) {
      if (Math.abs(delta - target.colCreditAmt) < 0.05) normalVotes++;
      else if (Math.abs(delta + target.colCreditAmt) < 0.05) swappedVotes++;
    }
  }
  return swappedVotes > normalVotes;
}

/**
 * Parses a bank CSV string into normalized transactions ready for preview or import.
 */
function parseBankStatementCsv(csvText, options) {
  options = options || {};
  var rows = parseCsvText(csvText);
  if (rows.length < 2) {
    throw new Error('CSV appears empty or has fewer than 2 rows.');
  }

  var cols = detectStatementColumns(rows);
  if (!cols) {
    throw new Error('Could not find statement header columns (Date, Particulars/Description, Debit/DR/Credit/CR/Amount).');
  }

  var preamble = detectPreambleMetadata_(rows, cols.headerRowIndex);
  var instCode = String(options.institutionCode || preamble.institutionCode || 'BANK').toUpperCase();
  var instName = String(options.institution || preamble.institution || instCode);
  var last4 = String(options.last4 || preamble.last4 || 'XXXX').replace(/[^0-9A-Za-z]/g, '').slice(-4) || 'XXXX';
  var isCreditCard = Boolean(options.isCreditCard);
  var accountKey = options.accountKey
    ? String(options.accountKey).trim()
    : (instCode + (isCreditCard ? '-CC-' : '-XX') + last4);

  var rawEntries = [];
  for (var r = cols.headerRowIndex + 1; r < rows.length; r++) {
    var row = rows[r];
    var dateInfo = parseStatementDate(row[cols.dateIdx]);
    if (!dateInfo) continue;

    var rawDesc = row[cols.descIdx] || '';
    if (/^(?:opening\s+balance|closing\s+balance|total)$/i.test(rawDesc.trim())) {
      continue;
    }

    var colDebitAmt = cols.debitIdx !== -1 ? parseAmountNumber(row[cols.debitIdx]) : 0;
    var colCreditAmt = cols.creditIdx !== -1 ? parseAmountNumber(row[cols.creditIdx]) : 0;

    if (cols.debitIdx === -1 && cols.creditIdx === -1 && cols.amountIdx !== -1) {
      var rawSigned = parseAmountNumber(row[cols.amountIdx]);
      var typeHint = cols.typeIdx !== -1 ? String(row[cols.typeIdx] || '').trim().toUpperCase() : '';
      if (typeHint === 'CR' || typeHint === 'CREDIT' || typeHint === 'C') {
        colCreditAmt = Math.abs(rawSigned);
      } else if (typeHint === 'DR' || typeHint === 'DEBIT' || typeHint === 'D') {
        colDebitAmt = Math.abs(rawSigned);
      } else if (rawSigned < 0) {
        colDebitAmt = Math.abs(rawSigned);
      } else if (rawSigned > 0) {
        colDebitAmt = rawSigned;
      }
    }

    var amount = round2(colDebitAmt > 0 ? colDebitAmt : colCreditAmt);
    if (!(amount > 0)) continue;

    var bal = cols.balIdx !== -1 && String(row[cols.balIdx] || '').trim() !== ''
      ? round2(parseAmountNumber(row[cols.balIdx]))
      : null;

    rawEntries.push({
      dateInfo: dateInfo,
      dateOnly: dateInfo.dateOnly,
      rawDesc: rawDesc,
      rawTypeCell: cols.typeIdx !== -1 ? row[cols.typeIdx] : '',
      colDebitAmt: colDebitAmt,
      colCreditAmt: colCreditAmt,
      amount: amount,
      bal: bal
    });
  }

  var columnsSwapped = cols.debitIdx !== -1 && cols.creditIdx !== -1 && shouldSwapDebitCreditColumns_(rawEntries);

  var parsedRows = [];
  rawEntries.forEach(function(entry) {
    var debitAmt = columnsSwapped ? entry.colCreditAmt : entry.colDebitAmt;
    var creditAmt = columnsSwapped ? entry.colDebitAmt : entry.colCreditAmt;

    var txType = detectStatementTxType_(entry.rawDesc, debitAmt, creditAmt, entry.rawTypeCell);
    if (!txType) return;

    var merchant = cleanStatementNarration_(entry.rawDesc, txType);
    var paymentMode = detectStatementPaymentMode_(entry.rawDesc, accountKey);

    parsedRows.push({
      txDate: entry.dateInfo.txDate,
      dateOnly: entry.dateInfo.dateOnly,
      monthKey: entry.dateInfo.monthKey,
      amount: entry.amount,
      txType: txType,
      paymentMode: paymentMode,
      accountKey: accountKey,
      institution: instName,
      merchant: merchant,
      description: entry.rawDesc.slice(0, 180),
      extractedBalance: entry.bal,
      dedupSignature: buildDedupSignature(entry.dateInfo.dateOnly, entry.amount, accountKey, merchant)
    });
  });

  return {
    accountKey: accountKey,
    institution: instName,
    detectedLast4: last4,
    columnsSwappedCorrected: columnsSwapped,
    totalParsed: parsedRows.length,
    rows: parsedRows
  };
}

/**
 * Prepares preview or imports parsed statement transactions into Google Sheets,
 * using occurrence-aware deduplication against existing Transactions.
 */
function processBankStatementCsv_(csvText, options, commitToSheet) {
  options = options || {};
  var parsed = parseBankStatementCsv(csvText, options);

  var existingTx = readSheetObjects(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS);
  var existingSigCounts = {};
  existingTx.forEach(function(r) {
    if (r.DedupSignature) {
      var sig = String(r.DedupSignature);
      existingSigCounts[sig] = (existingSigCounts[sig] || 0) + 1;
    }
  });

  var rules = readSheetObjects(SHEET_NAMES.CATEGORY_RULES, HEADERS.CATEGORY_RULES);
  var currentMonth = formatIstMonthKey(new Date());
  var keepOnlyCurrentMonthPending = Boolean(options.onlyCurrentMonthPending);
  var nowStr = formatIstDateTime(new Date());

  var seenInCsvCounts = {};
  var toInsert = [];
  var skippedDuplicates = 0;
  var latestBalRow = null;
  var isDescending = parsed.rows.length > 1 &&
    parsed.rows[0].dateOnly > parsed.rows[parsed.rows.length - 1].dateOnly;

  parsed.rows.forEach(function(item) {
    if (item.extractedBalance !== null) {
      if (
        !latestBalRow ||
        item.dateOnly > latestBalRow.dateOnly ||
        (!isDescending && item.dateOnly === latestBalRow.dateOnly)
      ) {
        latestBalRow = item;
      }
    }

    var sig = item.dedupSignature;
    seenInCsvCounts[sig] = (seenInCsvCounts[sig] || 0) + 1;

    if (seenInCsvCounts[sig] <= (existingSigCounts[sig] || 0)) {
      skippedDuplicates++;
      return;
    }

    var catResult = categorizeTransaction(item, rules);
    var status = catResult.status;
    var category = catResult.category;

    if (status === TX_STATUS.PENDING && keepOnlyCurrentMonthPending && item.monthKey !== currentMonth) {
      category = 'Other';
      status = TX_STATUS.AUTO;
      catResult.matchedRule = 'Historical CSV Default';
    }

    toInsert.push({
      TxId: generateId('TX'),
      TxDate: item.txDate,
      MonthKey: item.monthKey,
      Amount: item.amount,
      TxType: catResult.txType,
      PaymentMode: item.paymentMode,
      AccountKey: item.accountKey,
      Merchant: item.merchant,
      Description: item.description,
      Category: category,
      Status: status,
      MatchedRule: catResult.matchedRule || 'CSV Import',
      Note: 'Imported from CSV statement',
      GmailMessageId: '',
      DedupSignature: item.dedupSignature,
      CategorizedAt: status === TX_STATUS.AUTO ? nowStr : '',
      NotifiedAt: ''
    });
  });

  var summary = {
    accountKey: parsed.accountKey,
    institution: parsed.institution,
    detectedLast4: parsed.detectedLast4,
    columnsSwappedCorrected: parsed.columnsSwappedCorrected,
    totalParsed: parsed.totalParsed,
    toImportCount: toInsert.length,
    skippedDuplicates: skippedDuplicates,
    autoCategorizedCount: toInsert.filter(function(r) { return r.Status === TX_STATUS.AUTO; }).length,
    pendingCount: toInsert.filter(function(r) { return r.Status === TX_STATUS.PENDING; }).length,
    debitCount: toInsert.filter(function(r) { return r.TxType === 'Debit'; }).length,
    creditCount: toInsert.filter(function(r) { return r.TxType === 'Credit'; }).length,
    transferCount: toInsert.filter(function(r) { return r.TxType === 'Transfer'; }).length,
    closingBalanceDetected: latestBalRow ? latestBalRow.extractedBalance : null,
    sampleRows: toInsert.slice(0, 8)
  };

  if (!commitToSheet) {
    return summary;
  }

  var ss = getSpreadsheet();
  ensureSheet(ss, SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS);
  ensureSheet(ss, SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS);

  if (toInsert.length > 0) {
    appendSheetObjects(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS, toInsert);
  }

  if (options.updateAccountBalance && latestBalRow) {
    var accounts = readSheetObjects(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS);
    var accountsByKey = {};
    accounts.forEach(function(a) { accountsByKey[a.AccountKey] = a; });
    var touched = {};
    updateAccountFromParsedEmail_(accountsByKey, touched, {
      accountKey: parsed.accountKey,
      institution: parsed.institution,
      paymentMode: options.isCreditCard ? 'Credit Card' : 'NetBanking',
      balanceType: options.isCreditCard ? 'Available Credit Limit' : 'Available Balance',
      extractedBalance: latestBalRow.extractedBalance,
      txDate: latestBalRow.txDate,
      subject: 'CSV Statement Import (' + latestBalRow.dateOnly + ')'
    });
    var acct = accountsByKey[parsed.accountKey];
    if (touched[parsed.accountKey]) {
      if (acct._rowNumber) {
        updateSheetRow(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS, acct._rowNumber, acct);
      } else {
        appendSheetObjects(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS, [acct]);
      }
    }
  }

  summary.importedCount = toInsert.length;
  return summary;
}

function previewBankStatementCsv(csvText, options) {
  return processBankStatementCsv_(csvText, options, false);
}

function importBankStatementCsv(csvText, options) {
  return processBankStatementCsv_(csvText, options, true);
}
