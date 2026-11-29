/**
 * Gmail transaction synchronization, strict deduplication,
 * and latest-email-only account balance updating.
 */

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
  var existingMsgIds = {};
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
      if (!rawBody.trim() || !/(?:Rs\.?|INR|₹)\s*[0-9]/i.test(rawBody)) {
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

      updateAccountFromParsedEmail_(accountsByKey, touchedAccounts, parsed);
    }

    if (threadHandled && typeof thread.addLabel === 'function') {
      thread.addLabel(processedLabel);
    }
  }

  if (newTxRows.length > 0) {
    appendSheetObjects(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS, newTxRows);
  }

  // Persist account updates (newly discovered accounts or newer extracted balances)
  var newAccounts = [];
  Object.keys(touchedAccounts).forEach(function(key) {
    var acct = accountsByKey[key];
    if (acct._rowNumber) {
      updateSheetRow(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS, acct._rowNumber, acct);
    } else {
      newAccounts.push(acct);
    }
  });
  if (newAccounts.length > 0) {
    appendSheetObjects(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS, newAccounts);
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

/**
 * Updates account balance strictly from parsed balance text when the email is newer.
 * Never performs synthetic arithmetic when balance text is absent.
 */
function updateAccountFromParsedEmail_(accountsByKey, touchedAccounts, parsed) {
  var key = parsed.accountKey;
  var isCreditCard = parsed.paymentMode === 'Credit Card' || parsed.balanceType === 'Available Credit Limit';
  var existing = accountsByKey[key];

  if (!existing) {
    existing = {
      AccountKey: key,
      Institution: parsed.institution,
      AccountType: isCreditCard ? 'Credit Card' : 'Savings / Bank',
      IncludeInCashBalance: !isCreditCard,
      LatestBalance: parsed.extractedBalance !== null ? parsed.extractedBalance : '',
      BalanceUpdatedAt: parsed.extractedBalance !== null ? parsed.txDate : '',
      BalanceSourceSubject: parsed.extractedBalance !== null ? parsed.subject : '',
      LinkedGoal: ''
    };
    accountsByKey[key] = existing;
    touchedAccounts[key] = true;
    return;
  }

  if (parsed.extractedBalance !== null) {
    var existingTs = String(existing.BalanceUpdatedAt || '');
    if (!existingTs || String(parsed.txDate) >= existingTs) {
      existing.LatestBalance = parsed.extractedBalance;
      existing.BalanceUpdatedAt = parsed.txDate;
      existing.BalanceSourceSubject = parsed.subject;
      touchedAccounts[key] = true;
    }
  }
}
