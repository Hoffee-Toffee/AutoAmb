import { describe, expect, test } from 'vitest'
import { buildMail, curlConfig } from '../../scripts/host-mail.js'

describe('the report by email', () => {
  const mail = buildMail({ from: 'a@example.com', to: 'b@example.com\r\nBcc: c@example.com', subject: 'Week – 1 Jan', body: 'On air 99%\nÄ', date: new Date(0) })
  test('headers stay one line each, and the body survives', () => {
    const [head, body] = mail.split('\r\n\r\n')
    expect(head).toContain('To: <b@example.com Bcc: c@example.com>')
    expect(head.split('\r\n').filter((l) => /^Bcc:/.test(l))).toEqual([])
    expect(head).toContain(`Subject: =?UTF-8?B?${Buffer.from('Week – 1 Jan').toString('base64')}?=`)
    expect(Buffer.from(body, 'base64').toString()).toBe('On air 99%\nÄ')
  })
  test('a sender of its own, where the sign-in name is not an address', () => {
    const c = curlConfig({ host: 'smtp.resend.com', user: 'resend', pass: 'k', from: 'reports@example.com', to: 'b@example.com', file: 'f' })
    expect(c).toContain('user = "resend:k"')
    expect(c).toContain('mail-from = "reports@example.com"')
  })
  test("curl's settings: TLS, quotes escaped, a Gmail app password without its spaces", () => {
    const c = curlConfig({ user: 'a@example.com', pass: 'abcd efgh', to: 'b@example.com', file: '/tmp/x' })
    expect(c).toContain('url = "smtps://smtp.gmail.com:465"')
    expect(c).toContain('user = "a@example.com:abcdefgh"')
    expect(curlConfig({ user: 'a', pass: 'p"\\ q', host: 'mail.example.com', to: 'b', file: 'f' })).toContain('user = "a:p\\"\\\\ q"')
  })
})
