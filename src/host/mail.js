// A plain-text email and the curl settings that send it (scripts/report.js). Pure, so it can be tested.

const oneLine = (s) => String(s).replace(/[\r\n]+/g, ' ').trim()
const word = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`)

/** The message: headers, then the body in base64 (so any character and line length is safe). */
export function buildMail({ from, to, subject, body, date = new Date() }) {
  return [
    `From: AutoAmb <${oneLine(from)}>`,
    `To: <${oneLine(to)}>`,
    `Subject: ${word(oneLine(subject))}`,
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    ...(Buffer.from(body).toString('base64').match(/.{1,76}/g) ?? []),
    '',
  ].join('\r\n')
}

/** curl's config file (given on its standard input). Gmail shows app passwords with spaces, which aren't part of them. */
export function curlConfig({ user, pass, from = user, host = 'smtp.gmail.com', port = 465, to, file }) {
  const q = (s) => `"${oneLine(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
  const password = host === 'smtp.gmail.com' ? pass.replace(/\s+/g, '') : pass
  return [`url = ${q(`smtps://${host}:${port}`)}`, `user = ${q(`${user}:${password}`)}`, `mail-from = ${q(from)}`, `mail-rcpt = ${q(to)}`, `upload-file = ${q(file)}`, 'silent', 'max-time = 60', ''].join('\n')
}
