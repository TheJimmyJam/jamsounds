// Only in-memory requests. APP_JS also accepts a prior public/app.js for comparison.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const src = readFileSync(process.env.APP_JS || new URL('../public/app.js', import.meta.url), 'utf8')
const block = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)))
const lists = [
  block('let savedTracks', 'let referenceUploadUrl'),
  block('async function reloadProfileScopedData', 'function escapeHtml'),
  block('function personaModelFor', '/** True only when the length'),
  block('function updatePersonaModeNote', '// ---------- Duet mode'),
  block('function formatDuration', '// ---------- Save'),
  block('// ---------- Library ----------', '// Fetches a remote file'),
  block('function formatDate', 'function openPersonaForm'),
  block('function closePersonaForm', '// ---------- Style boost'),
  block('function escapeAttr', '// ---------- Publish'),
].join('\n')
const tick = () => new Promise(resolve => setImmediate(resolve))

function fixture(allowMockSave = false) {
  let profile = 'blue'
  const doc = { activeElement: null, getElementById: id => ({ focus: () => { doc.activeElement = id } }) }
  const requests = []
  const fetch = (url, options) => new Promise((resolve, reject) => {
    if (allowMockSave && url === 'fixture/create-persona') {
      assert.equal(options.method, 'POST')
      requests.push({ url, body: JSON.parse(options.body), resolve, reject })
      return
    }
    assert.equal(options, undefined)
    assert.match(url, /^fixture\/list-(tracks|personas)\?profile=[a-z]+$/)
    requests.push({ url, resolve, reject })
  })
  function element() {
    const classList = new Set()
    classList.remove = classList.delete
    return {
      classList, value: '', markup: '',
      set innerHTML(v) { this.markup = v }, get innerHTML() { return this.markup },
      set textContent(v) { this.markup = v }, get textContent() { return this.markup },
      querySelectorAll: () => [],
      setAttribute(name, val) { this[name] = val },
      removeAttribute(name) { delete this[name] }
    }
  }
  const ids = ['voiceRegisterStatus', 'personaFormStatus', 'voiceIdInput', 'voiceNameInput',
    'voiceRegisterBtn', 'personaFormSave', 'personaFormCancel', 'savePersonaBtn', 'generateStatus',
    'personaStart', 'personaEnd', 'personaName', 'personaDescription', 'tracksPill', 'libraryList', 'libraryCount', 'libraryStatus', 'libraryRetry',
    'topPlayedList', 'topPlayedCount', 'personasList', 'personasCount', 'personasStatus',
    'personasRetry', 'personaSelect', 'personaSelection', 'personaModeNote', 'duetPersonaA', 'duetPersonaB']
  const els = Object.fromEntries(ids.map(id => [id, element()]))
  const layoutEl = { dataset: { view: 'personas' } }
  const app = runInNewContext(lists + `
    const currentResults = [{ id: 'test-track' }], currentTaskId = 'task', activeVersion = 0
    ;({ handleSavePersona, handleRegisterVoice, reloadProfileScopedData, refreshLibrary, refreshPersonas, updatePersonaModeNote, selectSavedPersona,
       rows: () => [savedTracks, savedPersonas] })
  `, { els, document: doc, layoutEl, API: 'fixture', getProfile: () => profile, fetch, console: { error() {} } })

  function start(p) {
    profile = p
    const start = requests.length
    const done = app.reloadProfileScopedData()
    const [tracks, personas] = requests.slice(start)
    assert.equal(tracks.url, 'fixture/list-tracks?profile=' + p)
    assert.equal(personas.url, 'fixture/list-personas?profile=' + p)
    return { done, tracks, personas }
  }
  return { app, doc, els, start, requests, layoutEl }
}

const reply = (r, data, ok = true) => r.resolve({ ok, json: async () => data })
function good(r, name) {
  reply(r.tracks, { tracks: [{ id: name, title: 'Track ' + name, play_count: 3 }] })
  reply(r.personas, { personas: [{ id: name, name: 'Persona ' + name, persona_id: 'pick-' + name }] })
  return r.done
}

test('switch clears previous rows, counts, top played, selection and both duet choices before any reply', async () => {
  const { app, els, start } = fixture()
  await good(start('blue'), 'blue')
  for (const select of [els.personaSelect, els.duetPersonaA, els.duetPersonaB]) select.value = 'pick-blue'
  app.updatePersonaModeNote()
  const red = start('red')
  assert.equal(els.libraryList.innerHTML, '')
  assert.equal(els.personasList.innerHTML, '')
  assert.match(els.topPlayedList.innerHTML, /Loading/)
  assert.equal(els.tracksPill.textContent, '— saved')
  for (const counter of [els.libraryCount, els.topPlayedCount, els.personasCount]) assert.equal(counter.textContent, '—')
  for (const select of [els.personaSelect, els.duetPersonaA, els.duetPersonaB]) {
    assert.equal(select.value, '')
    assert.doesNotMatch(select.innerHTML, /blue/)
  }
  assert.equal(els.personaSelection.textContent, '')
  assert.equal(els.personaModeNote.textContent, '')
  assert(app.rows().every(rows => !rows.length))
  red.tracks.reject(new Error('offline'))
  red.personas.reject(new Error('offline'))
  await red.done
  assert.match(els.libraryStatus.textContent, /load tracks/)
  assert.match(els.personasStatus.textContent, /load personas/)
  assert.match(els.topPlayedList.innerHTML, /unavailable/)
  assert(app.rows().every(rows => !rows.length))
})

test('503 and malformed responses offer retry, only a successful empty list shows zero', async () => {
  const { start, els } = fixture()
  for (const body of [null, { error: 'synthetic' }, { tracks: {}, personas: {} }, { tracks: [null], personas: [{}] }]) {
    const r = start('red')
    reply(r.tracks, body, !body?.error)
    reply(r.personas, body, !body?.error)
    await r.done
    for (const retry of [els.libraryRetry, els.personasRetry]) assert.equal(typeof retry.onclick, 'function')
    assert.equal(els.libraryList.innerHTML, '')
    assert.equal(els.personasList.innerHTML, '')
  }
  const r = start('red')
  reply(r.tracks, { tracks: [] })
  reply(r.personas, { personas: [] })
  await r.done
  assert.match(els.libraryList.innerHTML, /No saved tracks yet/)
  assert.match(els.personasList.innerHTML, /No personas yet/)
  assert.match(els.topPlayedList.innerHTML, /No plays yet/)
  assert.equal(els.libraryCount.textContent, '0')
  assert.equal(els.personasCount.textContent, '0')
  assert.equal(els.libraryStatus.textContent, '')
  assert.equal(els.personasStatus.textContent, '')
})

test('late A → B → A responses, including a delayed JSON body, cannot repaint or report failure', async () => {
  const { start, els } = fixture()
  const first = start('red')
  let finish
  first.tracks.resolve({ ok: true, json: () => new Promise(resolve => { finish = resolve }) })
  await tick()
  const blue = start('blue')
  await good(start('red'), 'current')
  await good(blue, 'old')
  finish({ tracks: [{ id: 'old', title: 'old' }] })
  first.personas.reject(new Error('offline'))
  await first.done
  assert.match(els.libraryList.innerHTML, /Track current/)
  assert.match(els.topPlayedList.innerHTML, /Track current/)
  assert.match(els.personasList.innerHTML, /Persona current/)
  assert.equal(els.personasStatus.textContent, '')
  assert.equal(els.libraryStatus.textContent, '')
})

test('same-profile refresh keeps last good data on failure and clears invalid choices on success', async () => {
  const { app, start, els, requests } = fixture()
  await good(start('blue'), 'blue')
  for (const select of [els.personaSelect, els.duetPersonaA, els.duetPersonaB]) select.value = 'pick-blue'
  const r = start('blue')
  reply(r.tracks, { error: 'synthetic' }, false)
  r.personas.reject(new Error('offline'))
  await r.done
  assert.match(els.libraryStatus.textContent, /last results/)
  assert.match(els.personasStatus.textContent, /last results/)
  assert.match(els.topPlayedList.innerHTML, /Track blue/)
  assert.match(els.personasList.innerHTML, /Persona blue/)
  await good(start('blue'), 'blue')
  for (const select of [els.personaSelect, els.duetPersonaA, els.duetPersonaB]) assert.equal(select.value, 'pick-blue')
  const pending = app.refreshPersonas()
  reply(requests.at(-1), { personas: [] })
  await pending
  for (const select of [els.personaSelect, els.duetPersonaA, els.duetPersonaB]) assert.equal(select.value, '')
  assert.equal(els.personaSelection.textContent, '')
  assert.match(els.libraryList.innerHTML, /Track blue/)
})

test('the persona button precedes Delete and updates its own panel without touching generation status', async () => {
  const { start, els, app } = fixture()
  const action = { textContent: '' }
  const pick = {
    dataset: { persona: 'pick-blue' },
    addEventListener(name, listener) { this[name] = listener },
    setAttribute(name, value) { this[name] = value },
    querySelector() { return action }
  }
  els.personasList.querySelectorAll = selector => selector === '.persona-pick' ? [pick] : []
  els.personasList.contains = button => button === pick
  els.generateStatus = { textContent: 'Pending draft' }
  await good(start('blue'), 'blue')
  assert.match(els.personasList.innerHTML,
    /<button type="button" class="persona-pick"[^>]+aria-label="Select Persona blue"[\s\S]*?<\/button>\s*<button [^>]+aria-label="Delete Persona blue"/)
  pick.click()
  assert.equal(els.personaSelect.value, 'pick-blue')
  assert.equal(pick['aria-pressed'], 'true')
  assert.equal(action.textContent, 'Selected')
  assert.match(els.personaSelection.textContent, /Persona blue/)
  assert.equal(els.generateStatus.textContent, 'Pending draft')
  pick.click()
  assert.equal(els.personaSelect.value, '')
  assert.equal(pick['aria-pressed'], 'false')
  assert.equal(action.textContent, 'Select')
  pick.click()
  assert.equal(els.personaSelect.value, 'pick-blue')
  els.personaSelect.value = ''
  app.updatePersonaModeNote()
  assert.equal(pick['aria-pressed'], 'false')
  assert.equal(els.personaSelection.textContent, '')
})

test('invalid rows or an error body with an empty fallback do not replace good data', async () => {
  const { app, start, els } = fixture()
  await good(start('blue'), 'blue')
  const invalid = start('blue')
  reply(invalid.tracks, { tracks: [{ id: 'bad', title: 12 }] })
  reply(invalid.personas, { personas: [{ id: 'bad', name: 'No selection ID' }] })
  await invalid.done
  const fallback = start('blue')
  reply(fallback.tracks, { error: 'failed', tracks: [] })
  reply(fallback.personas, { error: 'failed', personas: [] })
  await fallback.done
  assert(app.rows().every(rows => rows[0]?.id === 'blue'))
  assert.match(els.libraryList.innerHTML, /Track blue/)
  assert.match(els.personasList.innerHTML, /Persona blue/)
  assert.match(els.libraryStatus.textContent, /last results/)
  assert.match(els.personasStatus.textContent, /last results/)
})

test('retry is independent and ignores a second activation, then hands focus back only if still there', async () => {
  const { start, doc, els, requests } = fixture()
  const r = start('blue')
  reply(r.tracks, { tracks: [{ id: 'blue', title: 'Track blue' }] })
  r.personas.reject(new Error('offline'))
  await r.done
  const retry = els.personasRetry
  doc.activeElement = retry
  const firstClick = retry.onclick
  firstClick()
  firstClick()
  assert.equal(requests.length, 3)
  assert.equal(requests[2].url, 'fixture/list-personas?profile=blue')
  assert.equal(retry['aria-disabled'], 'true')
  requests[2].reject(new Error('offline'))
  await tick()
  assert.equal(doc.activeElement, retry)
  assert.equal(retry['aria-disabled'], undefined)
  retry.onclick()
  reply(requests[3], { personas: [] })
  await tick()
  assert.equal(doc.activeElement, 'personas-title')
  assert(retry.classList.has('hidden'))
  assert.match(els.libraryList.innerHTML, /Track blue/)
})

test('a retry in a newly hidden view never requests heading focus', async () => {
  const { start, doc, els, requests, layoutEl } = fixture()
  const r = start('blue')
  reply(r.tracks, { tracks: [] })
  r.personas.reject(new Error('offline'))
  await r.done
  doc.activeElement = els.personasRetry
  els.personasRetry.onclick()
  layoutEl.dataset.view = 'create'
  reply(requests[2], { personas: [] })
  await tick()
  assert.notEqual(doc.activeElement, 'personas-title')
  assert.equal(els.personasStatus.textContent, '')
})

test('leaving during retry and navigating back to the same profile rejects stale success and stale failure', async () => {
  const { start, doc, els, requests } = fixture()
  const r = start('blue')
  r.tracks.reject(new Error('offline'))
  r.personas.reject(new Error('offline'))
  await r.done
  const click = els.libraryRetry.onclick
  click()
  els.personasRetry.onclick()
  doc.activeElement = 'another-view'
  await good(start('red'), 'red')
  await good(start('blue'), 'returned')
  click()
  assert.equal(requests.length, 8)
  reply(requests[2], { tracks: [{ id: 'old', title: 'old' }] })
  requests[3].reject(new Error('offline'))
  await tick()
  assert.match(els.libraryList.innerHTML, /Track returned/)
  assert.match(els.personasList.innerHTML, /Persona returned/)
  assert.equal(els.personasStatus.textContent, '')
  assert.equal(doc.activeElement, 'another-view')
})

test('one malformed row cannot hide unrelated tracks and personas', async () => {
  const { app, start, els } = fixture()
  const r = start('blue')
  reply(r.tracks, { tracks: [
    { id: 'ok', title: 'Good', play_count: 3, music_brief: { duet: { pair_id: 7 } } },
    { id: 'bad', title: 3 }, null,
  ] })
  reply(r.personas, { personas: [
    { id: 'good', name: 'Pear', persona_id: 'p1' },
    { id: 'bad', name: null, persona_id: null },
  ] })
  await r.done
  assert.equal(app.rows()[0].length, 1)
  assert.equal(app.rows()[1].length, 1)
  assert.match(els.libraryList.innerHTML, /Good/)
  assert.match(els.libraryList.innerHTML, /Duet pair 7/)
  assert.match(els.topPlayedList.innerHTML, /Good/)
  assert.match(els.personaSelect.innerHTML, /Pear/)
  assert.match(els.libraryStatus.textContent, /2 tracks/)
  assert.match(els.personasStatus.textContent, /1 persona/)
  await good(start('red'), 'red')
  assert.equal(els.libraryStatus.textContent, '')
  assert.equal(els.personasStatus.textContent, '')
})

test('confirm selection only after a readable save on the same profile', async () => {
  const { app, start, els, requests } = fixture()
  await good(start('blue'), 'blue')
  const saved = app.selectSavedPersona('blue', 'p2', '')
  reply(requests.at(-1), { personas: [{id:'fresh', name:'Fresh', persona_id:'p2'}] })
  assert.equal(await saved, true)
  assert.equal(els.personaSelect.value, 'p2')
  const failed = app.selectSavedPersona('blue', 'p3', 'p2')
  requests.at(-1).reject(new Error('offline'))
  assert.equal(await failed, false)
  assert.equal(els.personaSelect.value, 'p2')
  const stale = app.selectSavedPersona('blue', 'p4', 'p2')
  const old = requests.at(-1)
  await good(start('red'), 'red')
  reply(old, { personas: [{id:'old', name:'Old', persona_id:'p4'}] })
  assert.equal(await stale, false)
  assert.equal(els.personaSelect.value, '')
  const count = requests.length
  assert.equal(await app.selectSavedPersona('blue', 'p4', ''), false)
  assert.equal(requests.length, count)
})

test('a delayed save completion does not change a newer manual selection', async () => {
  const { app, start, els, requests } = fixture()
  await good(start('blue'), 'blue')
  const saved = app.selectSavedPersona('blue', 'p2', '')
  els.personaSelect.value = 'pick-blue'
  reply(requests.at(-1), { personas: [
    {id:'blue', name:'Blue', persona_id:'pick-blue'},
    {id:'fresh', name:'Fresh', persona_id:'p2'},
  ] })
  assert.equal(await saved, false)
  assert.equal(els.personaSelect.value, 'pick-blue')
})


for (const voice of [false, true]) {
  for (const result of ['read', 'offline', 'switched', 'returned']) {
    test(`${voice ? 'voice' : 'persona'} save with ${result} result reports the actual selection`, async () => {
      const { app, start, els, requests } = fixture(true)
      await good(start('blue'), 'blue')
      els.voiceIdInput.value = 'p2'
      els.voiceNameInput.value = els.personaName.value = 'New'
      els.personaDescription.value = 'Example'
      els.personaStart.value = '1'
      els.personaEnd.value = '12'
      const save = voice ? app.handleRegisterVoice() : app.handleSavePersona()
      const post = requests.at(-1)
      assert.equal(post.body.profile, 'blue')
      assert.equal(post.body.name, 'New')
      const switched = ['switched', 'returned'].includes(result)
      if (switched) await good(start('red'), 'red')
      if (result === 'returned') await good(start('blue'), 'returned')
      const count = requests.length
      reply(post, { persona: { persona_id: 'p2' } })
      await tick()
      if (switched) assert.equal(requests.length, count)
      else if (result === 'offline') requests.at(-1).reject(new Error('offline'))
      else reply(requests.at(-1), { personas: [{ id: 'fresh', name: 'New', persona_id: 'p2' }] })
      await save
      const status = (voice ? els.voiceRegisterStatus : els.generateStatus).textContent
      if (switched) assert.equal(status, '')
      else {
        assert.match(status, /saved/)
        assert.equal(status.includes('Selected for next generation'), result === 'read')
      }
      assert.equal(els.personaFormStatus.textContent, '')
      assert.equal(els.personaSelect.value, result === 'read' ? 'p2' : '')
      assert.equal((voice ? els.voiceRegisterBtn : els.personaFormSave).disabled, false)
    })
  }
}
