// JamSounds frontend logic
// All API calls go through /.netlify/functions/*

const API = '/.netlify/functions';
const PROFILE_KEY = 'jamsounds.activeProfile';
const DEFAULT_PROFILE = 'jimmy';
// An in-flight generation is written here the instant Suno hands back a taskId,
// so a reload / crash / misclick can never orphan a paid generation. Cleared
// once every version of that task is safely in the library.
const PENDING_KEY = 'jamsounds.pendingGeneration';
const PENDING_MAX_AGE_MS = 2 * 60 * 60 * 1000; // Suno tasks expire long before this
// Rolling log of every taskId we've ever been handed, newest first, capped at 30
// and NEVER auto-cleared. PENDING_KEY tracks only the single in-flight generation
// and is deliberately cleared on success; this is the backstop for everything it
// can't cover — a duet's two parallel tasks, a generation abandoned past
// PENDING_MAX_AGE_MS, a task orphaned by a failed save. Read it from the console
// with jamsoundsTaskHistory().
const TASK_HISTORY_KEY = 'jamsounds.taskHistory';
const TASK_HISTORY_MAX = 30;
// Models that accept `duration`. The V6 series plus V5_5 — everything older
// rejects the whole request if `duration` is present. generate-music.js keeps
// its own copy of this list, since a stale saved brief can bypass the UI.
const DURATION_MODELS = ['V6', 'V6_WILD', 'V6_MINI', 'V5_5'];

/** Returns the currently selected profile slug, e.g. 'jimmy' or 'courtney'. */
function getProfile() {
  return (localStorage.getItem(PROFILE_KEY) || DEFAULT_PROFILE).toLowerCase();
}

/** Sets the active profile. Caller is responsible for refreshing UI/state. */
function setProfile(slug) {
  localStorage.setItem(PROFILE_KEY, (slug || DEFAULT_PROFILE).toLowerCase());
}

// ---------- Pending-generation persistence ----------
// Credits are spent the moment Suno accepts the request. From that instant the
// taskId is the only handle on the result — sunoapi.org has no endpoint that
// lists your generations, so a lost taskId is a lost song. Persist immediately.

function persistPending(p) {
  try { localStorage.setItem(PENDING_KEY, JSON.stringify(p)); } catch (e) { /* quota / private mode — non-fatal */ }
}

function readPending() {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}

/** Clears the pending record, but only if it belongs to `taskId` (omit to force). */
function clearPending(taskId) {
  const p = readPending();
  if (!taskId || !p || p.taskId === taskId) {
    try { localStorage.removeItem(PENDING_KEY); } catch (e) { /* non-fatal */ }
  }
  if (pendingGeneration && (!taskId || pendingGeneration.taskId === taskId)) pendingGeneration = null;
}

/** The snapshot for `taskId`, or null if we don't have one (e.g. an old session). */
function snapshotFor(taskId) {
  if (pendingGeneration && pendingGeneration.taskId === taskId) return pendingGeneration.payload || null;
  const p = readPending();
  return (p && p.taskId === taskId && p.payload) ? p.payload : null;
}

function readTaskHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem(TASK_HISTORY_KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch (e) { return []; }
}

/**
 * Logs a taskId the instant Suno returns it. Fire-and-forget: never throws, and
 * never blocks the generation path it sits in.
 */
function recordTaskHistory(taskId, meta = {}) {
  if (!taskId) return;
  const entry = { taskId, startedAt: new Date().toISOString(), profile: getProfile(), ...meta };
  try {
    const hist = readTaskHistory();
    hist.unshift(entry);
    localStorage.setItem(TASK_HISTORY_KEY, JSON.stringify(hist.slice(0, TASK_HISTORY_MAX)));
  } catch (e) { /* quota / private mode — non-fatal */ }
  console.log(`[JamSounds] task ${taskId} started (${entry.title || 'untitled'})`);
}

// Manual recovery hatch: jamsoundsTaskHistory() in the browser console prints
// every taskId this browser has seen, so a lost generation can be fetched by hand.
window.jamsoundsTaskHistory = () => {
  const hist = readTaskHistory();
  console.table(hist);
  return hist;
};

/** True while a generation is running or its results are still being saved. */
function generationInFlight() {
  return !!(activeGenerationTaskId && (pollingTimer || autosaveRunning));
}

const els = {
  profileSelect: document.getElementById('profile-select'),
  projectBrief: document.getElementById('project-brief'),
  translateBtn: document.getElementById('translate-btn'),
  translateStatus: document.getElementById('translate-status'),
  soundsLike: document.getElementById('sounds-like'),
  soundsLikeBtn: document.getElementById('sounds-like-btn'),
  soundsLikeStatus: document.getElementById('sounds-like-status'),
  dropZone: document.getElementById('drop-zone'),
  dropZoneLabel: document.getElementById('drop-zone-label'),
  refFile: document.getElementById('ref-file'),
  refLoaded: document.getElementById('ref-loaded'),
  refName: document.getElementById('ref-name'),
  refSize: document.getElementById('ref-size'),
  refPreview: document.getElementById('ref-preview'),
  refClear: document.getElementById('ref-clear'),
  refStatus: document.getElementById('ref-status'),
  audioWeightSlider: document.getElementById('audio-weight-slider'),
  audioWeightOut: document.getElementById('audio-weight-out'),
  addVocalsBtn: document.getElementById('add-vocals-btn'),
  addInstrumentalBtn: document.getElementById('add-instrumental-btn'),
  title: document.getElementById('title'),
  model: document.getElementById('model'),
  style: document.getElementById('style'),
  boostStyleBtn: document.getElementById('boost-style-btn'),
  durationEnabled: document.getElementById('duration-enabled'),
  duration: document.getElementById('duration'),
  durationOut: document.getElementById('duration-out'),
  durationNote: document.getElementById('duration-note'),
  prompt: document.getElementById('prompt'),
  instrumental: document.getElementById('instrumental'),
  negativeTags: document.getElementById('negative-tags'),
  vocalGender: document.getElementById('vocal-gender'),
  styleWeight: document.getElementById('style-weight'),
  weirdness: document.getElementById('weirdness'),
  audioWeight: document.getElementById('audio-weight'),
  personaSelect: document.getElementById('persona-select'),
  personaModeNote: document.getElementById('persona-mode-note'),
  voiceIdInput: document.getElementById('voice-id-input'),
  voiceNameInput: document.getElementById('voice-name-input'),
  voiceRegisterBtn: document.getElementById('voice-register-btn'),
  voiceRegisterStatus: document.getElementById('voice-register-status'),
  extendBtn: document.getElementById('extend-btn'),
  wavBtn: document.getElementById('wav-btn'),
  stemsBtn: document.getElementById('stems-btn'),
  lyricsBtn: document.getElementById('lyrics-btn'),
  trackToolsStatus: document.getElementById('track-tools-status'),
  stemsList: document.getElementById('stems-list'),
  duetMode: document.getElementById('duet-mode'),
  duetFields: document.getElementById('duet-fields'),
  duetNameA: document.getElementById('duet-name-a'),
  duetNameB: document.getElementById('duet-name-b'),
  duetPersonaA: document.getElementById('duet-persona-a'),
  duetPersonaB: document.getElementById('duet-persona-b'),
  duetGenderA: document.getElementById('duet-gender-a'),
  duetGenderB: document.getElementById('duet-gender-b'),
  generateBtn: document.getElementById('generate-btn'),
  generateLabel: document.getElementById('generate-label'),
  generateStatus: document.getElementById('generate-status'),
  creditsPill: document.getElementById('credits-pill'),
  tracksPill: document.getElementById('tracks-pill'),
  playerEmpty: document.getElementById('player-empty'),
  player: document.getElementById('player'),
  playerTitle: document.getElementById('player-title'),
  playerMeta: document.getElementById('player-meta'),
  audioEl: document.getElementById('audio-el'),
  saveBtn: document.getElementById('save-btn'),
  savePersonaBtn: document.getElementById('save-persona-btn'),
  downloadLink: document.getElementById('download-link'),
  libraryList: document.getElementById('library-list'),
  libraryCount: document.getElementById('library-count'),
  libraryStatus: document.getElementById('library-status'),
  libraryRetry: document.getElementById('library-retry'),
  topPlayedList: document.getElementById('top-played-list'),
  topPlayedCount: document.getElementById('top-played-count'),
  personasList: document.getElementById('personas-list'),
  personasCount: document.getElementById('personas-count'),
  personasStatus: document.getElementById('personas-status'),
  personasRetry: document.getElementById('personas-retry'),
  personaSelection: document.getElementById('persona-selection'),
  personaForm: document.getElementById('persona-form'),
  personaName: document.getElementById('persona-name'),
  personaDescription: document.getElementById('persona-description'),
  personaStart: document.getElementById('persona-start'),
  personaEnd: document.getElementById('persona-end'),
  personaFormSave: document.getElementById('persona-form-save'),
  personaFormCancel: document.getElementById('persona-form-cancel'),
  personaFormStatus: document.getElementById('persona-form-status'),
  publishBtn: document.getElementById('publish-btn'),
  publishModal: document.getElementById('publish-modal'),
  publishSource: document.getElementById('publish-source'),
  publishAlbum: document.getElementById('publish-album'),
  publishNewAlbumFields: document.getElementById('publish-new-album-fields'),
  publishNewName: document.getElementById('publish-new-name'),
  publishNewSlugPreview: document.getElementById('publish-new-slug-preview'),
  publishNewYear: document.getElementById('publish-new-year'),
  publishNewDesc: document.getElementById('publish-new-desc'),
  publishPositionMode: document.getElementById('publish-position-mode'),
  publishPositionN: document.getElementById('publish-position-n'),
  publishDisplayTitle: document.getElementById('publish-display-title'),
  publishTrackType: document.getElementById('publish-track-type'),
  publishLyrics: document.getElementById('publish-lyrics'),
  publishSubmit: document.getElementById('publish-submit'),
  publishStatus: document.getElementById('publish-status'),
};

// ---------- Branded dialogs (in place of alert / confirm / prompt) ----------
// App icon, a title, Cancel and a named action. Cancel has focus first on a
// destructive one, Escape cancels, and focus goes back where it came from.

const askEls = {
  dlg: document.getElementById('ask'),
  form: document.getElementById('ask-form'),
  title: document.getElementById('ask-title'),
  body: document.getElementById('ask-body'),
  field: document.getElementById('ask-field'),
  fieldLabel: document.getElementById('ask-field-label'),
  input: document.getElementById('ask-input'),
  yes: document.getElementById('ask-yes'),
  no: document.getElementById('ask-no'),
};

// One <dialog> serves every request, so requests queue (first in, first out):
// a notice that fires while a confirm is open waits until the confirm is
// answered, and each request resolves only its own promise. Listeners are
// added per request and removed when it settles; a settled request ignores
// any late event. A dialog shown straight after another closes ignores
// activation (click, submit, Enter/Space) for ASK_ARM_MS, so the second half
// of a double-click or a repeated Enter can't answer it; Escape still cancels.
const askQueue = [];
let askActive = null;
const ASK_ARM_MS = 300;

function openAsk(opts) {
  return new Promise((resolve) => {
    askQueue.push({ opts, resolve });
    pumpAsk();
  });
}

function pumpAsk(handoff = false) {
  if (askActive || !askQueue.length) return;
  const req = askQueue.shift();
  askActive = req;
  const { title, body = '', action, danger = true, cancel = true, field = null } = req.opts;
  const a = askEls;
  a.title.textContent = title;
  a.body.textContent = body;
  a.field.hidden = !field;
  if (field) { a.fieldLabel.textContent = field.label; a.input.value = field.value || ''; }
  a.yes.textContent = action;
  a.yes.className = `jl-btn ${danger ? 'jl-btn-danger' : 'jl-btn-primary'}`;
  a.no.hidden = !cancel;
  const back = document.activeElement;
  const armedAt = handoff ? performance.now() + ASK_ARM_MS : 0;
  const arming = () => performance.now() < armedAt;
  let settled = false;
  const done = (v) => {
    if (settled || askActive !== req) return;
    settled = true;
    a.form.removeEventListener('submit', onSubmit);
    a.no.removeEventListener('click', onNo);
    a.dlg.removeEventListener('cancel', onCancel);
    a.dlg.removeEventListener('keydown', onKey, true);
    if (a.dlg.open) a.dlg.close();
    askActive = null;
    if (back && back.focus && document.contains(back)) back.focus({ preventScroll: true });
    req.resolve(v);
    pumpAsk(true);
  };
  const onSubmit = (e) => { e.preventDefault(); if (arming()) return; done(field ? a.input.value : true); };
  const onNo = () => { if (arming()) return; done(field ? null : false); };
  const onCancel = (e) => { e.preventDefault(); done(field ? null : false); };
  const onKey = (e) => { if (arming() && (e.key === 'Enter' || e.key === ' ')) e.preventDefault(); };
  a.form.addEventListener('submit', onSubmit);
  a.no.addEventListener('click', onNo);
  a.dlg.addEventListener('cancel', onCancel);
  a.dlg.addEventListener('keydown', onKey, true);
  a.dlg.showModal();
  if (field) a.input.focus();
  else if (cancel && danger) a.no.focus();
  else a.yes.focus();
}

/** Branded confirm: resolves true only for the named action. */
function ask({ title, body, action, danger = true }) {
  return openAsk({ title, body, action, danger });
}

/** Branded notice: one button. */
function tell({ title, body }) {
  return openAsk({ title, body, action: 'OK', danger: false, cancel: false });
}

/** Branded prompt: resolves the text, or null when cancelled. */
function askText({ title, label, action, value = '' }) {
  return openAsk({ title, action, danger: false, field: { label, value } });
}

// ---------- Views (Library / Create / Personas) and Appearance ----------

const VIEWS = ['library', 'create', 'personas'];
const layoutEl = document.getElementById('layout');

function currentView() {
  const v = (location.hash.match(/^#\/(\w+)/) || [])[1];
  return VIEWS.includes(v) ? v : 'library';
}

function applyView() {
  const v = currentView();
  const changed = layoutEl.dataset.view !== v;
  layoutEl.dataset.view = v;
  document.querySelectorAll('#views [data-view]').forEach(a => {
    if (a.dataset.view === v) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  if (changed) window.scrollTo(0, 0);
}
window.addEventListener('hashchange', applyView);
applyView();

const lookDlg = document.getElementById('look');
document.getElementById('look-btn').addEventListener('click', () => lookDlg.showModal());
document.getElementById('look-close').addEventListener('click', () => lookDlg.close());

let jamplaysAlbums = []; // cached from list-jamplays-albums
let publishContextTrack = null; // the saved-library row currently being published

let currentResults = null; // [{audio_url, image_url, title, duration, ...}, {...}]
// currentTaskId = the task backing whatever is in the PLAYER right now. It changes
// when you open a saved library track, so it must never be used to decide whether a
// generation is still ours to poll or to save.
let currentTaskId = null;
// activeGenerationTaskId = the task actually generating on Suno's side. Only a NEW
// generation supersedes it. Keeping these separate is what stops a library click
// from silently killing an in-flight poll.
let activeGenerationTaskId = null;
// Exact payload sent to Suno for the in-flight task, captured at request time.
// Saves read from this, never from the live form — the form can be overwritten
// (by a library click, an edit, a reload) between Generate and save.
let pendingGeneration = null; // { taskId, payload, startedAt, profile }
let activeVersion = 0;
let pollingTimer = null;
let savedTracks = [];
let savedPersonas = [];
let personaProfileRevision = 0;
const profileLists = {
  tracks: { revision: 0, status: els.libraryStatus, retry: els.libraryRetry, view: 'library' },
  personas: { revision: 0, status: els.personasStatus, retry: els.personasRetry, view: 'personas' },
};
let referenceUploadUrl = null; // public URL of uploaded MP3 reference (if any)
let autosavedIds = new Set(); // suno_audio_ids already autosaved for the current generation
let autosaveRunning = false;
let activeLibraryTrackId = null; // js_tracks.id of the saved track currently in the player
let playLoggedForCurrent = false; // ensures one log per track-load (no pause/resume spam)

// ---------- Init ----------

async function init() {
  // Profile dropdown must populate before library/personas, so per-profile
  // fetches use the right value on first paint.
  await refreshProfiles();
  if (els.profileSelect) {
    els.profileSelect.addEventListener('change', handleProfileChange);
  }

  await Promise.all([refreshCredits(), refreshLibrary(), refreshPersonas()]);

  els.translateBtn.addEventListener('click', handleTranslate);
  els.soundsLikeBtn.addEventListener('click', handleSoundsLike);
  els.generateBtn.addEventListener('click', handleGenerate);
  els.saveBtn.addEventListener('click', handleSave);
  if (els.savePersonaBtn) els.savePersonaBtn.addEventListener('click', openPersonaForm);
  if (els.personaFormSave) els.personaFormSave.addEventListener('click', handleSavePersona);
  if (els.personaFormCancel) els.personaFormCancel.addEventListener('click', closePersonaForm);

  // Reference MP3 upload — drag/drop + file picker
  els.dropZone.addEventListener('click', () => els.refFile.click());
  els.refFile.addEventListener('change', e => e.target.files[0] && handleReferenceFile(e.target.files[0]));
  els.dropZone.addEventListener('dragover', e => { e.preventDefault(); els.dropZone.classList.add('dragover'); });
  els.dropZone.addEventListener('dragleave', () => els.dropZone.classList.remove('dragover'));
  els.dropZone.addEventListener('drop', e => {
    e.preventDefault();
    els.dropZone.classList.remove('dragover');
    if (e.dataTransfer.files[0]) handleReferenceFile(e.dataTransfer.files[0]);
  });
  els.refClear.addEventListener('click', clearReference);
  els.audioWeightSlider.addEventListener('input', () => {
    els.audioWeightOut.textContent = parseFloat(els.audioWeightSlider.value).toFixed(2);
  });
  if (els.addVocalsBtn) els.addVocalsBtn.addEventListener('click', handleAddVocals);
  if (els.addInstrumentalBtn) els.addInstrumentalBtn.addEventListener('click', handleAddInstrumental);

  // Length slider — Suno only accepts `duration` on the V6 series and V5_5, so
  // the control follows the model dropdown and disables itself on anything older.
  if (els.duration) {
    els.duration.addEventListener('input', updateDurationUI);
    els.durationEnabled.addEventListener('change', updateDurationUI);
    els.model.addEventListener('change', updateDurationUI);
    updateDurationUI();
  }

  if (els.boostStyleBtn) els.boostStyleBtn.addEventListener('click', handleBoostStyle);
  if (els.personaSelect) els.personaSelect.addEventListener('change', updatePersonaModeNote);
  if (els.voiceRegisterBtn) els.voiceRegisterBtn.addEventListener('click', handleRegisterVoice);

  // Post-generation track tools
  if (els.extendBtn) els.extendBtn.addEventListener('click', handleExtend);
  if (els.wavBtn) els.wavBtn.addEventListener('click', handleConvertWav);
  if (els.stemsBtn) els.stemsBtn.addEventListener('click', handleSeparateStems);
  if (els.lyricsBtn) els.lyricsBtn.addEventListener('click', handleTimestampedLyrics);

  // Duet mode toggle — reveal/hide voice fields and update credit label.
  if (els.duetMode) {
    els.duetMode.addEventListener('change', () => {
      els.duetFields.classList.toggle('hidden', !els.duetMode.checked);
      updateGenerateLabel();
    });
  }

  document.querySelectorAll('.version-btn').forEach(btn => {
    btn.addEventListener('click', () => switchVersion(parseInt(btn.dataset.version, 10)));
  });

  // Log a play the first time audio starts for the currently-loaded library
  // track. Only saved library tracks (those with a js_tracks.id) are tracked;
  // freshly-generated tracks aren't counted until they're saved.
  if (els.audioEl) {
    els.audioEl.addEventListener('play', () => {
      if (!activeLibraryTrackId || playLoggedForCurrent) return;
      playLoggedForCurrent = true;
      logPlay(activeLibraryTrackId);
    });
  }

  // Publish-to-JamPlays handlers
  if (els.publishBtn) els.publishBtn.addEventListener('click', openPublishModalFromPlayer);
  document.querySelectorAll('[data-publish-close]').forEach(el => el.addEventListener('click', closePublishModal));
  if (els.publishAlbum) els.publishAlbum.addEventListener('change', onPublishAlbumChange);
  if (els.publishPositionMode) els.publishPositionMode.addEventListener('change', updatePositionUI);
  if (els.publishNewName) els.publishNewName.addEventListener('input', () => {
    const slug = slugifyClient(els.publishNewName.value);
    els.publishNewSlugPreview.textContent = `URL: jamplays.netlify.app/${slug || '—'}/`;
  });
  if (els.publishSubmit) els.publishSubmit.addEventListener('click', handlePublishSubmit);

  // Prefetch JamPlays albums in the background so the modal opens fast
  refreshJamplaysAlbums();

  // Last, once the UI is wired: reclaim any generation that was in flight when
  // this page last closed. Not awaited — recovery shouldn't block first paint.
  resumePendingGeneration();
}

// ---------- Profiles ----------

async function refreshProfiles() {
  if (!els.profileSelect) return;
  try {
    const res = await fetch(`${API}/list-profiles`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'list-profiles failed');
    const profiles = data.profiles || [];

    const active = getProfile();
    // Make sure the active slug is one of the known profiles; if not, fall back.
    const known = new Set(profiles.map(p => p.name));
    const finalActive = known.has(active) ? active : DEFAULT_PROFILE;
    setProfile(finalActive);

    const opts = profiles.map(p =>
      `<option value="${p.name}">${escapeHtml(p.display_name || p.name)}</option>`
    ).join('');
    els.profileSelect.innerHTML = opts + `<option value="__new__">+ New profile…</option>`;
    els.profileSelect.value = finalActive;
  } catch (e) {
    console.warn('refreshProfiles failed', e);
  }
}

async function handleProfileChange(e) {
  const picked = e.target.value;

  if (picked === '__new__') {
    const name = await askText({ title: 'New profile', label: 'Name', action: 'Create profile' });
    if (!name || !name.trim()) {
      // Cancelled — restore previous selection
      e.target.value = getProfile();
      return;
    }
    try {
      const res = await fetch(`${API}/list-profiles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: name.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'create profile failed');
      await refreshProfiles();
      // Switch into the newly created profile
      setProfile(data.profile.name);
      els.profileSelect.value = data.profile.name;
      await reloadProfileScopedData();
    } catch (err) {
      tell({ title: 'Could not create profile', body: err.message });
      e.target.value = getProfile();
    }
    return;
  }

  setProfile(picked);
  await reloadProfileScopedData();
}

/** Re-fetch everything that's scoped to a profile after a switch. */
async function reloadProfileScopedData() {
  // Clear the player + any stale state tied to the previous profile's library.
  activeLibraryTrackId = null;
  playLoggedForCurrent = false;
  await Promise.all([refreshLibrary(), refreshPersonas()]);
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

async function logPlay(trackId) {
  try {
    const res = await fetch(`${API}/log-play`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: trackId }),
    });
    if (!res.ok) throw new Error(`log-play ${res.status}`);
    const data = await res.json();
    // Update the in-memory row so the badge bumps immediately without a full refetch.
    const t = savedTracks.find(x => x.id === trackId);
    if (t) {
      t.play_count = data.play_count;
      t.last_played_at = new Date().toISOString();
      renderLibrary();
      renderTopPlayed();
    }
  } catch (e) {
    console.warn('logPlay failed', e);
  }
}

// ---------- Credits ----------

async function refreshCredits() {
  try {
    const res = await fetch(`${API}/get-credits`);
    const data = await res.json();
    if (data.credits != null) {
      els.creditsPill.textContent = `${data.credits} credits`;
    }
  } catch (e) {
    console.error('credits', e);
    els.creditsPill.textContent = 'credits ?';
  }
}

// ---------- Translate brief ----------

async function handleTranslate() {
  const brief = els.projectBrief.value.trim();
  if (!brief) {
    setStatus(els.translateStatus, 'Type a project description first.', 'error');
    return;
  }

  els.translateBtn.disabled = true;
  setStatus(els.translateStatus, 'Asking Claude...', '');

  try {
    const res = await fetch(`${API}/translate-brief`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ brief }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Translation failed');

    if (data.title) els.title.value = data.title;
    if (data.style) els.style.value = data.style;
    if (data.prompt) els.prompt.value = data.prompt;
    if (data.instrumental != null) els.instrumental.value = String(!!data.instrumental);
    if (data.negativeTags) els.negativeTags.value = data.negativeTags;
    if (data.vocalGender) els.vocalGender.value = data.vocalGender;

    setStatus(els.translateStatus, 'Filled. Edit anything before generating.', 'success');
  } catch (e) {
    setStatus(els.translateStatus, `Error: ${e.message}`, 'error');
  } finally {
    els.translateBtn.disabled = false;
  }
}

// ---------- Sounds like (reference song) ----------

async function handleSoundsLike() {
  const query = els.soundsLike.value.trim();
  if (!query) {
    setStatus(els.soundsLikeStatus, 'Type a song name (e.g. "Dylan LeBlanc Coyote").', 'error');
    return;
  }

  els.soundsLikeBtn.disabled = true;
  setStatus(els.soundsLikeStatus, 'Looking up on Last.fm...', '');

  try {
    const res = await fetch(`${API}/sounds-like`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Sounds-like failed');

    if (data.style) els.style.value = data.style;
    if (data.vocalGender) els.vocalGender.value = data.vocalGender;

    const ref = data.reference || {};
    const refText = ref.name && ref.artist
      ? `Matched: "${ref.name}" by ${ref.artist}. Style filled in. ${data.notes || ''}`
      : 'Style filled in.';
    setStatus(els.soundsLikeStatus, refText, 'success');
  } catch (e) {
    setStatus(els.soundsLikeStatus, `Error: ${e.message}`, 'error');
  } finally {
    els.soundsLikeBtn.disabled = false;
  }
}

// ---------- Reference MP3 upload ----------

async function handleReferenceFile(file) {
  if (!file.type.startsWith('audio/')) {
    setStatus(els.refStatus, 'Please choose an audio file (MP3).', 'error');
    return;
  }
  if (file.size > 6 * 1024 * 1024) {
    setStatus(els.refStatus, `${(file.size/1024/1024).toFixed(1)}MB is over the 6MB limit. Trim to a 30-60s clip.`, 'error');
    return;
  }

  setStatus(els.refStatus, `Uploading ${file.name}...`, '');
  els.dropZoneLabel.textContent = 'Uploading…';

  try {
    const res = await fetch(`${API}/upload-reference`, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/mpeg' },
      body: file,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Upload failed');

    referenceUploadUrl = data.publicUrl;
    els.refName.textContent = file.name;
    els.refSize.textContent = `(${(data.sizeBytes/1024/1024).toFixed(2)}MB)`;
    els.refPreview.src = data.publicUrl;
    els.refLoaded.classList.remove('hidden');
    els.dropZone.classList.add('loaded');
    els.dropZoneLabel.textContent = 'Reference loaded';
    setStatus(els.refStatus, 'Reference uploaded. Suno will mimic its feel when you Generate.', 'success');
    updateGenerateLabel();
  } catch (e) {
    setStatus(els.refStatus, `Error: ${e.message}`, 'error');
    els.dropZoneLabel.textContent = 'Choose or drop an MP3';
    referenceUploadUrl = null;
  }
}

function clearReference() {
  referenceUploadUrl = null;
  els.refFile.value = '';
  els.refPreview.src = '';
  els.refLoaded.classList.add('hidden');
  els.dropZone.classList.remove('loaded');
  els.dropZoneLabel.textContent = 'Choose or drop an MP3';
  setStatus(els.refStatus, '', '');
  updateGenerateLabel();
}

function updateGenerateLabel() {
  const duet = els.duetMode && els.duetMode.checked;
  if (referenceUploadUrl) {
    els.generateLabel.textContent = duet
      ? 'Generate duet from MP3 reference · ~20 credits'
      : 'Generate from MP3 reference · ~10 credits';
  } else {
    els.generateLabel.textContent = duet
      ? 'Generate duet · ~16 credits'
      : 'Generate · ~8 credits';
  }
}

// ---------- Generate ----------

async function handleGenerate() {
  if (els.duetMode && els.duetMode.checked) {
    return handleGenerateDuet();
  }
  const payload = collectPayload();
  if (!payload.style || !payload.title) {
    setStatus(els.generateStatus, 'Style and title are required.', 'error');
    return;
  }

  // Starting a second generation is the one action that genuinely abandons the
  // first — only one task can be tracked at a time, and its taskId is dropped.
  if (generationInFlight()) {
    const running = (pendingGeneration && pendingGeneration.payload && pendingGeneration.payload.title) || 'A track';
    if (!(await ask({
      title: `"${running}" is still generating`,
      body: "Starting a new generation abandons it. Those credits are already spent and it can't be recovered.",
      action: 'Start anyway',
    }))) return;
  }

  els.generateBtn.disabled = true;
  setStatus(els.generateStatus, 'Submitting to Suno...', '');
  // Clear any stale state from a previous generation so a leftover poll
  // can't autosave the old tracks under this new task.
  if (pollingTimer) { clearTimeout(pollingTimer); pollingTimer = null; }
  currentResults = null;
  currentTaskId = null;
  activeGenerationTaskId = null;
  clearPending();
  activeLibraryTrackId = null;
  playLoggedForCurrent = false;
  autosavedIds = new Set();

  try {
    const res = await fetch(`${API}/generate-music`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Generation failed');
    if (!data.taskId) throw new Error('Suno did not return a taskId');

    recordTaskHistory(data.taskId, { mode: 'generate', title: payload.title });
    currentTaskId = data.taskId;
    activeGenerationTaskId = data.taskId;
    // Snapshot + persist BEFORE the first poll. Credits are already spent; from
    // here on the task survives a reload, a misclick, or a closed tab.
    pendingGeneration = {
      taskId: data.taskId,
      payload,
      startedAt: Date.now(),
      profile: getProfile(),
    };
    persistPending(pendingGeneration);

    setStatus(els.generateStatus, 'Task started. Polling for results...', '');
    pollForResults();
  } catch (e) {
    setStatus(els.generateStatus, `Error: ${e.message}`, 'error');
    els.generateBtn.disabled = false;
  }
}

function collectPayload() {
  const payload = {
    title: els.title.value.trim(),
    style: els.style.value.trim(),
    prompt: els.prompt.value.trim(),
    model: els.model.value,
    instrumental: els.instrumental.value === 'true',
    negativeTags: els.negativeTags.value.trim(),
    vocalGender: els.vocalGender.value || null,
    styleWeight: parseFloat(els.styleWeight.value) || null,
    weirdnessConstraint: parseFloat(els.weirdness.value) || null,
    projectBrief: els.projectBrief.value.trim(),
  };
  if (referenceUploadUrl) {
    payload.uploadUrl = referenceUploadUrl;
    payload.audioWeight = parseFloat(els.audioWeightSlider.value);
  } else {
    payload.audioWeight = parseFloat(els.audioWeight.value) || null;
  }
  if (durationEnabled()) payload.duration = parseInt(els.duration.value, 10);
  if (els.personaSelect && els.personaSelect.value) {
    payload.personaId = els.personaSelect.value;
    payload.personaModel = personaModelFor(els.personaSelect.value);
  }
  return payload;
}

/** style_persona for personas minted from a song, voice_persona for Suno Voices. */
function personaModelFor(personaId) {
  const p = savedPersonas.find(x => x.persona_id === personaId);
  return (p && p.persona_model) || 'style_persona';
}

/** True only when the length slider is on AND the model actually supports it. */
function durationEnabled() {
  return !!(els.duration && els.durationEnabled?.checked && DURATION_MODELS.includes(els.model.value));
}

function updateDurationUI() {
  const supported = DURATION_MODELS.includes(els.model.value);
  const on = !!els.durationEnabled.checked;

  els.durationEnabled.disabled = !supported;
  els.duration.disabled = !supported || !on;

  const secs = parseInt(els.duration.value, 10);
  els.durationOut.textContent = formatDuration(secs);

  if (!supported) {
    els.durationNote.textContent = 'Length needs a V6 model or V5.5 — switch models to use it. Suno will pick the length.';
  } else if (!on) {
    els.durationNote.textContent = 'Suno picks the length.';
  } else if (secs >= 300) {
    els.durationNote.textContent = 'Long generations are more likely to drift or repeat. Consider extending a shorter take instead.';
  } else {
    els.durationNote.textContent = '';
  }
}

function updatePersonaModeNote() {
  const id = els.personaSelect.value;
  const selected = savedPersonas.find(p => p.persona_id === id);
  const summary = selected ? `Selected for Create: ${selected.name}` : '';
  if (els.personaSelection.textContent !== summary) els.personaSelection.textContent = summary;
  els.personasList.querySelectorAll('.persona-pick').forEach(btn => {
    const pressed = btn.dataset.persona === id;
    btn.setAttribute('aria-pressed', String(pressed));
    btn.querySelector('.persona-action').textContent = pressed ? 'Selected' : 'Select';
  });
  if (!els.personaModeNote) return;
  if (!id) { els.personaModeNote.textContent = ''; return; }
  const model = personaModelFor(id);
  els.personaModeNote.textContent = model === 'voice_persona'
    ? 'Suno Voice'
    : 'Style persona';
}

// ---------- Duet mode ----------

function splitLyricsByDuet(lyrics, voiceA, voiceB) {
  // Returns { a, b } — lyrics for each voice's stem.
  // Recognized tags:
  //   [Section: VoiceName ...]   — whole section goes to that voice
  //   [Section: both / harmonized / call and response / VoiceA and VoiceB] — shared
  //   (VoiceName) line text      — single line goes to that voice
  //   plain line                 — inherits the current section's voice
  // Section headers themselves are kept in BOTH stems so structure stays aligned.
  const lines = (lyrics || '').split('\n');
  const aLines = [];
  const bLines = [];
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const aRe = new RegExp(`\\b${esc(voiceA)}\\b`, 'i');
  const bRe = new RegExp(`\\b${esc(voiceB)}\\b`, 'i');
  let target = 'both';

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) { aLines.push(line); bLines.push(line); continue; }

    const section = trimmed.match(/^\[([^\]]+)\]\s*$/);
    if (section) {
      const inner = section[1];
      const hasA = aRe.test(inner);
      const hasB = bRe.test(inner);
      if (hasA && !hasB) target = 'a';
      else if (hasB && !hasA) target = 'b';
      else target = 'both';
      aLines.push(line);
      bLines.push(line);
      continue;
    }

    const inline = trimmed.match(/^\(([^)]+)\)\s*(.*)$/);
    if (inline) {
      const speaker = inline[1];
      const content = inline[2];
      const isA = aRe.test(speaker);
      const isB = bRe.test(speaker);
      if (isA && !isB) aLines.push(content);
      else if (isB && !isA) bLines.push(content);
      else { aLines.push(content); bLines.push(content); }
      continue;
    }

    if (target === 'a') aLines.push(line);
    else if (target === 'b') bLines.push(line);
    else { aLines.push(line); bLines.push(line); }
  }

  return { a: aLines.join('\n').trim(), b: bLines.join('\n').trim() };
}

async function handleGenerateDuet() {
  const base = collectPayload();
  if (!base.style || !base.title) {
    setStatus(els.generateStatus, 'Style and title are required.', 'error');
    return;
  }
  if (base.instrumental) {
    setStatus(els.generateStatus, 'Duet mode requires vocals. Set Instrumental to No.', 'error');
    return;
  }
  if (!base.prompt) {
    setStatus(els.generateStatus, 'Duet mode needs lyrics with speaker tags.', 'error');
    return;
  }
  const voiceA = (els.duetNameA.value || 'Voice A').trim();
  const voiceB = (els.duetNameB.value || 'Voice B').trim();
  if (!voiceA || !voiceB) {
    setStatus(els.generateStatus, 'Both Voice A and Voice B names are required.', 'error');
    return;
  }
  if (voiceA.toLowerCase() === voiceB.toLowerCase()) {
    setStatus(els.generateStatus, 'Voice A and Voice B need different names.', 'error');
    return;
  }

  els.generateBtn.disabled = true;
  setStatus(els.generateStatus, 'Splitting lyrics and submitting both voices to Suno...', '');
  // Clear single-track state so a leftover poll can't interfere.
  if (pollingTimer) { clearTimeout(pollingTimer); pollingTimer = null; }
  currentResults = null;
  currentTaskId = null;
  // Duet runs its own poller (pollDuetTask) and already carries its payload and
  // taskId through to autosave, so it needs no pending record — but it must not
  // leave a stale single-track one behind either.
  activeGenerationTaskId = null;
  clearPending();
  activeLibraryTrackId = null;
  playLoggedForCurrent = false;
  autosavedIds = new Set();

  const { a: lyricsA, b: lyricsB } = splitLyricsByDuet(base.prompt, voiceA, voiceB);
  const duetPairId = (window.crypto && crypto.randomUUID)
    ? crypto.randomUUID()
    : `pair-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const buildPayload = (name, gender, personaId, lyrics) => {
    const p = { ...base };
    p.title = `${base.title} — ${name}`;
    p.prompt = lyrics || base.prompt; // fall back if split produced nothing
    p.vocalGender = gender || null;
    if (personaId) {
      p.personaId = personaId;
      p.personaModel = personaModelFor(personaId);
    } else {
      delete p.personaId;
      delete p.personaModel;
    }
    return p;
  };

  const payloadA = buildPayload(voiceA, els.duetGenderA.value, els.duetPersonaA.value, lyricsA);
  const payloadB = buildPayload(voiceB, els.duetGenderB.value, els.duetPersonaB.value, lyricsB);

  const runVoice = async (payload, role, voiceName, partnerName) => {
    // 1. Kick off Suno generation
    const res = await fetch(`${API}/generate-music`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Generation failed');
    if (!data.taskId) throw new Error('Suno did not return a taskId');
    // A duet runs two tasks at once, so the single pending record can't hold
    // both. The history log is the only handle on these if the tab goes away.
    recordTaskHistory(data.taskId, { mode: 'duet', role, voice_name: voiceName, title: payload.title });

    // 2. Poll until complete
    const tracks = await pollDuetTask(data.taskId, voiceName);

    // 3. Show the first complete voice in the player so the user has audio
    if (!currentResults) {
      currentTaskId = data.taskId;
      currentResults = tracks;
      showResults();
    }

    // 4. Autosave both versions with duet metadata
    const duetMeta = { pair_id: duetPairId, role, voice_name: voiceName, partner_name: partnerName };
    await autosaveDuetTracks(tracks, data.taskId, payload, duetMeta);
    return tracks;
  };

  setStatus(els.generateStatus, `Both voices generating in parallel — this takes ~2–3 minutes.`, '');

  const [resA, resB] = await Promise.allSettled([
    runVoice(payloadA, 'a', voiceA, voiceB),
    runVoice(payloadB, 'b', voiceB, voiceA),
  ]);

  els.generateBtn.disabled = false;
  refreshCredits();
  await refreshLibrary();

  const fails = [resA, resB].filter(r => r.status === 'rejected');
  if (fails.length === 0) {
    setStatus(els.generateStatus, 'Duet complete. Both voices saved to library.', 'success');
  } else if (fails.length === 1) {
    const which = resA.status === 'rejected' ? voiceA : voiceB;
    const reason = fails[0].reason && fails[0].reason.message || String(fails[0].reason);
    setStatus(els.generateStatus, `${which} failed: ${reason}. The other voice was saved.`, 'error');
  } else {
    const msgs = fails.map(f => f.reason && f.reason.message || String(f.reason)).join(' | ');
    setStatus(els.generateStatus, `Both generations failed: ${msgs}`, 'error');
  }
}

async function pollDuetTask(taskId, voiceName) {
  // Polls one Suno task to completion. Returns the final tracks array.
  // Independent of the single-track currentTaskId so two of these can run in parallel.
  const maxAttempts = 144; // ~12 minutes — matches pollForResults
  await sleep(8000);
  for (let attempts = 1; attempts <= maxAttempts; attempts++) {
    let data;
    try {
      const res = await fetch(`${API}/check-status?taskId=${encodeURIComponent(taskId)}`);
      data = await res.json();
    } catch (e) {
      // Transient network error — try again
      await sleep(5000);
      continue;
    }
    if (data.status === 'complete') return data.tracks || [];
    if (data.status === 'error') throw new Error(data.message || `${voiceName}: Suno reported an error`);
    setStatus(els.generateStatus, `[${voiceName}] ${data.status || 'pending'} (${attempts * 5}s)...`, '');
    await sleep(5000);
  }
  throw new Error(`${voiceName}: timed out`);
}

async function autosaveDuetTracks(tracks, taskId, payload, duetMeta) {
  const briefSnapshot = { ...collectPayload(), prompt: payload.prompt, title: payload.title };
  briefSnapshot.duet = duetMeta;

  const ops = (tracks || []).filter(t => t && t.id).map(async (track) => {
    try {
      const res = await fetch(`${API}/save-track`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profile: getProfile(),
          suno_audio_id: track.id,
          suno_task_id: taskId,
          suno_audio_url: track.audio_url || track.stream_audio_url,
          title: payload.title,
          style: payload.style,
          prompt: payload.prompt,
          model: track.model_name || payload.model,
          instrumental: !!payload.instrumental,
          duration: track.duration,
          image_url: track.image_url,
          tags: track.tags,
          project_brief: payload.projectBrief,
          music_brief: briefSnapshot,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `save failed (${res.status})`);
      }
    } catch (e) {
      console.error(`duet autosave failed for ${duetMeta.voice_name} ${track.id}`, e);
    }
  });
  await Promise.all(ops);
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ---------- Recovery ----------

/**
 * Runs on load. If a generation was in flight when the page last went away
 * (reload, crash, closed tab), pick it back up: finished ones get saved,
 * running ones get re-polled. Without this, the taskId is gone and so is the
 * song — sunoapi.org has no way to list past generations.
 */
async function resumePendingGeneration() {
  const p = readPending();
  if (!p || !p.taskId) return;

  if (Date.now() - (p.startedAt || 0) > PENDING_MAX_AGE_MS) { clearPending(p.taskId); return; }
  // Belongs to a different profile's session — leave it for them to recover.
  if (p.profile && p.profile !== getProfile()) return;

  pendingGeneration = p;
  const name = (p.payload && p.payload.title) || 'a track';
  setStatus(els.generateStatus, `Found an unfinished generation ("${name}") — checking Suno...`, '');

  try {
    const res = await fetch(`${API}/check-status?taskId=${encodeURIComponent(p.taskId)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `check-status failed (${res.status})`);

    if (data.status === 'complete') {
      currentTaskId = p.taskId;
      activeGenerationTaskId = p.taskId;
      currentResults = data.tracks;
      autosavedIds = new Set();
      showResults();
      await autosaveAll(data.tracks, p.taskId);
      refreshCredits();
    } else if (data.status === 'pending' || data.status === 'streaming') {
      currentTaskId = p.taskId;
      activeGenerationTaskId = p.taskId;
      autosavedIds = new Set();
      els.generateBtn.disabled = true;
      setStatus(els.generateStatus, `"${name}" is still generating — reconnected, polling...`, '');
      pollForResults();
    } else {
      setStatus(
        els.generateStatus,
        `Previous generation "${name}" failed on Suno's side${data.message ? `: ${data.message}` : '.'}`,
        'error'
      );
      clearPending(p.taskId);
    }
  } catch (e) {
    // Keep the record — a transient network blip must not throw away the taskId.
    setStatus(els.generateStatus, `Couldn't recover "${name}" (${e.message}). Reload to try again.`, 'error');
  }
}

function pollForResults() {
  if (pollingTimer) { clearTimeout(pollingTimer); pollingTimer = null; }
  let attempts = 0;
  // 12 minutes at 5s. Cover generations from an MP3 reference routinely run past
  // the old 5-minute ceiling; timing out mid-generation forced a manual reload to
  // recover a track that was about to land on its own.
  const maxAttempts = 144;
  // Capture the task ID this poller belongs to. ONLY a newer generation
  // supersedes it — opening a saved library track moves currentTaskId but must
  // leave this poll running, or a paid generation dies with no way to find it.
  const myTaskId = activeGenerationTaskId;

  const poll = async () => {
    attempts++;
    if (activeGenerationTaskId !== myTaskId) return; // superseded by a newer generation
    try {
      const res = await fetch(`${API}/check-status?taskId=${encodeURIComponent(myTaskId)}`);
      const data = await res.json();
      if (activeGenerationTaskId !== myTaskId) return; // changed while we were awaiting

      // If the user has since opened a library track, the player belongs to them.
      // Keep saving in the background, but don't yank what they're listening to.
      const focused = currentTaskId === myTaskId;

      if (data.status === 'streaming' || data.status === 'complete') {
        // We have at least streaming URLs
        if (focused) {
          currentResults = data.tracks;
          showResults();
        }
        if (data.status === 'complete') {
          setStatus(els.generateStatus, `Done. Saving ${data.tracks.length} tracks to library...`, '');
          els.generateBtn.disabled = false;
          refreshCredits();
          pollingTimer = null;
          await autosaveAll(data.tracks, myTaskId);
          return;
        } else {
          setStatus(els.generateStatus, 'Streaming ready. Final files baking...', '');
        }
      } else if (data.status === 'error') {
        throw new Error(data.message || 'Suno reported an error');
      } else {
        setStatus(els.generateStatus, `Generating... (${attempts * 5}s)`, '');
      }

      if (attempts < maxAttempts) {
        pollingTimer = setTimeout(poll, 5000);
      } else {
        // Deliberately does NOT clear the pending record — the task may still
        // finish on Suno's side, and a reload will pick it back up.
        setStatus(els.generateStatus, `Timed out waiting. Reload the page — the track will be recovered if Suno finishes it (task ${myTaskId}).`, 'error');
        els.generateBtn.disabled = false;
        pollingTimer = null;
      }
    } catch (e) {
      setStatus(els.generateStatus, `Error: ${e.message}`, 'error');
      els.generateBtn.disabled = false;
      pollingTimer = null;
    }
  };

  pollingTimer = setTimeout(poll, 8000); // first poll after 8s
}

// ---------- Display results ----------

function showResults() {
  els.playerEmpty.classList.add('hidden');
  els.player.classList.remove('hidden');
  // playSavedTrack collapses the picker to a single "saved" button. A fresh
  // generation has two versions, so put it back before switching.
  const btns = document.querySelectorAll('.version-btn');
  btns.forEach((btn, i) => {
    btn.style.display = (currentResults && currentResults.length > i) ? '' : 'none';
    btn.textContent = `v${i + 1}`;
  });
  switchVersion(0);
}

function switchVersion(idx) {
  if (!currentResults || !currentResults[idx]) return;
  activeVersion = idx;
  const track = currentResults[idx];

  els.playerTitle.textContent = track.title || 'Untitled';
  els.playerMeta.textContent = `${formatDuration(track.duration)} · ${track.tags || ''} · ${track.model_name || ''}`;

  const url = track.audio_url || track.stream_audio_url;
  els.audioEl.src = url;
  els.downloadLink.href = url;
  els.downloadLink.setAttribute('download', `${track.title || 'jamsounds'}-v${idx + 1}.mp3`);

  document.querySelectorAll('.version-btn').forEach((btn, i) => {
    btn.classList.toggle('active', i === idx);
    btn.setAttribute('aria-pressed', String(i === idx));
  });

  // Show Saved if this version was already (auto)saved, otherwise Save.
  updateSaveButtonForActive();
  // Reset persona button to default for whichever track is now active.
  if (els.savePersonaBtn) {
    els.savePersonaBtn.textContent = 'Persona';
    els.savePersonaBtn.disabled = false;
  }
  // Stems and tool status belong to the previous track — clear them.
  if (els.stemsList) {
    els.stemsList.classList.add('hidden');
    els.stemsList.innerHTML = '';
  }
  if (els.trackToolsStatus) setStatus(els.trackToolsStatus, '', '');
}

function formatDuration(seconds) {
  if (!seconds) return '—';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

// ---------- Save ----------

async function handleSave() {
  if (!currentResults) return;
  const track = currentResults[activeVersion];
  if (!track) return;

  els.saveBtn.disabled = true;
  els.saveBtn.textContent = 'Saving…';

  // Same rule as autosave: the parameters this track was generated with beat
  // whatever happens to be in the form when the button is pressed.
  const brief = snapshotFor(currentTaskId) || collectPayload();

  try {
    const res = await fetch(`${API}/save-track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profile: getProfile(),
        suno_audio_id: track.id,
        suno_task_id: currentTaskId,
        suno_audio_url: track.audio_url || track.stream_audio_url,
        title: brief.title || track.title,
        style: brief.style || '',
        prompt: brief.prompt || '',
        model: track.model_name || brief.model || els.model.value,
        instrumental: !!brief.instrumental,
        duration: track.duration,
        image_url: track.image_url,
        tags: track.tags,
        project_brief: brief.projectBrief || '',
        music_brief: brief,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Save failed');

    els.saveBtn.classList.add('saved');
    els.saveBtn.textContent = 'Saved';
    if (track.id) autosavedIds.add(track.id);
    // Mark this saved row as the active library track so the rocketship
    // (publish-to-JamPlays) can find it without requiring a re-click from
    // the library panel.
    if (data.track && data.track.id) {
      activeLibraryTrackId = data.track.id;
      playLoggedForCurrent = false;
    }
    await refreshLibrary();
  } catch (e) {
    tell({ title: 'Save failed', body: e.message });
    els.saveBtn.textContent = 'Save';
  } finally {
    els.saveBtn.disabled = false;
  }
}

// ---------- Autosave (both versions, on generation complete) ----------

async function autosaveAll(tracks, taskId) {
  if (autosaveRunning) return;
  autosaveRunning = true;

  const saveTaskId = taskId || activeGenerationTaskId || currentTaskId;
  // Prefer the payload captured when this task was submitted. Reading the live
  // form here is what wrote empty style/prompt onto "6-Icy" — by the time the
  // save fired, a library click had already replaced the form contents.
  const briefSnapshot = snapshotFor(saveTaskId) || collectPayload();
  const projectBrief = briefSnapshot.projectBrief || '';
  const styleVal = briefSnapshot.style || '';
  const promptVal = briefSnapshot.prompt || '';
  const instrumentalVal = !!briefSnapshot.instrumental;
  const titleVal = briefSnapshot.title || '';

  const toSave = tracks.filter(t => t && t.id && !autosavedIds.has(t.id));
  let okCount = 0;
  const failures = [];

  // Run in parallel — save-track is independent per track.
  await Promise.all(toSave.map(async (track) => {
    try {
      const res = await fetch(`${API}/save-track`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profile: getProfile(),
          suno_audio_id: track.id,
          suno_task_id: saveTaskId,
          suno_audio_url: track.audio_url || track.stream_audio_url,
          title: titleVal || track.title,
          style: styleVal,
          prompt: promptVal,
          model: track.model_name || briefSnapshot.model || els.model.value,
          instrumental: instrumentalVal,
          duration: track.duration,
          image_url: track.image_url,
          tags: track.tags,
          project_brief: projectBrief,
          music_brief: briefSnapshot,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Save failed');
      autosavedIds.add(track.id);
      okCount++;
      // If this version is the one currently in the player, link it to its
      // new library row so the rocketship (publish-to-JamPlays) can find it.
      if (data.track && data.track.id && currentResults && currentResults[activeVersion] && track.id === currentResults[activeVersion].id) {
        activeLibraryTrackId = data.track.id;
        playLoggedForCurrent = false;
      }
    } catch (e) {
      console.error('autosave failed for', track.id, e);
      failures.push({ id: track.id, msg: e.message });
    }
  }));

  await refreshLibrary();
  if (currentTaskId === saveTaskId) updateSaveButtonForActive();

  const name = titleVal || (tracks[0] && tracks[0].title) || 'Track';
  if (failures.length === 0) {
    // Every version is on disk — the taskId is no longer load-bearing.
    clearPending(saveTaskId);
    setStatus(
      els.generateStatus,
      currentTaskId === saveTaskId
        ? `Done. ${okCount} tracks saved to library.`
        : `"${name}" finished while you were elsewhere — ${okCount} tracks saved to your library.`,
      'success'
    );
  } else {
    // Keep the pending record so a reload can retry the ones that failed.
    setStatus(
      els.generateStatus,
      `Saved ${okCount}/${tracks.length}. ${failures.length} failed — reload to retry, or use Save.`,
      'error'
    );
  }

  autosaveRunning = false;
}

function updateSaveButtonForActive() {
  const track = currentResults && currentResults[activeVersion];
  if (!track) return;
  if (autosavedIds.has(track.id)) {
    els.saveBtn.classList.add('saved');
    els.saveBtn.textContent = 'Saved';
    els.saveBtn.disabled = true;
    els.saveBtn.title = 'Already in library';
    // Keep the rocketship wired to this version's library row so publishing
    // works after switching between v1 and v2.
    const libRow = savedTracks && savedTracks.find(r => r.suno_audio_id === track.id);
    if (libRow && libRow.id) {
      activeLibraryTrackId = libRow.id;
      playLoggedForCurrent = false;
    }
  } else {
    els.saveBtn.classList.remove('saved');
    els.saveBtn.textContent = 'Save';
    els.saveBtn.disabled = false;
    els.saveBtn.title = 'Save to library';
  }
}

// ---------- Library ----------

function refreshLibrary() {
  return refreshProfileList('tracks');
}

// Check the fields the row and option renderers need before replacing good data.
function validListRow(row, tracks) {
  const text = value => value == null || typeof value === 'string';
  if (!row?.id || typeof row.id !== 'string') return false;
  if (!tracks) return !!row.persona_id && typeof row.persona_id === 'string' &&
    typeof row.name === 'string' && text(row.description);
  const duet = row.music_brief?.duet;
  return text(row.title) && text(row.storage_audio_url) && text(row.suno_audio_url) &&
    text(duet?.role) && (text(duet?.pair_id) || Number.isFinite(duet?.pair_id)) && text(duet?.voice_name);
}

// Each list can be refreshed on its own. A profile check alone misses A → B → A.
async function refreshProfileList(key) {
  const profile = getProfile();
  const state = profileLists[key];
  const { status, retry } = state;
  const revision = ++state.revision;
  const current = () => state.revision === revision && getProfile() === profile;
  const tracks = key === 'tracks';

  if (profile !== state.profile) {
    state.profile = profile;
    state.loaded = false;
    retry.classList.add('hidden');
    if (tracks) {
      savedTracks = [];
      els.libraryList.textContent = '';
      els.tracksPill.textContent = '— saved';
      els.libraryCount.textContent = '—';
      els.topPlayedCount.textContent = '—';
    } else {
      ++personaProfileRevision;
      // Do not leave "Saving" on the new profile when a late result is ignored.
      setStatus(els.voiceRegisterStatus, '');
      setStatus(els.personaFormStatus, '');
      savedPersonas = [];
      els.personasList.textContent = '';
      els.personasCount.textContent = '—';
      renderPersonaSelect();
    }
  }

  retry.onclick = null;
  retry.setAttribute('aria-disabled', 'true');
  if (!state.loaded || document.activeElement === retry) {
    setStatus(status, state.loaded ? `Refreshing ${key}…` : `Loading ${key}…`);
  }
  if (tracks && !state.loaded) els.topPlayedList.innerHTML = '<p class="empty-hint">Loading plays…</p>';

  try {
    const res = await fetch(`${API}/list-${key}?profile=${encodeURIComponent(profile)}`);
    if (!current()) return;
    if (!res.ok) throw new Error('List unavailable');
    const data = await res.json();
    if (!current()) return;
    const list = data?.[key];
    if (data?.error || !Array.isArray(list)) throw new Error('Invalid list');
    const rows = list.filter(row => validListRow(row, tracks));
    const skipped = list.length - rows.length;
    if (skipped && !rows.length) throw new Error('Unreadable list');
    if (tracks) {
      savedTracks = rows.map(row => ({
        ...row, play_count: Number.isSafeInteger(row.play_count) && row.play_count > 0 ? row.play_count : 0,
      }));
      renderLibrary();
      renderTopPlayed();
      els.tracksPill.textContent = `${savedTracks.length} saved`;
      els.libraryCount.textContent = String(savedTracks.length);
    } else {
      savedPersonas = rows;
      renderPersonas();
      renderPersonaSelect();
    }
    state.loaded = true;
    const label = skipped === 1 ? key.slice(0, -1) : key;
    const summary = skipped ? `Skipped ${skipped} ${label}.` : '';
    if (status.textContent !== summary) setStatus(status, summary, skipped ? 'error' : '');
    if (document.activeElement === retry && layoutEl.dataset.view === state.view) {
      document.getElementById(`${state.view}-title`).focus();
    }
    retry.classList.add('hidden');
    return true;
  } catch {
    if (!current()) return;
    setStatus(status, state.loaded ? `Couldn’t refresh ${key}. Showing the last results.` : `Couldn’t load ${key}.`, 'error');
    if (tracks && !state.loaded) els.topPlayedList.innerHTML = '<p class="empty-hint">Plays unavailable</p>';
    retry.removeAttribute('aria-disabled');
    retry.classList.remove('hidden');
    retry.onclick = () => { if (current()) refreshProfileList(key); };
  }
}

function renderLibrary() {
  if (!savedTracks.length) {
    els.libraryList.innerHTML = '<p class="empty-hint">No saved tracks yet</p>';
    return;
  }

  els.libraryList.innerHTML = savedTracks.map(t => {
    const duet = t.music_brief && t.music_brief.duet;
    const duetBadge = duet
      ? `<span class="duet-badge" title="Duet pair ${escapeAttr(String(duet.pair_id ?? ''))}">DUET · ${escapeHtml((duet.role || '').toUpperCase())} · ${escapeHtml(duet.voice_name || '')}</span>`
      : '';
    const plays = t.play_count || 0;
    const playBadge = plays > 0
      ? `<span class="play-count-badge${plays >= 5 ? ' hot' : ''}">${plays} play${plays === 1 ? '' : 's'}</span>`
      : '';
    const title = t.title || 'Untitled';
    const dlUrl = t.storage_audio_url || t.suno_audio_url || '';
    const dlName = `${(t.title || 'untitled').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 60)}.mp3`;
    const downloadBtn = dlUrl
      ? `<button type="button" class="library-item-download" data-url="${escapeAttr(dlUrl)}" data-name="${escapeAttr(dlName)}" aria-label="Download ${escapeAttr(title)}">↓</button>`
      : '';
    const meta = [formatDate(t.created_at), t.style || ''].filter(Boolean).join(' · ');
    return `
    <div class="library-item" data-id="${escapeAttr(t.id)}"${t.id === activeLibraryTrackId ? ' aria-current="true"' : ''}>
      <button type="button" class="lib-play" aria-label="Play ${escapeAttr(title)}">▶\uFE0E</button>
      <div class="library-item-info">
        <p class="library-item-title">${escapeHtml(title)} ${duetBadge}</p>
        <p class="library-item-meta">${escapeHtml(meta)}</p>
        <p class="library-item-plays jl-num">${escapeHtml([t.duration ? formatDuration(t.duration) : '', plays > 0 ? `${plays} play${plays === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · '))}</p>
      </div>
      ${playBadge}
      <span class="library-item-dur">${t.duration ? formatDuration(t.duration) : ''}</span>
      ${downloadBtn}
      <button type="button" class="library-item-delete" data-id="${escapeAttr(t.id)}" aria-label="Delete ${escapeAttr(title)}">×</button>
    </div>
  `;
  }).join('');

  els.libraryList.querySelectorAll('.library-item').forEach(item => {
    item.addEventListener('click', async (e) => {
      const btn = e.target.closest('button');
      if (btn && !btn.classList.contains('lib-play')) return;
      const id = item.dataset.id;
      const t = savedTracks.find(x => x.id === id);
      if (!t) return;
      const opened = await playSavedTrack(t);
      // The row's play button plays; a click elsewhere on the row only opens it.
      if (opened && btn) els.audioEl.play().catch(() => {});
    });
  });

  els.libraryList.querySelectorAll('.library-item-delete').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const t = savedTracks.find(x => x.id === btn.dataset.id);
      if (!(await ask({ title: `Delete "${(t && t.title) || 'this track'}"?`, action: 'Delete track' }))) return;
      const id = btn.dataset.id;
      const index = [...els.libraryList.querySelectorAll('.library-item-delete')].indexOf(btn);
      try {
        await fetch(`${API}/list-tracks?id=${id}`, { method: 'DELETE' });
        await refreshLibrary();
        focusAfterDelete(els.libraryList, index, 'library-title');
      } catch (e) {
        tell({ title: 'Delete failed', body: e.message });
      }
    });
  });

  els.libraryList.querySelectorAll('.library-item-download').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const url = btn.dataset.url;
      const name = btn.dataset.name || 'track.mp3';
      if (!url) return;
      const original = btn.textContent;
      btn.disabled = true;
      btn.textContent = '…';
      try {
        await downloadFromUrl(url, name);
        btn.textContent = '✓';
        setTimeout(() => { btn.textContent = original; btn.disabled = false; }, 1200);
      } catch (err) {
        console.error('download failed', err);
        tell({ title: 'Download failed', body: err.message });
        btn.textContent = original;
        btn.disabled = false;
      }
    });
  });
}

function renderTopPlayed() {
  if (!els.topPlayedList) return;
  const played = savedTracks.filter(t => (t.play_count || 0) > 0);
  const totalPlays = played.reduce((sum, t) => sum + (t.play_count || 0), 0);
  els.topPlayedCount.textContent = totalPlays
    ? `${totalPlays} play${totalPlays === 1 ? '' : 's'} · ${played.length} track${played.length === 1 ? '' : 's'}`
    : '—';

  if (!played.length) {
    els.topPlayedList.innerHTML = '<p class="empty-hint">No plays yet</p>';
    return;
  }

  const top = [...played].sort((a, b) => (b.play_count || 0) - (a.play_count || 0)).slice(0, 10);
  const max = top[0].play_count || 1;

  els.topPlayedList.innerHTML = top.map((t, i) => {
    const plays = t.play_count || 0;
    const pct = Math.max(4, Math.round((plays / max) * 100));
    const lastPlayed = t.last_played_at
      ? `last ${formatDate(t.last_played_at)}`
      : '';
    return `
    <button type="button" class="top-item" data-id="${escapeAttr(t.id)}">
      <span class="top-title">${escapeHtml(t.title || 'Untitled')}</span>
      <span class="top-meta jl-num">${plays} play${plays === 1 ? '' : 's'}${lastPlayed ? ' · ' + lastPlayed : ''}</span>
      <span class="top-played-bar" aria-hidden="true"><span style="width:${pct}%;"></span></span>
    </button>
  `;
  }).join('');

  // Click a top-played row → load that track into the player (same as library).
  els.topPlayedList.querySelectorAll('.top-item').forEach(item => {
    item.addEventListener('click', () => {
      const id = item.dataset.id;
      const t = savedTracks.find(x => x.id === id);
      if (t) playSavedTrack(t);
    });
  });
}

// Fetches a remote file and triggers a save dialog with the chosen filename.
// Needed because the <a download> attribute is ignored for cross-origin URLs
// (e.g. Supabase Storage), so the browser would otherwise just navigate to it.
async function downloadFromUrl(url, filename) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke after the click has been handled.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

async function playSavedTrack(t) {
  // Opening a saved track replaces the form and the player. That is no longer
  // destructive to an in-flight generation (it keeps polling and autosaving on
  // its own taskId), but it does hide the progress — so say so first.
  if (generationInFlight()) {
    const name = (pendingGeneration && pendingGeneration.payload && pendingGeneration.payload.title) || 'A track';
    const ok = await ask({
      title: `"${name}" is still generating`,
      body: `Opening "${t.title || 'this track'}" replaces the form and player. ` +
        `The generation keeps running and is still saved to your library; its progress is hidden.`,
      action: 'Open anyway',
      danger: false,
    });
    if (!ok) return false;
  }

  currentResults = [{
    id: t.suno_audio_id,
    title: t.title,
    duration: t.duration,
    audio_url: t.storage_audio_url || t.suno_audio_url,
    stream_audio_url: t.storage_audio_url || t.suno_audio_url,
    image_url: t.image_url,
    tags: t.style,
    model_name: t.model,
  }];
  // Restore the original Suno task ID so Save-as-Persona works for library tracks too.
  currentTaskId = t.suno_task_id || null;
  // Mark this as the active library track so a 'play' event logs against it,
  // and reset the once-per-load flag so a fresh click counts again.
  activeLibraryTrackId = t.id;
  playLoggedForCurrent = false;
  els.playerEmpty.classList.add('hidden');
  els.player.classList.remove('hidden');
  switchVersion(0);
  // hide v2 since saved tracks are single
  document.querySelectorAll('.version-btn')[1].style.display = 'none';
  document.querySelectorAll('.version-btn')[0].textContent = 'Saved';
  markActiveRow();

  // Repopulate the brief fields so the user can tweak and re-generate from the
  // same starting point. Prefer the saved music_brief snapshot; fall back to
  // the row's direct columns for tracks saved before music_brief existed.
  repopulateFormFromTrack(t);
  return true;
}

/**
 * After a row is deleted and the list re-rendered, focus the delete button now
 * in the same place (the next row), else the last one, else the list heading.
 */
function focusAfterDelete(list, index, headingId) {
  const btns = list.querySelectorAll('.library-item-delete');
  const target = btns[Math.min(index, btns.length - 1)] || document.getElementById(headingId);
  if (target) target.focus({ preventScroll: false });
}

/** Marks the library row that is in the player. */
function markActiveRow() {
  els.libraryList.querySelectorAll('.library-item').forEach(row => {
    if (row.dataset.id === activeLibraryTrackId) row.setAttribute('aria-current', 'true');
    else row.removeAttribute('aria-current');
  });
}

function repopulateFormFromTrack(t) {
  const b = (t && t.music_brief) || {};
  const setVal = (el, v) => { if (el && v != null && v !== '') el.value = v; };
  const setNum = (el, v) => { if (el && v != null && !Number.isNaN(Number(v))) el.value = v; };

  // Strip the duet name suffix (" — Jimmy") so the title is editable as-is.
  let titleVal = b.title || t.title || '';
  if (b.duet && b.duet.voice_name && titleVal.endsWith(` — ${b.duet.voice_name}`)) {
    titleVal = titleVal.slice(0, -1 * (` — ${b.duet.voice_name}`.length));
  }
  setVal(els.title, titleVal);
  setVal(els.model, b.model || t.model);
  setVal(els.style, b.style || t.style);
  setVal(els.prompt, b.prompt || t.prompt);
  setVal(els.projectBrief, b.projectBrief || t.project_brief);

  if (els.instrumental) {
    const inst = b.instrumental != null ? b.instrumental : t.instrumental;
    if (inst != null) els.instrumental.value = String(!!inst);
  }
  setVal(els.negativeTags, b.negativeTags);
  if (els.vocalGender) els.vocalGender.value = b.vocalGender || '';

  setNum(els.styleWeight, b.styleWeight);
  setNum(els.weirdness, b.weirdnessConstraint);
  setNum(els.audioWeight, b.audioWeight);

  // Length — only meaningful on DURATION_MODELS, and updateDurationUI re-checks that below.
  if (els.duration && els.durationEnabled) {
    if (b.duration != null && !Number.isNaN(Number(b.duration))) {
      els.durationEnabled.checked = true;
      els.duration.value = b.duration;
    } else {
      els.durationEnabled.checked = false;
    }
    updateDurationUI();
  }

  // Persona — only restore if it still exists in the saved list.
  if (els.personaSelect) {
    const personaStillExists = b.personaId && savedPersonas.some(p => p.persona_id === b.personaId);
    els.personaSelect.value = personaStillExists ? b.personaId : '';
    updatePersonaModeNote();
  }

  // Reference MP3: we can't re-upload the original file, so just clear any
  // stale reference state and note it for the user.
  if (referenceUploadUrl) clearReference();

  // Duet mode: leave the checkbox off (each saved track is one stem). But if
  // this row was part of a duet pair, restore that voice's gender/persona
  // into the duet sub-fields so the user can flip duet mode back on with the
  // original assignments still in place.
  if (b.duet && els.duetGenderA) {
    const role = b.duet.role; // 'a' or 'b'
    const voiceName = b.duet.voice_name || '';
    if (role === 'a') {
      setVal(els.duetNameA, voiceName);
      els.duetGenderA.value = b.vocalGender || '';
      if (els.duetPersonaA) els.duetPersonaA.value = (b.personaId && savedPersonas.some(p => p.persona_id === b.personaId)) ? b.personaId : '';
    } else if (role === 'b') {
      setVal(els.duetNameB, voiceName);
      els.duetGenderB.value = b.vocalGender || '';
      if (els.duetPersonaB) els.duetPersonaB.value = (b.personaId && savedPersonas.some(p => p.persona_id === b.personaId)) ? b.personaId : '';
    }
  }

  updateGenerateLabel();

  const note = b.duet
    ? `Loaded settings from "${t.title}" (duet · ${b.duet.voice_name || b.duet.role}). Tweak and Generate to recreate.`
    : `Loaded settings from "${t.title}". Tweak anything and Generate to recreate.`;
  setStatus(els.generateStatus, note, 'success');
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function escapeHtml(s) {
  if (!s) return '';
  return s.replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function setStatus(el, msg, kind) {
  el.textContent = msg;
  el.className = 'status-line' + (kind ? ` ${kind}` : '');
}

// ---------- Personas ----------

function refreshPersonas() {
  return refreshProfileList('personas');
}

// Saving on the server and selecting in this browser can succeed independently.
async function selectSavedPersona(profile, id, previous) {
  if (getProfile() !== profile || !(await refreshPersonas())) return false;
  if (getProfile() !== profile || !id || els.personaSelect.value !== previous ||
      !savedPersonas.some(p => p.persona_id === id)) return false;
  els.personaSelect.value = id;
  updatePersonaModeNote();
  return els.personaSelect.value === id;
}

function renderPersonaSelect() {
  const optionsHtml = '<option value="">None</option>' + savedPersonas.map(p => {
    const suffix = p.persona_model === 'voice_persona' ? ' (voice)' : '';
    return `<option value="${escapeAttr(p.persona_id)}">${escapeHtml(p.name)}${suffix}</option>`;
  }).join('');
  const isValid = (v) => v && savedPersonas.some(p => p.persona_id === v);
  for (const sel of [els.personaSelect, els.duetPersonaA, els.duetPersonaB]) {
    if (!sel) continue;
    const current = sel.value;
    sel.innerHTML = optionsHtml;
    sel.value = isValid(current) ? current : '';
  }
  updatePersonaModeNote();
}

function renderPersonas() {
  if (!els.personasList) return;
  els.personasCount.textContent = String(savedPersonas.length);
  if (!savedPersonas.length) {
    els.personasList.innerHTML = '<p class="empty-hint">No personas yet</p>';
    return;
  }
  els.personasList.innerHTML = savedPersonas.map(p => `
    <div class="library-item" data-id="${escapeAttr(p.id)}">
      <button type="button" class="persona-pick" data-persona="${escapeAttr(p.persona_id)}" aria-label="Select ${escapeAttr(p.name)}" aria-pressed="false">
        <span class="library-item-info">
          <span class="library-item-title">${escapeHtml(p.name)}${p.persona_model === 'voice_persona' ? ' <span class="voice-tag">VOICE</span>' : ''}</span>
          <span class="library-item-meta">${escapeHtml([formatDate(p.created_at), (p.description || '').slice(0, 80)].filter(Boolean).join(' · '))}</span>
        </span>
        <span class="persona-action">Select</span>
      </button>
      <button type="button" class="library-item-delete" data-id="${escapeAttr(p.id)}" aria-label="Delete ${escapeAttr(p.name)}">×</button>
    </div>
  `).join('');

  els.personasList.querySelectorAll('.library-item-delete').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const p = savedPersonas.find(x => x.id === btn.dataset.id);
      if (!(await ask({
        title: `Delete ${p ? `"${p.name}"` : 'this persona'}?`,
        body: 'Songs already generated with it are unaffected.',
        action: 'Delete persona',
      }))) return;
      const id = btn.dataset.id;
      const index = [...els.personasList.querySelectorAll('.library-item-delete')].indexOf(btn);
      try {
        await fetch(`${API}/list-personas?id=${id}`, { method: 'DELETE' });
        await refreshPersonas();
        focusAfterDelete(els.personasList, index, 'personas-title');
      } catch (e) {
        tell({ title: 'Delete failed', body: e.message });
      }
    });
  });

  els.personasList.querySelectorAll('.persona-pick').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!els.personasList.contains(btn)) return;
      els.personaSelect.value = els.personaSelect.value === btn.dataset.persona ? '' : btn.dataset.persona;
      updatePersonaModeNote();
      // A longer selection label can move the focused button behind a sticky bar.
      if (document.activeElement === btn && btn.matches(':focus-visible')) btn.scrollIntoView({ block: 'nearest' });
    });
  });
}

function openPersonaForm() {
  if (!currentResults) return;
  const track = currentResults[activeVersion];
  if (!track || !track.id || !currentTaskId) {
    tell({ title: 'No track in the player', body: 'Generate or open a saved track first.' });
    return;
  }
  // Pre-fill defaults using current track context.
  if (els.personaForm) els.personaForm.classList.remove('hidden');
  if (els.personaName && !els.personaName.value) els.personaName.value = '';
  if (els.personaDescription && !els.personaDescription.value) {
    els.personaDescription.value = els.style.value || '';
  }
  // Cap vocalEnd to the track duration if known (Suno requires ≤ duration).
  if (els.personaEnd) {
    const dur = Math.floor(track.duration || 0);
    if (dur && dur >= 10) {
      els.personaEnd.max = dur;
      // If the field is at default 30 but the track is shorter, clamp it.
      if (parseInt(els.personaEnd.value, 10) > dur) els.personaEnd.value = dur;
    }
  }
  setStatus(els.personaFormStatus, '', '');
  if (els.personaName) els.personaName.focus();
}

function closePersonaForm() {
  if (els.personaForm) els.personaForm.classList.add('hidden');
  setStatus(els.personaFormStatus, '', '');
}

async function handleSavePersona() {
  if (!currentResults) return;
  const track = currentResults[activeVersion];
  if (!track || !track.id || !currentTaskId) {
    setStatus(els.personaFormStatus, 'No active track. Generate or open a saved track first.', 'error');
    return;
  }

  const name = (els.personaName?.value || '').trim();
  const description = (els.personaDescription?.value || '').trim();
  const vocalStart = parseInt(els.personaStart?.value, 10);
  const vocalEnd = parseInt(els.personaEnd?.value, 10);

  if (!name) {
    setStatus(els.personaFormStatus, 'Name required.', 'error');
    return;
  }
  if (!description) {
    setStatus(els.personaFormStatus, 'Description required — Suno needs it.', 'error');
    return;
  }
  if (Number.isNaN(vocalStart) || Number.isNaN(vocalEnd)) {
    setStatus(els.personaFormStatus, 'Vocal start/end must be numbers (seconds).', 'error');
    return;
  }
  const span = vocalEnd - vocalStart;
  if (span < 10 || span > 30) {
    setStatus(els.personaFormStatus, `Window is ${span}s — must be between 10 and 30 seconds.`, 'error');
    return;
  }

  els.personaFormSave.disabled = true;
  els.personaFormCancel.disabled = true;
  setStatus(els.personaFormStatus, `Minting persona "${name}"...`, '');

  const profile = getProfile();
  const revision = personaProfileRevision;
  const previous = els.personaSelect.value;
  const current = () => getProfile() === profile && personaProfileRevision === revision;
  try {
    const res = await fetch(`${API}/create-persona`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profile: getProfile(),
        taskId: currentTaskId,
        audioId: track.id,
        name,
        description,
        vocalStart,
        vocalEnd,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Persona creation failed');

    if (!current()) return;
    const selected = await selectSavedPersona(profile, data.persona?.persona_id, previous);
    if (!current()) return;
    const tip = selected ? 'Selected for next generation.' : 'Check your selection in Create.';
    setStatus(els.generateStatus, `Persona "${name}" saved. ${tip}`, 'success');
    els.savePersonaBtn.textContent = 'Persona saved';
    // Reset + close the form.
    if (els.personaName) els.personaName.value = '';
    if (els.personaDescription) els.personaDescription.value = '';
    if (els.personaStart) els.personaStart.value = 0;
    if (els.personaEnd) els.personaEnd.value = 30;
    closePersonaForm();
  } catch (e) {
    if (!current()) return;
    setStatus(els.personaFormStatus, `Suno error: ${e.message}. Try a different ${span}s window where the vocal is clearer.`, 'error');
  } finally {
    els.personaFormSave.disabled = false;
    els.personaFormCancel.disabled = false;
  }
}

/** Register a Suno Voice that was created (and verified) in Suno's own app. */
async function handleRegisterVoice() {
  const voiceId = (els.voiceIdInput?.value || '').trim();
  const name = (els.voiceNameInput?.value || '').trim();

  if (!voiceId) {
    setStatus(els.voiceRegisterStatus, 'Paste the Voice ID from suno.com first.', 'error');
    return;
  }
  if (!name) {
    setStatus(els.voiceRegisterStatus, 'Give it a label so you can find it later.', 'error');
    return;
  }

  els.voiceRegisterBtn.disabled = true;
  setStatus(els.voiceRegisterStatus, 'Saving...', '');

  const profile = getProfile();
  const revision = personaProfileRevision;
  const previous = els.personaSelect.value;
  const current = () => getProfile() === profile && personaProfileRevision === revision;
  try {
    const res = await fetch(`${API}/create-persona`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile: getProfile(), voiceId, name }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Register failed');

    if (!current()) return;
    const selected = await selectSavedPersona(profile, voiceId, previous);
    if (!current()) return;
    els.voiceIdInput.value = '';
    els.voiceNameInput.value = '';
    setStatus(els.voiceRegisterStatus, `Voice "${name}" saved. ${selected ? 'Selected for next generation.' : 'Check your selection in Create.'}`, 'success');
  } catch (e) {
    if (!current()) return;
    setStatus(els.voiceRegisterStatus, `Error: ${e.message}`, 'error');
  } finally {
    els.voiceRegisterBtn.disabled = false;
  }
}

// ---------- Style boost ----------

async function handleBoostStyle() {
  const content = els.style.value.trim();
  if (!content) {
    setStatus(els.generateStatus, 'Write a rough style first, then Boost expands it.', 'error');
    return;
  }
  els.boostStyleBtn.disabled = true;
  setStatus(els.generateStatus, 'Expanding style...', '');
  try {
    const res = await fetch(`${API}/boost-style`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Boost failed');
    els.style.value = data.style;
    setStatus(els.generateStatus, 'Style expanded. Edit it before generating if it drifted.', 'success');
    refreshCredits();
  } catch (e) {
    setStatus(els.generateStatus, `Error: ${e.message}`, 'error');
  } finally {
    els.boostStyleBtn.disabled = false;
  }
}

// ---------- Reference-audio generation (add vocals / add instrumental) ----------

async function handleAddVocals() {
  if (!referenceUploadUrl) {
    setStatus(els.refStatus, 'Upload a reference MP3 first.', 'error');
    return;
  }
  const prompt = els.prompt.value.trim();
  if (!prompt) {
    setStatus(els.refStatus, 'Add lyrics in the Lyrics field — those are what gets sung.', 'error');
    return;
  }
  await runReferenceJob('add-vocals', {
    uploadUrl: referenceUploadUrl,
    prompt,
    title: els.title.value.trim() || 'Untitled',
    style: els.style.value.trim(),
    negativeTags: els.negativeTags.value.trim(),
    model: els.model.value,
    vocalGender: els.vocalGender.value || null,
    styleWeight: parseFloat(els.styleWeight.value) || null,
    weirdnessConstraint: parseFloat(els.weirdness.value) || null,
    audioWeight: parseFloat(els.audioWeightSlider.value),
    instrumental: false,
  }, 'Adding vocals');
}

async function handleAddInstrumental() {
  if (!referenceUploadUrl) {
    setStatus(els.refStatus, 'Upload a reference MP3 first.', 'error');
    return;
  }
  await runReferenceJob('add-instrumental', {
    uploadUrl: referenceUploadUrl,
    title: els.title.value.trim() || 'Untitled',
    // This endpoint's field is `tags`, not `style` — the function handles the alias.
    style: els.style.value.trim(),
    negativeTags: els.negativeTags.value.trim(),
    model: els.model.value,
    styleWeight: parseFloat(els.styleWeight.value) || null,
    weirdnessConstraint: parseFloat(els.weirdness.value) || null,
    audioWeight: parseFloat(els.audioWeightSlider.value),
    instrumental: true,
  }, 'Building instrumental');
}

/** Both add-* endpoints return a normal generation taskId, so reuse the main poller. */
async function runReferenceJob(fn, payload, label) {
  els.generateBtn.disabled = true;
  setStatus(els.refStatus, `${label}...`, '');
  if (pollingTimer) { clearTimeout(pollingTimer); pollingTimer = null; }
  currentResults = null;
  currentTaskId = null;
  activeGenerationTaskId = null;
  clearPending();
  activeLibraryTrackId = null;
  playLoggedForCurrent = false;
  autosavedIds = new Set();

  try {
    const res = await fetch(`${API}/${fn}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `${fn} failed`);
    if (!data.taskId) throw new Error('Suno did not return a taskId');

    recordTaskHistory(data.taskId, { mode: fn, title: payload.title });
    currentTaskId = data.taskId;
    activeGenerationTaskId = data.taskId;
    pendingGeneration = { taskId: data.taskId, payload, startedAt: Date.now(), profile: getProfile() };
    persistPending(pendingGeneration);
    setStatus(els.refStatus, '', '');
    setStatus(els.generateStatus, `${label} — polling for results...`, '');
    pollForResults();
  } catch (e) {
    setStatus(els.refStatus, `Error: ${e.message}`, 'error');
    els.generateBtn.disabled = false;
  }
}

// ---------- Track tools (extend / WAV / stems / lyric timings) ----------

/** The track currently in the player, or null with a status message set. */
function activeTrackForTools() {
  const track = currentResults && currentResults[activeVersion];
  if (!track || !track.id || !currentTaskId) {
    setStatus(els.trackToolsStatus, 'Generate or open a track first.', 'error');
    return null;
  }
  return track;
}

async function handleExtend() {
  const track = activeTrackForTools();
  if (!track) return;

  els.extendBtn.disabled = true;
  setStatus(els.trackToolsStatus, 'Extending using the original settings...', '');

  try {
    const res = await fetch(`${API}/extend-music`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audioId: track.id,
        // Suno rejects a model that doesn't match the source audio.
        model: track.model_name || els.model.value,
        defaultParamFlag: false,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Extend failed');
    if (!data.taskId) throw new Error('Suno did not return a taskId');

    // Extends poll through the same record-info endpoint as a generation.
    if (pollingTimer) { clearTimeout(pollingTimer); pollingTimer = null; }
    currentResults = null;
    recordTaskHistory(data.taskId, { mode: 'extend', title: els.title.value.trim() || track.title });
    currentTaskId = data.taskId;
    activeGenerationTaskId = data.taskId;
    // extend-music takes only audioId/model, so snapshot the form as it stands
    // now — still far better than reading it again minutes later at save time.
    pendingGeneration = {
      taskId: data.taskId,
      payload: { ...collectPayload(), title: `${els.title.value.trim() || track.title || 'Untitled'} (extended)` },
      startedAt: Date.now(),
      profile: getProfile(),
    };
    persistPending(pendingGeneration);
    autosavedIds = new Set();
    setStatus(els.trackToolsStatus, '', '');
    setStatus(els.generateStatus, 'Extending — polling for results...', '');
    els.generateBtn.disabled = true;
    pollForResults();
  } catch (e) {
    setStatus(els.trackToolsStatus, `Error: ${e.message}`, 'error');
  } finally {
    els.extendBtn.disabled = false;
  }
}

async function handleConvertWav() {
  const track = activeTrackForTools();
  if (!track) return;

  els.wavBtn.disabled = true;
  setStatus(els.trackToolsStatus, 'Converting to WAV...', '');

  try {
    const res = await fetch(`${API}/convert-wav`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId: currentTaskId, audioId: track.id }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'WAV conversion failed');

    const result = await pollTask('wav', data.taskId, 'WAV');
    const url = result?.wavUrl;
    if (!url) throw new Error('No WAV URL returned');

    // Suno's WAV links expire, so hand it straight to the browser.
    window.open(url, '_blank');
    setStatus(els.trackToolsStatus, 'WAV ready — opened in a new tab.', 'success');
  } catch (e) {
    setStatus(els.trackToolsStatus, `Error: ${e.message}`, 'error');
  } finally {
    els.wavBtn.disabled = false;
  }
}

async function handleSeparateStems() {
  const track = activeTrackForTools();
  if (!track) return;

  els.stemsBtn.disabled = true;
  els.stemsList.classList.add('hidden');
  setStatus(els.trackToolsStatus, 'Separating stems — this takes a couple of minutes...', '');

  try {
    const res = await fetch(`${API}/separate-vocals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId: currentTaskId, audioId: track.id, type: 'split_stem' }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Stem separation failed');

    const result = await pollTask('stems', data.taskId, 'Stems');
    const stems = result?.stems || [];
    if (!stems.length) throw new Error('No stems returned');

    els.stemsList.innerHTML = stems.map(s => `
      <div class="stem-row">
        <span>${escapeHtml(s.name)}</span>
        <audio controls preload="none" src="${escapeAttr(s.url)}"></audio>
        <a class="library-item-download" href="${escapeAttr(s.url)}" download aria-label="Download ${escapeAttr(s.name)}">↓</a>
      </div>
    `).join('');
    els.stemsList.classList.remove('hidden');
    setStatus(els.trackToolsStatus, `${stems.length} stems ready.`, 'success');
  } catch (e) {
    setStatus(els.trackToolsStatus, `Error: ${e.message}`, 'error');
  } finally {
    els.stemsBtn.disabled = false;
  }
}

async function handleTimestampedLyrics() {
  const track = activeTrackForTools();
  if (!track) return;

  els.lyricsBtn.disabled = true;
  setStatus(els.trackToolsStatus, 'Fetching lyric timings...', '');

  try {
    const res = await fetch(`${API}/timestamped-lyrics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId: currentTaskId, audioId: track.id }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Lyric timing failed');
    if (!data.words || !data.words.length) throw new Error('No aligned words returned — is this an instrumental?');

    // Download as JSON rather than rendering — this is data for other tools.
    const blob = new Blob([JSON.stringify(data.words, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(track.title || 'track').replace(/[^\w-]+/g, '_')}-timings.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatus(els.trackToolsStatus, `${data.words.length} word timings downloaded.`, 'success');
  } catch (e) {
    setStatus(els.trackToolsStatus, `Error: ${e.message}`, 'error');
  } finally {
    els.lyricsBtn.disabled = false;
  }
}

/**
 * Polls a wav/stems task to completion. These use `successFlag`, not the `status`
 * field music generation returns, which is why check-task is a separate endpoint.
 */
async function pollTask(kind, taskId, label) {
  const maxAttempts = 60; // ~5 minutes
  await sleep(5000);
  for (let attempts = 1; attempts <= maxAttempts; attempts++) {
    let data;
    try {
      const res = await fetch(`${API}/check-task?kind=${kind}&taskId=${encodeURIComponent(taskId)}`);
      data = await res.json();
    } catch {
      await sleep(5000);
      continue;
    }
    if (data.status === 'complete') return data.result;
    if (data.status === 'error') throw new Error(data.message || data.raw_status || `${label} failed`);
    setStatus(els.trackToolsStatus, `${label}: ${data.raw_status || 'pending'} (${attempts * 5}s)...`, '');
    await sleep(5000);
  }
  throw new Error(`${label}: timed out`);
}

function escapeAttr(s) {
  return escapeHtml(s);
}

// ---------- Publish to JamPlays ----------

function slugifyClient(s) {
  return (s || '').toLowerCase()
    .replace(/['"’"]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

async function refreshJamplaysAlbums() {
  try {
    const res = await fetch(`${API}/list-jamplays-albums`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'fetch failed');
    jamplaysAlbums = data.albums || [];
  } catch (e) {
    console.warn('jamplays albums fetch failed', e);
    jamplaysAlbums = [];
  }
}

function openPublishModalFromPlayer() {
  // Only saved library tracks can be published (need the row id)
  if (!activeLibraryTrackId) {
    tell({ title: 'Save it first', body: 'Only tracks in your library can be published.' });
    return;
  }
  const t = savedTracks.find(x => x.id === activeLibraryTrackId);
  if (!t) return;
  openPublishModal(t);
}

// While the publish sheet is open the page behind it is inert, Escape closes
// it, and focus goes back to whatever opened it.
let publishOpener = null;
function publishBehind(on) {
  for (const el of [document.querySelector('.jl-header'), layoutEl]) if (el) el.toggleAttribute('inert', on);
}

async function openPublishModal(track) {
  publishContextTrack = track;
  if (els.publishModal.classList.contains('hidden')) publishOpener = document.activeElement;
  els.publishModal.classList.remove('hidden');
  publishBehind(true);
  document.documentElement.style.overflow = 'hidden';
  const sheetBody = els.publishModal.querySelector('.jl-sheet-body');
  sheetBody.scrollTop = 0;
  sheetBody.focus({ preventScroll: true });
  els.publishSource.textContent = `Publishing: "${track.title}" · ${track.style || ''}`;
  els.publishDisplayTitle.value = track.title || '';
  els.publishTrackType.value = guessTrackType(track);
  els.publishLyrics.value = cleanupLyrics(track.music_brief?.prompt || track.prompt || '');
  els.publishNewYear.value = new Date().getFullYear();
  els.publishNewName.value = '';
  els.publishNewSlugPreview.textContent = 'URL: jamplays.netlify.app/—/';
  els.publishNewDesc.value = '';
  setStatus(els.publishStatus, '', '');

  // Refresh albums if we don't have them cached
  if (!jamplaysAlbums.length) {
    setStatus(els.publishStatus, 'Loading JamPlays albums...', '');
    await refreshJamplaysAlbums();
    setStatus(els.publishStatus, '', '');
  }
  renderAlbumDropdown();
  onPublishAlbumChange();
}

function closePublishModal() {
  if (els.publishModal.classList.contains('hidden')) return;
  els.publishModal.classList.add('hidden');
  publishContextTrack = null;
  publishBehind(false);
  document.documentElement.style.overflow = '';
  const back = publishOpener; publishOpener = null;
  if (back && back.focus && document.contains(back)) back.focus({ preventScroll: true });
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !els.publishModal.classList.contains('hidden') && !askEls.dlg.open) closePublishModal();
});

function renderAlbumDropdown() {
  const opts = jamplaysAlbums.map(a =>
    `<option value="${escapeAttr(a.slug)}">${escapeHtml(a.name)} (${a.trackCount} song${a.trackCount === 1 ? '' : 's'})</option>`
  ).join('');
  // New JamPlays albums are built in the JamPlays repo (gate, catalog, page);
  // publish-to-jamplays refuses them, so they are not offered here.
  els.publishAlbum.innerHTML = opts || '<option value="" disabled selected>No JamPlays albums found</option>';
}

function onPublishAlbumChange() {
  const isNew = els.publishAlbum.value === '__new__';
  els.publishNewAlbumFields.classList.toggle('hidden', !isNew);

  // For new albums, position is always "append" to the empty album
  if (isNew) {
    els.publishPositionMode.value = 'append';
    els.publishPositionMode.disabled = true;
    els.publishPositionN.disabled = true;
    els.publishPositionN.innerHTML = '<option>—</option>';
  } else {
    els.publishPositionMode.disabled = false;
  }
  updatePositionUI();
}

function updatePositionUI() {
  const isNew = els.publishAlbum.value === '__new__';
  const mode = els.publishPositionMode.value;
  const album = jamplaysAlbums.find(a => a.slug === els.publishAlbum.value);
  const tracks = album?.tracks || [];

  if (isNew || mode === 'append') {
    els.publishPositionN.disabled = true;
    els.publishPositionN.innerHTML = isNew
      ? '<option>—</option>'
      : `<option>${tracks.length + 1}</option>`;
    return;
  }

  els.publishPositionN.disabled = false;
  if (mode === 'insert') {
    // Can insert at any slot from 1 to count+1
    let html = '';
    for (let i = 1; i <= tracks.length + 1; i++) {
      const labelTrack = i <= tracks.length ? tracks[i - 1] : null;
      const label = labelTrack
        ? `${i} (before "${labelTrack.title}")`
        : `${i} (at end)`;
      html += `<option value="${i}">${escapeHtml(label)}</option>`;
    }
    els.publishPositionN.innerHTML = html;
  } else if (mode === 'replace') {
    if (!tracks.length) {
      els.publishPositionN.innerHTML = '<option>—</option>';
      els.publishPositionN.disabled = true;
      return;
    }
    els.publishPositionN.innerHTML = tracks.map((t, i) =>
      `<option value="${i + 1}">${i + 1}. ${escapeHtml(t.title)}</option>`
    ).join('');
  }
}

function guessTrackType(t) {
  const brief = t.music_brief || {};
  if (brief.duet) return '(duet)';
  if (brief.instrumental || t.instrumental) return '(instrumental)';
  const title = (t.title || '').toLowerCase();
  if (title.includes('(duet)')) return '(duet)';
  if (title.includes('(instrumental)')) return '(instrumental)';
  return '';
}

function cleanupLyrics(raw) {
  if (!raw) return '';
  // Strip [Section] headers and (Speaker) prefixes that Suno used but JamPlays
  // shouldn't display. Keep the actual lyric lines.
  return raw.split('\n').map(line => {
    let l = line.trim();
    if (!l) return '';
    if (/^\[[^\]]+\]$/.test(l)) return ''; // section headers like [Verse 1]
    l = l.replace(/^\([^)]+\)\s*/, ''); // leading (Speaker)
    return l;
  }).filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n').trim();
}

async function handlePublishSubmit() {
  if (!publishContextTrack) return;
  const isNew = els.publishAlbum.value === '__new__';
  const displayTitle = els.publishDisplayTitle.value.trim();
  if (!displayTitle) {
    setStatus(els.publishStatus, 'Display title required.', 'error');
    return;
  }

  const payload = {
    trackId: publishContextTrack.id,
    displayTitle,
    trackType: els.publishTrackType.value || '',
    lyrics: els.publishLyrics.value,
    position: { mode: els.publishPositionMode.value },
  };
  if (payload.position.mode !== 'append') {
    payload.position.n = parseInt(els.publishPositionN.value, 10);
    if (!payload.position.n) {
      setStatus(els.publishStatus, 'Pick a position.', 'error');
      return;
    }
  }
  if (isNew) {
    const name = els.publishNewName.value.trim();
    if (!name) {
      setStatus(els.publishStatus, 'New album name required.', 'error');
      return;
    }
    payload.newAlbum = {
      name,
      year: parseInt(els.publishNewYear.value, 10) || new Date().getFullYear(),
      description: els.publishNewDesc.value.trim() || `A new album by JamSounds.`,
    };
  } else {
    payload.albumSlug = els.publishAlbum.value;
  }

  els.publishSubmit.disabled = true;
  setStatus(els.publishStatus, 'Publishing — this can take 30-60 seconds...', '');

  try {
    const res = await fetch(`${API}/publish-to-jamplays`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Publish failed');
    setStatus(
      els.publishStatus,
      `Published "${data.track.title}" as ${data.track.n} of ${data.trackCount}. ${data.url} (commit ${data.commit}) — JamPlays is deploying, refresh it in a minute.`,
      'success'
    );
    // Refresh cached albums so the next publish sees the updated tracklist
    refreshJamplaysAlbums();
  } catch (e) {
    setStatus(els.publishStatus, `Error: ${e.message}`, 'error');
  } finally {
    els.publishSubmit.disabled = false;
  }
}

init();
