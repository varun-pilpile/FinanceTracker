/**
 * Daily post-7 PM IST Telegram notification workflow and trigger management.
 */

function escapeTelegramHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildTelegramReminderMessage(pendingRows, webAppUrl) {
  var total = 0;
  pendingRows.forEach(function(r) {
    total += parseAmountNumber(r.Amount);
  });

  var lines = [
    '<b>Finance Tracker — Evening Check</b>',
    'You have <b>' + pendingRows.length + '</b> uncategorized spending' +
      (pendingRows.length === 1 ? '' : 's') +
      ' totaling <b>' + escapeTelegramHtml(formatInr(total)) + '</b>:',
    ''
  ];

  var maxItems = Math.min(pendingRows.length, 10);
  for (var i = 0; i < maxItems; i++) {
    var row = pendingRows[i];
    var datePart = String(row.TxDate || '').slice(0, 19);
    var amtNum = parseAmountNumber(row.Amount);
    var amtInr = 'INR ' + amtNum.toFixed(2);
    var actionWord = row.TxType === 'Credit' ? 'Credited' : (row.TxType === 'Transfer' ? 'Transfer' : 'Debited');
    var mode = escapeTelegramHtml(row.PaymentMode || 'Other');
    var merchant = escapeTelegramHtml(row.Merchant || 'Unknown');
    var acct = escapeTelegramHtml(row.AccountKey || '');
    lines.push(
      '• <b>' + actionWord + ' ' + escapeTelegramHtml(amtInr) + '</b> | <b>Mode:</b> ' + mode +
      ' | <b>Details:</b> ' + merchant + ' | <b>Date:</b> <code>' + escapeTelegramHtml(datePart) + '</code>' +
      (acct ? ' (' + acct + ')' : '')
    );
  }

  if (pendingRows.length > maxItems) {
    lines.push('...and ' + (pendingRows.length - maxItems) + ' more.');
  }

  lines.push('');
  lines.push('Tap below to categorize on your phone or desktop. Once categorized, you will not be asked again.');

  var replyMarkup = null;
  var targetUrl = typeof buildWebAppUrl_ === 'function'
    ? buildWebAppUrl_('categorize', true, webAppUrl)
    : (webAppUrl ? webAppUrl + (webAppUrl.indexOf('?') === -1 ? '?' : '&') + 'page=categorize' : '');
  if (targetUrl) {
    replyMarkup = {
      inline_keyboard: [[
        {
          text: 'Categorize Spendings Now',
          url: targetUrl
        }
      ]]
    };
  }

  return {
    text: lines.join('\n'),
    replyMarkup: replyMarkup,
    totalAmount: round2(total)
  };
}

function sendTelegramMessage(botToken, chatId, text, replyMarkup) {
  if (!botToken || !chatId) {
    return { ok: false, error: 'Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID in Script Properties.' };
  }

  var url = 'https://api.telegram.org/bot' + String(botToken).trim() + '/sendMessage';
  var payload = {
    chat_id: String(chatId),
    text: text,
    parse_mode: 'HTML',
    disable_web_page_preview: true
  };
  if (replyMarkup) {
    payload.reply_markup = replyMarkup;
  }

  var response = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });

  var code = response.getResponseCode();
  var bodyText = response.getContentText();
  var parsed = {};
  try {
    parsed = JSON.parse(bodyText || '{}');
  } catch (err) {
    parsed = { ok: false, description: bodyText };
  }

  if (code >= 200 && code < 300 && parsed.ok) {
    return { ok: true, messageId: parsed.result ? parsed.result.message_id : null };
  }
  return {
    ok: false,
    statusCode: code,
    error: parsed.description || 'Telegram API error (' + code + ')'
  };
}

/**
 * Daily post-7:00 PM IST job:
 * 1) Syncs latest Gmail alerts
 * 2) Reconciles any manual Sheet categorizations
 * 3) Notifies on Telegram ONLY if uncategorized spendings remain
 */
function runDailyEveningCheck(options) {
  options = options || {};
  var syncResult = null;
  if (!options.skipSync) {
    try {
      syncResult = syncGmailTransactions();
    } catch (err) {
      syncResult = { error: String(err) };
    }
  }

  var pending = getPendingTransactionsList();
  var settings = getSettingsMap();
  var token = settings[SCRIPT_PROP_KEYS.TELEGRAM_BOT_TOKEN];
  var chatId = settings[SCRIPT_PROP_KEYS.TELEGRAM_CHAT_ID];
  var webAppUrl = settings[SCRIPT_PROP_KEYS.WEB_APP_URL];

  if (pending.length === 0) {
    if (String(settings.NOTIFY_WHEN_ZERO).toLowerCase() === 'true' && token && chatId) {
      var zeroRes = sendTelegramMessage(
        token,
        chatId,
        '<b>Finance Tracker — Evening Check</b>\nAll spendings are categorized! Nothing pending today.',
        null
      );
      return { notified: zeroRes.ok, pendingCount: 0, syncResult: syncResult, telegram: zeroRes };
    }
    return { notified: false, pendingCount: 0, reason: 'No pending transactions', syncResult: syncResult };
  }

  var msg = buildTelegramReminderMessage(pending, webAppUrl);
  var sendRes = sendTelegramMessage(token, chatId, msg.text, msg.replyMarkup);

  if (sendRes.ok) {
    var nowStr = formatIstDateTime(new Date());
    pending.forEach(function(row) {
      row.NotifiedAt = nowStr;
      if (row._rowNumber) {
        updateSheetRow(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS, row._rowNumber, row);
      }
    });
  }

  return {
    notified: sendRes.ok,
    pendingCount: pending.length,
    totalPendingAmount: msg.totalAmount,
    syncResult: syncResult,
    telegram: sendRes
  };
}

function testTelegramNotification() {
  var settings = getSettingsMap();
  var token = settings[SCRIPT_PROP_KEYS.TELEGRAM_BOT_TOKEN];
  var chatId = settings[SCRIPT_PROP_KEYS.TELEGRAM_CHAT_ID];
  var webAppUrl = settings[SCRIPT_PROP_KEYS.WEB_APP_URL];

  var oneTapUrl = typeof buildWebAppUrl_ === 'function' ? buildWebAppUrl_('overview', true) : webAppUrl;

  var res = sendTelegramMessage(
    token,
    chatId,
    '<b>Finance Tracker</b>\nTest notification connected successfully!',
    oneTapUrl ? {
      inline_keyboard: [[{ text: 'Open Finance Tracker', url: oneTapUrl }]]
    } : null
  );
  return res;
}

/**
 * Installs idempotent time-driven triggers:
 * - Hourly Gmail sync
 * - Daily post-7 PM IST uncategorized spending check
 * - Daily 9 PM IST market NAV/stock & benchmark evaluation refresh
 */
function setupTriggers() {
  var managedHandlers = {
    syncGmailTransactions: true,
    runDailyEveningCheck: true,
    refreshMarketPricesAndBenchmarks: true
  };

  var existing = ScriptApp.getProjectTriggers();
  existing.forEach(function(trigger) {
    if (managedHandlers[trigger.getHandlerFunction()]) {
      ScriptApp.deleteTrigger(trigger);
    }
  });

  ScriptApp.newTrigger('syncGmailTransactions')
    .timeBased()
    .everyHours(1)
    .create();

  var eveningBuilder = ScriptApp.newTrigger('runDailyEveningCheck')
    .timeBased()
    .atHour(19)
    .everyDays(1);
  if (typeof eveningBuilder.inTimezone === 'function') {
    eveningBuilder.inTimezone(APP_TIMEZONE);
  }
  eveningBuilder.create();

  var marketBuilder = ScriptApp.newTrigger('refreshMarketPricesAndBenchmarks')
    .timeBased()
    .atHour(21)
    .everyDays(1);
  if (typeof marketBuilder.inTimezone === 'function') {
    marketBuilder.inTimezone(APP_TIMEZONE);
  }
  marketBuilder.create();

  return { ok: true, message: 'Installed hourly sync, 7 PM IST daily check, and 9 PM IST market refresh triggers.' };
}
