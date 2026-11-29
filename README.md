# Finance Tracker

A privacy-first personal finance tracker built on **Google Sheets**, **Google Apps Script (V8)**, **Gmail**, **Telegram Bot notifications**, and a mobile- & desktop-friendly **Apps Script Web App**.

## Features

1. **Spending & Current Balance Dashboard**
   - Syncs Indian bank, UPI, debit card, and credit card alert emails directly from your **Gmail** account.
   - Tracks **current account balance** strictly from the latest balance-bearing bank alert emails per account (credit card available limits are tracked separately from cash balances).
   - Auto-categorizes known merchants using editable rules in `CategoryRules` and excludes `Transfer / CC Bill` entries from spending totals to prevent double-counting.
   - Queues unclear spendings as `Pending Categorization` for quick one-tap categorization from your phone or desktop.
   - Runs a daily post-7:00 PM IST check and sends a **Telegram Bot** reminder when uncategorized spendings exist, with a direct link to categorize them.
   - Once a spending is categorized (via Web App or Google Sheets), it is never prompted again.
   - Displays monthly total spend and category-wise breakdowns.
   - **CSV Statement Importer**: Upload or paste Axis, HDFC, ICICI, SBI, Kotak, or generic bank CSV statements in the Web App (**Import CSV**) with live preview, automatic merchant rule matching, and occurrence-aware deduplication against existing Gmail transactions.
   - **Edit / Reclassify Transactions & Rules Tab**: Click **Edit** on any transaction in **Spending & Balance** to fix wrong categories or types, or open the **Rules** tab to view, create, edit, enable/disable, or delete auto-categorization rules (rule auto-saving is disabled by default unless opted in).

2. **Investment Dashboard**
   - Displays **Total Net Worth** (`Latest Bank Cash + Liquid Investments + Non-Liquid Investments - Liabilities`).
   - Classifies all savings and investments into **Liquid** vs **Non-Liquid** assets.
   - Assigns holdings and savings accounts to **Financial Goals**, showing **Saved**, **Remaining**, and **% Progress** per goal.
   - Compares **Mutual Funds** (AMFI `api.mfapi.in`) and **NSE/BSE Shares** (Yahoo Finance) against any **manually selected benchmark** (Nifty 50, BSE Sensex, Nifty Next 50, Nifty Midcap 150, Gold ETF, 7% FD, 12% Target, or custom AMFI code / Yahoo ticker / fixed %).
   - **Performance Highlighting**: Highlights Mutual Funds and Shares in **green** when beating or matching the selected benchmark (`Alpha >= 0%`) and **red** when underperforming (`Alpha < 0%`), both in Google Sheets (Conditional Formatting) and the Web App UI.

---

## Setup Guide (Google Sheets + Apps Script)

### 1. Create the Google Sheet
1. Create a new Google Sheet in Google Drive (e.g., `Finance Tracker`).
2. Open **Extensions -> Apps Script**.

### 2. Push Code (via `clasp` or Manual Copy)
**Option A — Using `clasp` (Recommended):**
1. Copy `.clasp.json.example` to `.clasp.json` and paste your Apps Script Project ID (**Project Settings -> Script ID**).
2. Run:
   ```bash
   npx @google/clasp login
   npm run clasp:push
   ```

**Option B — Manual Paste:**
- Copy each `.js` file in `src/` and the three HTML templates in `src/ui/` (`ui/Index`, `ui/Styles`, `ui/AppScript`) plus `src/appsscript.json` (enable **Show "appsscript.json" manifest file in editor** in Project Settings).

### 3. Initialize Sheets
1. Reload the Google Sheet.
2. In the menu bar, click **Finance Tracker -> Initialize / Repair Sheets** and authorize Gmail & Sheets access when prompted.

### 4. Deploy the Mobile & Desktop Web App (1-Tap Mobile Access)
1. In Apps Script, click **Deploy -> New deployment -> Web app**.
2. Set:
   - **Execute as:** `Me`
   - **Who has access:** `Anyone` *(safe because Finance Tracker enforces a private random `ACCESS_KEY` on both page loads and every API call, and avoids mobile Chrome/Telegram multi-account Google login errors)*
3. Copy the deployed `/exec` **Web App URL**.
4. In Google Sheets, run **Finance Tracker -> Open 1-Tap Web Dashboard Link** to get your full bookmarkable mobile URL (`https://.../exec?key=<ACCESS_KEY>`).

### 5. Set Up Telegram Daily 7 PM Notifications
1. Open Telegram and message `@BotFather` with `/newbot` to create a bot and copy the **Bot Token**.
2. Send any message to your new bot, then find your numeric **Chat ID** (e.g., via `@userinfobot` or `https://api.telegram.org/bot<TOKEN>/getUpdates`).
3. In Google Sheets, click **Finance Tracker -> Configure Telegram & Web App URL** (or open the **Settings** modal inside the Web App) and enter:
   - Telegram Bot Token
   - Telegram Chat ID
   - Deployed Web App URL (the `/exec` URL; Telegram alerts automatically append your 1-tap `key`)
4. Click **Finance Tracker -> Install Daily Triggers (Hourly + 7 PM + 9 PM)** to activate automatic Gmail sync, the post-7 PM IST reminder, and nightly market price/benchmark updates.

---

## Running Automated Tests

All parsing, deduplication, balance extraction, rule categorization, daily Telegram check, goal allocation, benchmark alignment, and green/red highlight logic can be verified locally with Node.js (zero external dependencies):

```bash
npm test
```
