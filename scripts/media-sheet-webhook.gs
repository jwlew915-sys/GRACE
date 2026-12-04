/**
 * GRACE media gate → Google Sheet ("Media sign-ins" tab).
 *
 * One-time setup:
 *  1. Open the GRACE Google Sheet → Extensions → Apps Script. Select ALL the code there, delete it,
 *     paste this file, and put your password on the PASSWORD line below. Save (Ctrl+S).
 *  2. Deploy → Manage deployments → pencil → Version: "New version" → Deploy
 *     (first time: Deploy → New deployment → Web app → Execute as: Me → Who has access: Anyone).
 *  3. In Vercel → project "grace" → Settings → Environment Variables:
 *       SHEET_WEBHOOK_URL    = the Web app URL (ends in /exec)
 *       SHEET_WEBHOOK_SECRET = the same password as below
 *
 * Only requests carrying the password can add rows; nobody can read the sheet through this script.
 * Never commit a real password to this file — the GitHub repo is public.
 */
var PASSWORD = 'PASTE-YOUR-PASSWORD-HERE';
var SCRIPT_VERSION = 3;

function doPost(e) {
  var reply = function (obj) {
    obj.version = SCRIPT_VERSION;
    return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
  };
  try {
    var data = JSON.parse(e.postData.contents);
    var expected = String(PASSWORD).trim();
    var sent = String(data.secret || '').trim();
    if (!expected || expected === 'PASTE-YOUR-PASSWORD-HERE') {
      return reply({ ok: false, error: 'password-not-set-in-script' });
    }
    if (sent !== expected) {
      // Lengths only — never the password itself.
      return reply({ ok: false, error: 'forbidden', sentLength: sent.length, expectedLength: expected.length });
    }

    var email = String(data.email || '').trim().toLowerCase().slice(0, 254);
    if (!/^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(email)) return reply({ ok: false, error: 'email' });

    var book = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = book.getSheetByName('Media sign-ins') || book.insertSheet('Media sign-ins');
    var lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      if (sheet.getLastRow() === 0) {
        sheet.appendRow(['Date', 'Email', 'Wants GRACE news', 'Came from page']);
        sheet.setFrozenRows(1);
      }
      sheet.appendRow([
        new Date(data.at || Date.now()),
        safeCell(email),
        data.news === true ? 'Yes' : 'No',
        safeCell(String(data.page || '').slice(0, 300)),
      ]);
    } finally {
      lock.releaseLock();
    }
    return reply({ ok: true });
  } catch (err) {
    return reply({ ok: false, error: String(err) });
  }
}

// Stops a value like "=IMPORTXML(...)" from being run as a spreadsheet formula.
function safeCell(value) {
  return /^[=+\-@]/.test(value) ? "'" + value : value;
}
