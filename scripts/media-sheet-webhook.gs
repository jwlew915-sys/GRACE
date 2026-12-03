/**
 * GRACE media gate → Google Sheet ("Media sign-ins" tab).
 *
 * One-time setup (about 5 minutes):
 *  1. Open the GRACE Google Sheet → Extensions → Apps Script. Delete the sample code, paste this file, save.
 *  2. Project Settings (gear icon) → Script properties → Add property:
 *       SECRET = the same value you set in Vercel as SHEET_WEBHOOK_SECRET
 *  3. Deploy → New deployment → type "Web app" → Execute as: Me → Who has access: Anyone → Deploy.
 *     Approve the permissions prompt, then copy the Web app URL (ends in /exec).
 *  4. In Vercel → project "grace" → Settings → Environment Variables, set SHEET_WEBHOOK_URL to that URL.
 *
 * Only requests carrying the secret can add rows; nobody can read the sheet through this script.
 */
function doPost(e) {
  var reply = function (obj) {
    return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
  };
  try {
    var data = JSON.parse(e.postData.contents);
    var secret = PropertiesService.getScriptProperties().getProperty('SECRET');
    if (!secret || data.secret !== secret) return reply({ ok: false, error: 'forbidden' });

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
