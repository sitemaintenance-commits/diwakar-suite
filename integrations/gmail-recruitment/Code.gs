/**
 * Diwakar Suite — Recruitment from the HR mailbox (hr_admin@diwakarsolar.com)
 *
 * Runs inside the HR mailbox every 10 minutes (Google Apps Script, as that
 * account). For each new e-mail:
 *   1. asks the Suite whether it needs it (a CV may be attached, or the
 *      sender is a candidate who was sent the form) -- no contents sent yet;
 *   2. if so, sends the e-mail and its CV attachments; the Suite reads them
 *      with AI, saves the candidate and says whether to send the form;
 *   3. replies once, in the thread, with the Candidate Information Form;
 *   4. saves the CV in this mailbox's Google Drive (folder "Suite – Candidate
 *      CVs", viewable by anyone at diwakarsolar.com with the link) and gives
 *      the Suite the link;
 *   5. labels the thread "Suite/Candidate".
 *
 * Setup (once): see docs/RECRUITMENT.md in the Suite repository.
 *   Project Settings → Script Properties → INTAKE_SECRET = the same value
 *   as the Suite worker's RECRUITMENT_INTAKE_SECRET. Then run setup().
 */

var SUITE_URL = 'https://suite.diwakarsolar.com/api/recruitment/intake';
var LABEL = 'Suite/Candidate';
var DRIVE_FOLDER = 'Suite – Candidate CVs';
var MAX_PER_RUN = 15;                       // e-mails read by the AI per run
var MAX_RUN_MS = 4.5 * 60 * 1000;           // Apps Script stops a run at 6 minutes
var MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
var FIRST_RUN_DAYS = 3;                     // how far back the first run looks
var CV_FILE = /\.(pdf|docx?|rtf|txt|jpe?g|png)$/i;
var SKIP_SENDER = /(no-?reply|mailer-daemon|postmaster|notifications?@|bounce)/i;

/** Run once by hand: checks the secret, makes the label, and starts the 10-minute timer. */
function setup() {
  if (!PropertiesService.getScriptProperties().getProperty('INTAKE_SECRET')) {
    throw new Error('Set the INTAKE_SECRET script property first (Project Settings → Script Properties).');
  }
  GmailApp.getUserLabelByName(LABEL) || GmailApp.createLabel(LABEL);
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'run') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('run').timeBased().everyMinutes(10).create();
  run();
}

/** The timer: handles the e-mails that arrived since the last run. */
function run() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  var started = Date.now();
  try {
    var props = PropertiesService.getScriptProperties();
    var secret = props.getProperty('INTAKE_SECRET');
    if (!secret) throw new Error('INTAKE_SECRET is not set.');
    var since = Number(props.getProperty('LAST_CHECK') || (Date.now() / 1000 - FIRST_RUN_DAYS * 86400));
    var me = Session.getEffectiveUser().getEmail().toLowerCase();
    var label = GmailApp.getUserLabelByName(LABEL) || GmailApp.createLabel(LABEL);

    // Messages newer than the last run (15 minutes overlap; the Suite ignores repeats).
    var threads = GmailApp.search('in:inbox -from:me after:' + Math.floor(since - 900), 0, 100);
    var messages = [];
    threads.forEach(function (t) {
      t.getMessages().forEach(function (m) {
        if (m.getDate().getTime() / 1000 >= since - 900) messages.push({ thread: t, message: m });
      });
    });
    messages.sort(function (a, b) { return a.message.getDate() - b.message.getDate(); });

    var read = 0;
    var newest = since;
    for (var i = 0; i < messages.length; i++) {
      if (read >= MAX_PER_RUN || Date.now() - started > MAX_RUN_MS) break;
      var m = messages[i].message;
      var thread = messages[i].thread;
      var from = parseFrom(m.getFrom());
      newest = Math.max(newest, m.getDate().getTime() / 1000);
      if (!from.email || from.email === me || SKIP_SENDER.test(from.email)) continue;

      var files = m.getAttachments({ includeInlineImages: false, includeAttachments: true })
        .filter(function (a) { return CV_FILE.test(a.getName()) && a.getSize() <= MAX_ATTACHMENT_BYTES; });
      var check = post(secret, { action: 'check', message_id: m.getId(), from_email: from.email, has_attachments: files.length > 0 });
      if (check.need !== 'full') continue;

      read++;
      var res = post(secret, {
        action: 'message',
        message: {
          id: m.getId(), thread_id: thread.getId(), from_email: from.email, from_name: from.name,
          subject: m.getSubject(), date: m.getDate().toISOString(), body: replyText(m.getPlainBody()),
          attachments: files.map(attachmentJson),
        },
      });
      if (res.kind !== 'resume' && res.kind !== 'reply') continue;
      thread.addLabel(label);

      if (res.resume_file && res.candidate_id) {
        var cv = files.filter(function (a) { return a.getName() === res.resume_file; })[0];
        if (cv) {
          try {
            var file = cvFolder().createFile(cv.copyBlob()).setName(from.email + ' – ' + cv.getName());
            file.setSharing(DriveApp.Access.DOMAIN_WITH_LINK, DriveApp.Permission.VIEW);
            post(secret, { action: 'cv_link', candidate_id: res.candidate_id, url: file.getUrl(), file_name: cv.getName() });
          } catch (e) {
            console.warn('Could not save the CV of ' + from.email + ': ' + e);
          }
        }
      }
      if (res.send_form && res.reply && res.candidate_id) {
        m.reply(res.reply.text, { htmlBody: res.reply.html });
        post(secret, { action: 'form_sent', candidate_id: res.candidate_id });
      }
    }
    props.setProperty('LAST_CHECK', String(newest));
  } finally {
    lock.releaseLock();
  }
}

function post(secret, payload) {
  var res = UrlFetchApp.fetch(SUITE_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + secret },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  var code = res.getResponseCode();
  var text = res.getContentText();
  if (code !== 200) throw new Error('Suite answered ' + code + ': ' + text.slice(0, 300));
  return JSON.parse(text);
}

/** "Ravi Kumar <ravi@example.com>" → { name, email } */
function parseFrom(from) {
  var m = String(from).match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);
  return m ? { name: m[1].trim(), email: m[2].trim().toLowerCase() } : { name: '', email: String(from).trim().toLowerCase() };
}

/** The candidate's own text: without our quoted e-mail below it. */
function replyText(body) {
  var text = String(body || '');
  var cut = text.search(/\n\s*On .{5,250}wrote:\s*\n/);
  if (cut > 0) text = text.slice(0, cut);
  return text.split('\n').filter(function (l) { return !/^\s*>/.test(l); }).join('\n').slice(0, 30000);
}

/** PDFs and images go as they are; a Word .docx goes as its text; others by name only. */
function attachmentJson(a) {
  var name = a.getName();
  var mime = a.getContentType();
  var out = { name: name, mime: mime, size: a.getSize() };
  if (/\.pdf$/i.test(name) || /^image\//.test(mime)) {
    out.mime = /\.pdf$/i.test(name) ? 'application/pdf' : mime;
    out.data = Utilities.base64Encode(a.getBytes());
  } else if (/\.docx$/i.test(name)) {
    out.text = docxText(a);
  } else if (/\.txt$/i.test(name)) {
    out.text = a.getDataAsString().slice(0, 30000);
  }
  return out;
}

function docxText(a) {
  try {
    var parts = Utilities.unzip(a.copyBlob().setContentType('application/zip'));
    var doc = parts.filter(function (p) { return p.getName() === 'word/document.xml'; })[0];
    if (!doc) return null;
    return doc.getDataAsString()
      .replace(/<\/w:p>/g, '\n').replace(/<w:tab\/>/g, ' ').replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/\n{3,}/g, '\n\n').slice(0, 30000);
  } catch (e) {
    return null;
  }
}

function cvFolder() {
  var it = DriveApp.getFoldersByName(DRIVE_FOLDER);
  return it.hasNext() ? it.next() : DriveApp.createFolder(DRIVE_FOLDER);
}
