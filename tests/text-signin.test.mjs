import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'

test('owner email and cell share a one-use session, and text guesses are claimed atomically', async t => {
  const email = 'owner@example.com', phone = '+12125550123', key = Buffer.alloc(32, 1)
  Object.assign(process.env, {
    JAMSOUNDS_SESSION_SECRET: 's'.repeat(40), JAMSOUNDS_OWNER_EMAIL: email, JAMSOUNDS_RESEND_KEY: 'fixture',
    SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'fixture', JAMSOUNDS_TEXT_KEY: key.toString('base64'),
  })
  const { handler } = (await import('../netlify/functions/auth.js')).default
  const call = (body, headers = {}) => handler({ httpMethod: 'POST', body: JSON.stringify(body), headers })
  let row, booked = phone, sendable = true, checks = 0
  const texts = [], mails = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const u = new URL(url), body = init.body && JSON.parse(init.body)
    if (u.host === 'post.cannoncodeconnect.com') {
      const h = init.headers
      const sig = createHmac('sha256', key).update(`${h['webhook-id']}.${h['webhook-timestamp']}.${init.body}`).digest('base64')
      assert.equal(h['webhook-signature'], 'v1,' + sig)
      assert.equal(body.app, 'jamsounds')
      if (body.action === 'ping') return Response.json({ text: true })
      assert.equal(body.email, email)
      if (body.action === 'reserve-owner') {
        assert.equal(body.phone, undefined)
        return Response.json({ email: booked && email, phone: booked, reservation: booked && 'fixture' })
      }
      if (body.action === 'lookup-owner') { checks++; return Response.json({ phone: booked }) }
      assert.equal(body.action, 'send')
      assert.equal(body.phone, booked)
      texts.push(body.code)
      return Response.json({ sent: sendable })
    }
    if (u.host === 'api.resend.com') {
      assert.deepEqual(body.to, [email])
      mails.push({ code: body.subject.match(/\d{6}/)[0], token: body.html.match(/\?login=([a-zA-Z0-9_-]+)/)[1] })
      return Response.json({})
    }
    assert.equal(u.host, 'db.test')
    assert.equal(u.pathname, '/rest/v1/js_owner_logins')
    const q = u.searchParams
    if (init.method === 'POST') {
      row = { ...body, id: 'fixture-id', created_at: new Date().toISOString(), used_at: null, attempts: 0 }
      return Response.json([])
    }
    if (init.method === 'DELETE') { if (row && !row.used_at) row = null; return Response.json([]) }
    const match = row && (!q.has('id') || q.get('id') === 'eq.' + row.id)
      && (!q.has('attempts') || q.get('attempts') === 'eq.' + row.attempts)
      && (!q.has('used_at') || !row.used_at)
      && (!q.has('token_hash') || q.get('token_hash') === 'eq.' + row.token_hash)
      && (!q.has('expires_at') || row.expires_at > q.get('expires_at').slice(3))
    if (match && init.method === 'PATCH') Object.assign(row, body)
    return Response.json(match ? [row] : [])
  })
  const ask = () => call({ action: 'request', channel: 'text' })
  const code = value => call({ action: 'code', code: value })
  assert.deepEqual(JSON.parse((await call({ action: 'capabilities' })).body), { text: true })
  const quiet = (await call({ action: 'request', channel: 'text', phone: '+12125550124' })).body
  assert.equal((await call({ action: 'request', email: 'other@example.com' })).body, quiet)
  booked = null
  assert.equal((await ask()).body, quiet)
  assert.equal(texts.length + mails.length, 0)
  assert.equal(row, undefined)
  booked = phone
  assert.equal((await ask()).body, quiet)
  assert.ok(Math.abs(Date.parse(row.expires_at) - Date.parse(row.created_at) - 600_000) < 1000)
  assert.equal(JSON.stringify(row).includes(phone), false)
  booked = '+12125550124'
  assert.equal((await code(texts[0])).statusCode, 403)
  booked = phone
  const both = await Promise.all([code(texts[0]), code(texts[0])])
  const sessions = both.filter(v => v.statusCode === 200)
  assert.equal(sessions.length, 1)
  const session = sessions[0].headers['Set-Cookie'].split(';')[0]
  assert.deepEqual(JSON.parse((await call({ action: 'me' }, { cookie: session })).body), { owner: true })
  row = null
  await ask()
  checks = 0
  const correct = texts.at(-1), wrong = correct === '111111' ? '222222' : '111111'
  await Promise.all(Array.from({ length: 20 }, () => code(wrong)))
  assert.equal(row.attempts, 5)
  assert.equal(checks, 5)
  assert.equal((await code(correct)).statusCode, 403)
  row = null
  sendable = false
  assert.equal((await ask()).statusCode, 502)
  assert.ok(row.used_at)
  row = null
  await call({ action: 'request' })
  assert.ok(Math.abs(Date.parse(row.expires_at) - Date.parse(row.created_at) - 900_000) < 1000)
  assert.equal((await code(mails[0].code)).statusCode, 200)
  assert.equal((await call({ action: 'verify', token: mails[0].token })).statusCode, 403)
  row = null
  await call({ action: 'request' })
  const links = await Promise.all([1, 2].map(() => call({ action: 'verify', token: mails[1].token })))
  assert.equal(links.filter(v => v.statusCode === 200).length, 1)
})
