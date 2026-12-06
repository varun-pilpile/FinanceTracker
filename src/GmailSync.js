/**
 * Gmail transaction synchronization, strict deduplication,
 * and latest-email-only account balance updating.
 */

var DELETED_GMAIL_IDS_PROP = 'DELETED_GMAIL_IDS';

function getDeletedGmailIdList_() {
  var raw = PropertiesService.getScriptProperties().getProperty(DELETED_GMAIL_IDS_PROP);
  if (!raw) return [];
  try {
    var parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch (err) {
    return [];
  }
}

function getDeletedGmailIdsMap_() {
  var map = {};
  getDeletedGmailIdList_().forEach(function(id) {
    if (id) map[id] = true;
  });
  return map;
}

function recordDeletedGmailId_(msgId) {
  var id = String(msgId || '').trim();
  if (!id) return;
  var list = getDeletedGmailIdList_().filter(function(x) { return x !== id; });
  list.push(id);
  if (list.length > 300) {
    list = list.slice(list.length - 300);
  }
  PropertiesService.getScriptProperties().setProperty(DELETED_GMAIL_IDS_PROP, JSON.stringify(list));
}

function getOrCreateGmailLabel(labelName) {
  var label = GmailApp.getUserLabelByName(labelName);
  if (!label) {
    label = GmailApp.createLabel(labelName);
  }
  return label;
}

function buildEffectiveGmailQuery(settings, lookbackDaysOverride, hasExistingTransactions) {
  var baseQuery = settings.GMAIL_SEARCH_QUERY || DEFAULT_SETTINGS[0].SettingValue;
  var props = PropertiesService.getScriptProperties();
  var lastSync = props.getProperty(SCRIPT_PROP_KEYS.LAST_SYNC_AT);
  var useShortWindow = Boolean(lastSync && hasExistingTransactions);
  var days = lookbackDaysOverride || (useShortWindow ? 3 : parseInt(settings.INITIAL_LOOKBACK_DAYS || '30', 10));
  if (!isFinite(days) || days < 1) days = 30;
  return baseQuery + ' newer_than:' + days + 'd';
}

function syncGmailTransactions(options) {
  options = options || {};
  var ss = getSpreadsheet();
  ensureSheet(ss, SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS);
  ensureSheet(ss, SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS);
  ensureSheet(ss, SHEET_NAMES.CATEGORY_RULES, HEADERS.CATEGORY_RULES);

  var settings = getSettingsMap();
  var existingTx = readSheetObjects(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS);
  var existingMsgIds = getDeletedGmailIdsMap_();
  var existingSigs = {};
  existingTx.forEach(function(r) {
    if (r.GmailMessageId) existingMsgIds[String(r.GmailMessageId)] = true;
    if (r.DedupSignature) existingSigs[String(r.DedupSignature)] = true;
  });

  var rules = readSheetObjects(SHEET_NAMES.CATEGORY_RULES, HEADERS.CATEGORY_RULES);
  var accounts = readSheetObjects(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS);
  var accountsByKey = {};
  accounts.forEach(function(a) { accountsByKey[a.AccountKey] = a; });

  var query = buildEffectiveGmailQuery(settings, options.lookbackDays, existingTx.length > 0);
  var threads = GmailApp.search(query, 0, options.maxThreads || 100);
  var processedLabel = getOrCreateGmailLabel(PROCESSED_GMAIL_LABEL);

  var newTxRows = [];
  var syncedBalanceEvents = [];
  var ruleHitDeltas = {};
  var touchedAccounts = {};
  var skippedDuplicates = 0;
  var scannedMessages = 0;

  for (var t = 0; t < threads.length; t++) {
    var thread = threads[t];
    var messages = thread.getMessages();
    var threadHandled = false;

    for (var m = 0; m < messages.length; m++) {
      var msg = messages[m];
      scannedMessages++;
      var msgId = String(msg.getId());

      if (existingMsgIds[msgId]) {
        skippedDuplicates++;
        continue;
      }

      var plainBody = typeof msg.getPlainBody === 'function' ? String(msg.getPlainBody() || '') : '';
      var htmlBody = typeof msg.getBody === 'function' ? String(msg.getBody() || '') : '';
      var rawBody = plainBody;
      if (
        !rawBody.trim() ||
        !/(?:Rs\.?|INR|₹)\s*[0-9]/i.test(rawBody) ||
        (/<\/(?:tr|td|div|p)>/i.test(htmlBody) && /(?:Rs\.?|INR|₹)\s*[0-9]/i.test(htmlBody))
      ) {
        if (htmlBody.trim()) {
          rawBody = htmlBody;
        }
      }

      var parsed = parseTransactionEmail({
        messageId: msgId,
        threadId: String(thread.getId()),
        date: msg.getDate(),
        from: msg.getFrom(),
        subject: msg.getSubject(),
        body: rawBody
      });

      if (!parsed) {
        continue;
      }

      var resolvedAccountKey = findMatchingAccountKey_(accountsByKey, parsed.accountKey) || parsed.accountKey;
      parsed.accountKey = resolvedAccountKey;
      parsed.dedupSignature = buildDedupSignature(parsed.dateOnly, parsed.amount, resolvedAccountKey, parsed.merchant);

      if (existingSigs[parsed.dedupSignature]) {
        existingMsgIds[msgId] = true;
        skippedDuplicates++;
        threadHandled = true;
        continue;
      }

      var catResult = categorizeTransaction(parsed, rules);
      var txObj = {
        TxId: generateId('TX'),
        TxDate: parsed.txDate,
        MonthKey: parsed.monthKey,
        Amount: parsed.amount,
        TxType: catResult.txType,
        PaymentMode: parsed.paymentMode,
        AccountKey: parsed.accountKey,
        Merchant: parsed.merchant,
        Description: parsed.description,
        Category: catResult.category,
        Status: catResult.status,
        MatchedRule: catResult.matchedRule,
        Note: '',
        GmailMessageId: parsed.gmailMessageId,
        DedupSignature: parsed.dedupSignature,
        CategorizedAt: catResult.status === TX_STATUS.AUTO ? formatIstDateTime(new Date()) : '',
        NotifiedAt: ''
      };

      newTxRows.push(txObj);
      existingMsgIds[msgId] = true;
      existingSigs[parsed.dedupSignature] = true;
      threadHandled = true;

      if (catResult.matchedRuleObj && catResult.matchedRuleObj.RuleId) {
        var rId = catResult.matchedRuleObj.RuleId;
        ruleHitDeltas[rId] = (ruleHitDeltas[rId] || 0) + 1;
      }

      var effectiveSign = catResult.txType === 'Credit'
        ? 1
        : (catResult.txType === 'Debit' ? -1 : parsed.cashFlowSign);
      syncedBalanceEvents.push({
        accountKey: parsed.accountKey,
        institution: parsed.institution,
        paymentMode: parsed.paymentMode,
        balanceType: parsed.balanceType,
        extractedBalance: parsed.extractedBalance,
        extractedTotalLimit: parsed.extractedTotalLimit,
        txDate: parsed.txDate,
        txType: catResult.txType,
        cashFlowSign: effectiveSign,
        amount: parsed.amount,
        merchant: parsed.merchant,
        subject: parsed.subject,
        description: parsed.description
      });
    }

    if (threadHandled && typeof thread.addLabel === 'function') {
      thread.addLabel(processedLabel);
    }
  }

  applyTransactionEventsToAccounts_(syncedBalanceEvents, accountsByKey, touchedAccounts);

  if (newTxRows.length > 0) {
    appendSheetObjects(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS, newTxRows);
  }

  // Persist account updates (newly discovered accounts, email balances, or manual +/- adjustments)
  persistTouchedAccounts_(accountsByKey, touchedAccounts);
  if (Object.keys(touchedAccounts).length > 0 && typeof syncGoalsCalculatedColumns_ === 'function') {
    syncGoalsCalculatedColumns_();
  }

  // Update rule hit counts
  Object.keys(ruleHitDeltas).forEach(function(ruleId) {
    for (var i = 0; i < rules.length; i++) {
      if (rules[i].RuleId === ruleId && rules[i]._rowNumber) {
        rules[i].HitCount = (Number(rules[i].HitCount) || 0) + ruleHitDeltas[ruleId];
        updateSheetRow(SHEET_NAMES.CATEGORY_RULES, HEADERS.CATEGORY_RULES, rules[i]._rowNumber, rules[i]);
        break;
      }
    }
  });

  PropertiesService.getScriptProperties().setProperty(
    SCRIPT_PROP_KEYS.LAST_SYNC_AT,
    formatIstDateTime(new Date())
  );

  var pendingCount = newTxRows.filter(function(r) { return r.Status === TX_STATUS.PENDING; }).length;
  return {
    scannedMessages: scannedMessages,
    importedCount: newTxRows.length,
    skippedDuplicates: skippedDuplicates,
    newPendingCount: pendingCount,
    updatedAccounts: Object.keys(touchedAccounts).length
  };
}

function parseOptionalBalance_(val) {
  if (val === '' || val === null || val === undefined) return null;
  if (typeof val === 'number') return isFinite(val) ? round2(val) : null;
  var cleaned = String(val).replace(/[₹,\s]|Rs\.?|INR/gi, '').trim();
  if (!cleaned || !/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  var num = parseFloat(cleaned);
  return isFinite(num) ? round2(num) : null;
}

function isManualBalanceAccount_(acct) {
  if (!acct) return false;
  var mode = String(acct.BalanceMode || '').trim().toLowerCase();
  if (mode === 'manual') return true;
  if (mode === 'email') return false;
  var src = String(acct.BalanceSourceSubject || '').trim().toLowerCase();
  return src.indexOf('manual') === 0;
}

function getAccountManualAnchor_(acct) {
  if (!acct) return '';
  return String(acct.ManualAnchorAt || acct.BalanceUpdatedAt || '').trim();
}

function normalizeAccountTimestamp_(raw) {
  var s = String(raw || '').trim();
  if (!s) return formatIstDateTime(new Date());
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return s + ' 00:00:00';
  }
  var mShort = /^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2})$/.exec(s);
  if (mShort) {
    return mShort[1] + ' ' + mShort[2] + ':00';
  }
  var mFull = /^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2}:\d{2})/.exec(s);
  if (mFull) {
    return mFull[1] + ' ' + mFull[2];
  }
  var parsed = new Date(s);
  if (!isNaN(parsed.getTime())) {
    return formatIstDateTime(parsed);
  }
  return formatIstDateTime(new Date());
}

function resolveTransactionBalanceSign_(item) {
  if (!item) return -1;
  if (item.cashFlowSign === 1 || item.cashFlowSign === -1) {
    return item.cashFlowSign;
  }
  var txType = String(item.txType || item.TxType || '').trim();
  if (txType === 'Credit') return 1;
  if (txType === 'Debit') return -1;
  if (txType === 'Transfer') {
    var desc = String(item.description || item.Description || item.subject || '');
    var mode = String(item.paymentMode || item.PaymentMode || '');
    var hasCredit = CREDIT_PATTERNS.some(function(r) { return r.test(desc); }) || /received\s+towards/i.test(desc);
    var hasDebit = DEBIT_PATTERNS.some(function(r) { return r.test(desc); });
    if ((hasCredit && !hasDebit) || (/credit\s*card/i.test(mode) && /received/i.test(desc))) {
      return 1;
    }
    return -1;
  }
  return -1;
}

function adjustManualAccountBalance_(acct, delta, txDate, txLabel) {
  if (!acct || !(Math.abs(delta) > 0)) return false;
  var curBal = parseOptionalBalance_(acct.LatestBalance);
  if (curBal === null || curBal === 0) {
    return false;
  }
  var nextBal = round2(curBal + delta);
  if (curBal > 0 && nextBal < 0) {
    nextBal = 0;
  }
  acct.LatestBalance = nextBal;
  acct.BalanceMode = 'Manual';
  if (!acct.ManualAnchorAt) {
    acct.ManualAnchorAt = String(acct.BalanceUpdatedAt || txDate || formatIstDateTime(new Date()));
  }
  if (txDate && (!acct.BalanceUpdatedAt || String(txDate) >= String(acct.BalanceUpdatedAt))) {
    acct.BalanceUpdatedAt = String(txDate);
  }
  var signPrefix = delta >= 0 ? '+₹' : '-₹';
  var labelPart = txLabel ? (' • ' + String(txLabel).slice(0, 28)) : '';
  acct.BalanceSourceSubject = 'Manual Balance (' + signPrefix + round2(Math.abs(delta)).toFixed(2) + labelPart + ')';
  return true;
}

function persistTouchedAccounts_(accountsByKey, touchedAccounts) {
  var newAccounts = [];
  Object.keys(touchedAccounts || {}).forEach(function(key) {
    var acct = accountsByKey[key];
    if (!acct) return;
    if (acct._rowNumber) {
      updateSheetRow(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS, acct._rowNumber, acct);
    } else {
      newAccounts.push(acct);
    }
  });
  if (newAccounts.length > 0) {
    appendSheetObjects(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS, newAccounts);
  }
}

function applyTransactionEventsToAccounts_(events, accountsByKey, touchedAccounts) {
  var sorted = (events || []).slice().sort(function(a, b) {
    return String(a.txDate || '').localeCompare(String(b.txDate || ''));
  });
  var baselineByKey = {};
  Object.keys(accountsByKey || {}).forEach(function(k) {
    baselineByKey[k] = getAccountManualAnchor_(accountsByKey[k]);
  });
  sorted.forEach(function(ev) {
    updateAccountFromParsedEmail_(accountsByKey, touchedAccounts, ev, baselineByKey);
  });
}

/**
 * Updates account balance:
 * - For Manual Balance accounts: ignores email Available Balance and increases/decreases
 *   non-zero balance for newer transactions (>= ManualAnchorAt).
 * - For Email-tracked accounts: updates strictly from newer parsed Available Balance text.
 */
function extractAccountLast4_(accountKey) {
  var s = String(accountKey || '').trim();
  var m = /(?:^|[^0-9])(\d{4})$/.exec(s) || /^(\d{4})$/.exec(s);
  return m ? m[1] : '';
}

function getKnownBankPrefix_(accountKey) {
  var prefix = String(accountKey || '').trim().toUpperCase().split(/[-_\s]/)[0];
  if (!prefix || prefix === 'BANK' || prefix === 'CASH' || prefix === 'UNKNOWN') return '';
  if (typeof INSTITUTION_MAP !== 'undefined' && Array.isArray(INSTITUTION_MAP)) {
    for (var i = 0; i < INSTITUTION_MAP.length; i++) {
      if (INSTITUTION_MAP[i].code === prefix) return prefix;
    }
  }
  return '';
}

function findMatchingAccountKey_(accountsOrMap, targetKey) {
  var rawTarget = String(targetKey || '').trim();
  if (!rawTarget) return '';
  var list = Array.isArray(accountsOrMap)
    ? accountsOrMap
    : Object.keys(accountsOrMap || {}).map(function(k) { return accountsOrMap[k]; });
  if (!list.length) return '';

  var targetUpper = rawTarget.toUpperCase();
  for (var i = 0; i < list.length; i++) {
    if (String(list[i].AccountKey || '').trim().toUpperCase() === targetUpper) {
      return list[i].AccountKey;
    }
  }

  var targetLast4 = extractAccountLast4_(rawTarget);
  if (!targetLast4) return '';
  var targetBank = getKnownBankPrefix_(rawTarget);

  var candidates = [];
  for (var j = 0; j < list.length; j++) {
    var acct = list[j];
    var acctLast4 = extractAccountLast4_(acct.AccountKey);
    if (!acctLast4 || acctLast4 !== targetLast4) continue;
    var acctBank = getKnownBankPrefix_(acct.AccountKey);
    if (targetBank && acctBank && targetBank !== acctBank) continue;
    candidates.push({
      key: acct.AccountKey,
      sameBank: Boolean(targetBank && acctBank && targetBank === acctBank),
      isManual: isManualBalanceAccount_(acct),
      hasBal: parseOptionalBalance_(acct.LatestBalance) !== null
    });
  }

  if (!candidates.length) return '';
  candidates.sort(function(a, b) {
    if (a.sameBank !== b.sameBank) return a.sameBank ? -1 : 1;
    if (a.isManual !== b.isManual) return a.isManual ? -1 : 1;
    if (a.hasBal !== b.hasBal) return a.hasBal ? -1 : 1;
    return 0;
  });
  return candidates[0].key;
}

function updateAccountFromParsedEmail_(accountsByKey, touchedAccounts, parsed, baselineByKey) {
  var matchedKey = findMatchingAccountKey_(accountsByKey, parsed.accountKey);
  var key = matchedKey || parsed.accountKey;
  var isCreditCard = parsed.paymentMode === 'Credit Card' || parsed.balanceType === 'Available Credit Limit';
  var existing = accountsByKey[key];
  var hasExtractedBal = parsed.extractedBalance !== null && parsed.extractedBalance !== undefined;
  var hasExtractedLimit = parsed.extractedTotalLimit !== null && parsed.extractedTotalLimit !== undefined;

  if (!existing) {
    existing = {
      AccountKey: key,
      Institution: parsed.institution,
      AccountType: key === 'CASH' ? 'Cash' : (isCreditCard ? 'Credit Card' : 'Savings / Bank'),
      IncludeInCashBalance: !isCreditCard,
      LatestBalance: hasExtractedBal ? parsed.extractedBalance : '',
      BalanceUpdatedAt: hasExtractedBal ? parsed.txDate : '',
      BalanceSourceSubject: hasExtractedBal ? (parsed.subject || '') : '',
      LinkedGoal: '',
      BalanceMode: 'Email',
      ManualAnchorAt: '',
      TotalLimit: hasExtractedLimit ? parsed.extractedTotalLimit : ''
    };
    accountsByKey[key] = existing;
    touchedAccounts[key] = true;
    return;
  }

  if (isManualBalanceAccount_(existing)) {
    var anchorTs = baselineByKey && baselineByKey[key] !== undefined
      ? baselineByKey[key]
      : getAccountManualAnchor_(existing);
    var amount = parseAmountNumber(parsed.amount);
    if (amount > 0 && (!anchorTs || !parsed.txDate || String(parsed.txDate) >= anchorTs)) {
      var sign = resolveTransactionBalanceSign_(parsed);
      var delta = round2(sign * amount);
      if (adjustManualAccountBalance_(existing, delta, parsed.txDate, parsed.merchant || parsed.subject)) {
        touchedAccounts[key] = true;
      }
    }
    return;
  }

  var existingTs = String(existing.BalanceUpdatedAt || '');
  if (hasExtractedBal && (!existingTs || String(parsed.txDate) >= existingTs)) {
    existing.LatestBalance = parsed.extractedBalance;
    existing.BalanceUpdatedAt = parsed.txDate;
    existing.BalanceSourceSubject = parsed.subject || '';
    if (!existing.BalanceMode) existing.BalanceMode = 'Email';
    touchedAccounts[key] = true;
  }
  if (hasExtractedLimit && (!existing.TotalLimit || !existingTs || String(parsed.txDate) >= existingTs)) {
    existing.TotalLimit = parsed.extractedTotalLimit;
    touchedAccounts[key] = true;
  }
}

function isCreditCardAccount_(acct) {
  if (!acct) return false;
  var acctType = String(acct.AccountType || '').trim();
  if (acctType) {
    return acctType.toLowerCase() === 'credit card';
  }
  return /-CC-/i.test(String(acct.AccountKey || ''));
}

function resolveAccountKeyForPaymentMode_(paymentMode, accounts, currentAccountKey) {
  var mode = String(paymentMode || '').trim();
  var list = accounts || [];
  var curKey = String(currentAccountKey || '').trim();
  var curAcct = null;
  for (var i = 0; i < list.length; i++) {
    if (String(list[i].AccountKey || '').trim() === curKey) {
      curAcct = list[i];
      break;
    }
  }

  if (mode === 'Cash') {
    for (var c = 0; c < list.length; c++) {
      if (String(list[c].AccountKey || '').trim() === 'CASH' || String(list[c].AccountType || '').trim() === 'Cash') {
        return list[c].AccountKey;
      }
    }
    return 'CASH';
  }

  if (mode === 'Credit Card') {
    if (curAcct && isCreditCardAccount_(curAcct)) {
      return curAcct.AccountKey;
    }
    for (var cc = 0; cc < list.length; cc++) {
      if (isCreditCardAccount_(list[cc])) {
        return list[cc].AccountKey;
      }
    }
    return curKey || 'CASH';
  }

  if (mode === 'UPI' || mode === 'Debit Card' || mode === 'NetBanking' || mode === 'ATM') {
    if (curAcct && !isCreditCardAccount_(curAcct) && curAcct.AccountKey !== 'CASH' && String(curAcct.AccountType || '').trim() !== 'Cash') {
      return curAcct.AccountKey;
    }
    for (var b = 0; b < list.length; b++) {
      var a = list[b];
      if (!isCreditCardAccount_(a) && a.AccountKey !== 'CASH' && String(a.AccountType || '').trim() !== 'Cash') {
        return a.AccountKey;
      }
    }
    return curKey || 'CASH';
  }

  return curKey || 'CASH';
}

function computeCreditCardMetrics(acct) {
  var totalLimit = parseOptionalBalance_(acct && acct.TotalLimit);
  var rawBal = parseOptionalBalance_(acct && acct.LatestBalance);
  var validTotal = totalLimit !== null && totalLimit > 0 ? totalLimit : null;
  if (validTotal !== null && rawBal !== null) {
    var limitUsed = Math.max(0, round2(validTotal - rawBal));
    var availBal = round2(validTotal - limitUsed);
    var usedPct = round2(Math.min(100, Math.max(0, (limitUsed / validTotal) * 100)));
    var availPct = round2(Math.max(0, 100 - usedPct));
    return {
      hasTotalLimit: true,
      totalLimit: validTotal,
      limitUsed: limitUsed,
      balance: availBal,
      usedPct: usedPct,
      availPct: availPct
    };
  }
  return {
    hasTotalLimit: validTotal !== null,
    totalLimit: validTotal,
    limitUsed: null,
    balance: rawBal,
    usedPct: 0,
    availPct: rawBal !== null && rawBal > 0 ? 100 : 0
  };
}
