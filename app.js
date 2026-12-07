const $ = (selector) => document.querySelector(selector);

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const formatDate = (value) => value ? new Date(`${value}T12:00:00`).toLocaleDateString('en-MY', {day:'numeric',month:'short',year:'numeric'}) : 'No due date';
const formatTimestamp = (seconds) => new Date(seconds * 1000).toLocaleString('en-MY', {day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit',timeZone:current?.timezone || 'UTC',timeZoneName:'short'});
const localToday = () => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`; };
function linkifyText(value) { return String(value ?? '').split(/(https?:\/\/[^\s<>"']+)/gi).map((part) => /^https?:\/\//i.test(part) ? `<a href="${escapeHtml(part)}" target="_blank" rel="noopener noreferrer">${escapeHtml(part)}</a>` : escapeHtml(part)).join(''); }
const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const scheduleFields = '#project-form [name="deadline"],#manage-form [name="deadline"],#task-form [name="due"],[data-plan-due],[data-task-due]';
const scheduleDateFormatters = new Map();
function scheduleMin(input) {
  const zone = input.closest('#project-form') ? deviceZone() :
    input.closest('#manage-form')?.elements.timezone.value || current?.timezone || deviceZone();
  try {
    if (!scheduleDateFormatters.has(zone)) {
      scheduleDateFormatters.set(zone, new Intl.DateTimeFormat('en-CA', {timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}));
    }
    const parts = Object.fromEntries(scheduleDateFormatters.get(zone).formatToParts(new Date()).map(({type,value}) => [type,value]));
    return parts.year + '-' + parts.month + '-' + parts.day;
  } catch { return localToday(); }
}
function refreshScheduleField(input) { input.min = scheduleMin(input); }
function refreshScheduleFields(root = document) {
  root.querySelectorAll(scheduleFields).forEach(refreshScheduleField);
}
function checkScheduleField(input, previous) {
  refreshScheduleField(input);
  if (input.value === previous) return true;
  if (input.value && input.value < input.min) {
    toast('Choose today or a later date in the project time zone.');
    input.reportValidity();
    return false;
  }
  return input.reportValidity();
}
function checkTrimmedField(input, label, min, max) {
  const length = [...input.value.trim()].length;
  const invalid = length < min || length > max;
  input.setCustomValidity(invalid ? (min ? `${label} needs ${min}–${max} characters.` : `${label} can be at most ${max} characters.`) : '');
  if (invalid) { input.reportValidity(); return false; }
  return true;
}
document.addEventListener('input', event => event.target.setCustomValidity?.(''));
function refreshHandInMax() {
  const now = new Date();
  $('#submission-when').max = localToday() + 'T' + String(now.getHours()).padStart(2,'0') + ':' + String(now.getMinutes()).padStart(2,'0');
}
document.addEventListener('focusin', event => {
  if (event.target.matches(scheduleFields)) refreshScheduleField(event.target);
  if (event.target.id === 'submission-when') refreshHandInMax();
});
let user = null, projects = [], current = null, currentId = null, authMode = 'login', activeView = 'overview';
let detailRequest = 0, workspaceRequest = 0, switchRequest = 0, pendingSwitch = 0, lastProjectRead = 0, polling = false;
const projectReads = new Map();
const projectDetailPath = id => '/projects/' + id + '?compact=true';
function readProject(id) {
  if (!projectReads.has(id)) projectReads.set(id, api(projectDetailPath(id)).finally(() => projectReads.delete(id)));
  return projectReads.get(id);
}
function setStartupMessage(message, retry = false) {
  $('#startup-state').hidden = !message;
  $('#startup-message').textContent = message || '';
  $('#startup-retry').hidden = !retry;
}
let selectedCalendarDate = '';
let calendarMonth = null;
let taskWeekOffset = 0, taskTimelineOffset = 0, taskWeekProject, teamView = 'month', teamCalendarScale = 'month';
let googleAvailable = false, microsoftAvailable = false, ilmuAvailable = false;
let lastRenderedDay = '';
let assistantProjectId = undefined, assistantRequest = 0;
let toastTimer;
let directThread = null, directPoll = null;
const draftKinds = ['brief', 'announcement', 'report'];
const savingSources = new Set();
let briefPreviewPending = false, briefPreviewRequest = 0;
const pendingRequirementSaves = new Map();
const requirementSaveQueues = new Map();
const aiStates = new Map();
const aiKey = (kind, id = currentId) => `${id}:${kind}`;
const fileHint = 'PDF, Word (.docx), image or text · up to 10 MB';
const draftKey = (kind, projectId = currentId) => `threadline-draft-${user?.id || 'guest'}-${projectId}-${kind}`;
const readDraft = (kind) => { try { return JSON.parse(localStorage.getItem(draftKey(kind)) || 'null'); } catch { return null; } };
const writeDraft = (kind, value, baseId) => { try { localStorage.setItem(draftKey(kind), JSON.stringify({value, baseId, savedAt:Date.now()})); } catch { toast('Local draft storage is full. Copy your text before leaving.'); } };
const clearDraft = (kind) => { try { localStorage.removeItem(draftKey(kind)); } catch {} };
const latestSource = (kind) => current?.sources?.find((source) => source.kind === kind);
function draftStatus(kind, source) {
  const draft = readDraft(kind), file = $(`#${kind}-file`);
  const el = $(`#${kind}-draft-status`);
  const conflict = (draft && draft.baseId !== (source?.id || 0)) || (file.files.length && Number(file.dataset.baseId ?? source?.id ?? 0) !== (source?.id || 0));
  el.textContent = conflict ? 'A teammate saved a newer version. Your changes are still here.' : draft ? 'Unsaved · this device.' : '';
  let controls = $(`#${kind}-draft-actions`);
  if (!controls) {
    controls = document.createElement('div'); controls.id = `${kind}-draft-actions`; controls.className = 'button-row draft-recovery'; el.after(controls);
    controls.innerHTML = `<button type="button" class="subtle-button" data-draft-action="compare" data-draft-kind="${kind}">View latest version</button><button type="button" class="secondary-button" data-draft-action="rebase" data-draft-kind="${kind}">Keep my draft and continue</button>`;
  }
  controls.hidden = !conflict || !canEdit();
  return draft;
}
function renderDraftEditor(kind, source) { const input = $(`#${kind}-input`); const draft = draftStatus(kind, source); input.value = draft ? draft.value : kind === 'announcement' ? '' : source?.content || ''; }
function allowProjectSwitch() { if (savingSources.size) { toast('Wait while the file is being saved.'); return false; } const pending = draftKinds.some((kind) => $(`#${kind}-file`).files.length); if (!pending) return true; if (!confirm('An uploaded file is selected but not saved. Switch projects and discard that selection?')) return false; draftKinds.forEach((kind) => { $(`#${kind}-file`).value = ''; }); return true; }
function toast(message) { const el = $('#toast'); const shell = $('#app-shell'); if (shell.hidden) { document.body.append(el); } else if (shell.classList.contains('is-new-workspace')) { $('#welcome-screen').append(el); } else { shell.querySelector('.topbar').after(el); } el.textContent = message; el.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 3600); }
async function api(path, options = {}) {
  const init = { credentials: 'same-origin', ...options };
  if (init.body && !(init.body instanceof FormData)) init.headers = { 'Content-Type': 'application/json', ...(init.headers || {}) };
  const response = await fetch(`/api${path}`, init);
  let data; try { data = await response.json(); } catch { data = {}; }
  if (!response.ok) { const error = new Error(typeof data.detail === 'string' ? data.detail : `Request failed (${response.status})`); error.status = response.status; error.ilmuState = response.headers.get('X-Threadline-Ilmu'); throw error; }
  return data;
}
const ilmuSettingsStates = new Set(['not_connected','key_rejected','default_unavailable']);
function ilmuConnectionMessage(error) {
  if (error.ilmuState === 'not_connected') return 'ILMUcode isn’t connected yet. Open API key settings and connect your key.';
  if (error.ilmuState === 'key_rejected') return 'ILMUcode couldn’t use your key. Check it or connect a new one in API key settings.';
  if (error.ilmuState === 'default_unavailable') return 'The default ILMUcode connection isn’t working. Connect your own key in API key settings, or ask the app owner to check it.';
  return '';
}
const json = (value) => JSON.stringify(value);
function canEdit() { return current && current.role !== 'teacher' && !current.archived_at; }
function requireProject() { if (!current) { toast('Create or join a project first.'); return false; } return true; }
function showAuth(mode = 'login') { setAuthMode(mode); const invite = new URLSearchParams(location.search).get('invite'); $('#microsoft-login').href = '/api/auth/microsoft/start' + (invite ? '?invite=' + encodeURIComponent(invite) : ''); $('#google-login').href = `/api/auth/google/start${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`; if ($('#direct-dialog').open) $('#direct-dialog').close(); $('#assistant-panel').hidden = true; $('#assistant-toggle').setAttribute('aria-expanded', 'false'); assistantProjectId = undefined; assistantRequest++; $('#invite-banner').hidden = !invite; $('#auth-screen').hidden = false; $('#app-shell').hidden = true; scrollTo({top:0}); }
function showApp() { setSidebarCollapsed(localStorage.getItem('threadline-sidebar-collapsed') === '1'); $('#auth-screen').hidden = true; $('#app-shell').hidden = false; $('#sidebar-top-name').textContent = user.name; $('#sidebar-top-initial').textContent = user.name[0].toUpperCase(); $('#top-initial').textContent = user.name[0].toUpperCase(); $('#overview-name').textContent = user.name; $('#overview-initial').textContent = user.name[0].toUpperCase(); renderProfile(); updateTopbarClock(); }
function updateTopbarClock() { const now = new Date(); $('#topbar-time').textContent = now.toLocaleTimeString('en-MY', {hour:'2-digit',minute:'2-digit',hour12:false}); $('#topbar-date').textContent = now.toLocaleDateString('en-MY', {day:'numeric',month:'short',year:'numeric',weekday:'short'}); }
setInterval(updateTopbarClock, 30000);
function setSidebarCollapsed(collapsed) { const shell = $('#app-shell'), button = $('#sidebar-collapse'); shell.classList.toggle('sidebar-collapsed', collapsed); button.setAttribute('aria-expanded', String(!collapsed)); button.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar'); button.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar'; localStorage.setItem('threadline-sidebar-collapsed', collapsed ? '1' : '0'); }
function renderProfile() {
  $('#profile-initial').textContent = user.name.slice(0, 1).toUpperCase();
  $('#profile-name').textContent = user.name;
  $('#profile-email').textContent = user.email;
  const connected = !!user.google_connected;
  const status = $('#profile-google-status');
  status.textContent = connected ? 'Connected' : googleAvailable ? 'Use the Google account with the same email as Threadline.' : 'Google sign-in is unavailable.';
  status.classList.toggle('is-connected', connected);
  $('#google-connect').hidden = connected || !googleAvailable;
  const microsoftConnected = !!user.microsoft_connected;
  $('#profile-microsoft').hidden = !microsoftAvailable && !microsoftConnected;
  $('#profile-microsoft-status').textContent = microsoftConnected ? 'Connected' : 'Link your Microsoft account to use it for sign-in.';
  $('#profile-microsoft-status').classList.toggle('is-connected', microsoftConnected);
  $('#microsoft-connect').hidden = microsoftConnected || !microsoftAvailable;
}
function setAuthPasswordVisibility(visible) {
  const password = $('#auth-password'), toggle = $('#auth-password-toggle');
  password.type = visible ? 'text' : 'password';
  toggle.setAttribute('aria-pressed', String(visible));
  toggle.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
}
function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === 'register';
  $('#auth-to-register').hidden = signup;
  $('#auth-to-login').hidden = !signup;
  $('#auth-heading').textContent = signup ? 'Create your account' : 'Sign in';
  $('#auth-name-wrap').hidden = !signup;
  $('#auth-password').autocomplete = signup ? 'new-password' : 'current-password';
  setAuthPasswordVisibility(false);
  $('#auth-submit').textContent = signup ? 'Create account' : 'Sign in';
  $('#auth-error').textContent = '';
}
async function loadProjects(preferredId, {list, deferDetail = false} = {}) {
  const revision = ++workspaceRequest, signedIn = user;
  let next = await (list || api('/projects'));
  if (revision !== workspaceRequest || user !== signedIn) return false;
  const invite = new URLSearchParams(location.search).get('invite');
  let joinedFromLink = false;
  if (invite) {
    try { const joined = await api('/join/' + encodeURIComponent(invite), {method:'POST'}); preferredId = joined.project_id; joinedFromLink = true; next = await api('/projects'); history.replaceState(null, '', location.pathname); toast('You joined the project.'); }
    catch (error) { toast(error.message); }
  }
  if (revision !== workspaceRequest || user !== signedIn) return false;
  const remembered = Number(localStorage.getItem('threadline-project-' + user.id));
  const id = [Number(preferredId), remembered].find(value => next.some(project => project.id === value)) || next[0]?.id || null;
  ++detailRequest;
  projects = next;
  currentId = id;
  if (current?.id !== id) current = null;
  renderAll();
  if (id && deferDetail && !joinedFromLink) {
    // Workspace cards need summaries, not the entire last-opened project.
    setTimeout(() => { if (user === signedIn && currentId === id && !pendingSwitch && !current) loadCurrent(false, true).catch(() => {}); }, 0);
  } else if (id) await loadCurrent(false);
  return joinedFromLink;
}
async function loadCurrent(refreshProjects = true, reuseRead = false) {
  const requestedId = currentId, signedIn = user, revision = ++detailRequest;
  const [newProjects, newCurrent] = await Promise.all([
    refreshProjects ? api('/projects') : Promise.resolve(null),
    requestedId ? (reuseRead ? readProject(requestedId) : api(projectDetailPath(requestedId))) : Promise.resolve(null),
  ]);
  if (user !== signedIn || currentId !== requestedId || revision !== detailRequest || pendingSwitch) return;
  const changed = (newProjects && JSON.stringify(newProjects) !== JSON.stringify(projects)) || JSON.stringify(newCurrent) !== JSON.stringify(current) || lastRenderedDay !== localToday();
  if (newProjects) projects = newProjects;
  current = newCurrent;
  lastProjectRead = Date.now();
  if (user && currentId) localStorage.setItem('threadline-project-' + user.id, String(currentId));
  if (changed) renderAll();
}
async function showProject(id, view) {
  const project = projects.find(item => item.id === id);
  if (!project || ((id !== currentId || pendingSwitch) && !allowProjectSwitch())) return;
  const signedIn = user, revision = ++switchRequest;
  if (current?.id === id && Date.now() - lastProjectRead < 30000 && !pendingSwitch) {
    navigate(view);
    return true;
  }
  pendingSwitch = revision;
  $('#project-opening-status span').textContent = 'Opening ' + project.name + '…';
  $('#project-opening-status').hidden = false;
  try {
    const detail = await readProject(id);
    if (user !== signedIn || revision !== switchRequest) return;
    ++detailRequest;
    if (current?.id !== id || JSON.stringify(current) !== JSON.stringify(detail)) {
      current = detail;
      currentId = id;
      renderAll();
    }
    lastProjectRead = Date.now();
    localStorage.setItem('threadline-project-' + user.id, String(id));
    navigate(view);
    return true;
  } catch (error) {
    if (user !== signedIn || revision !== switchRequest) return;
    throw error;
  } finally {
    if (revision === switchRequest) {
      pendingSwitch = 0;
      $('#project-opening-status').hidden = true;
    }
  }
}
const projectViews = ['project','brief','tasks','draft','check','people','activity','teacher'];
let pickerKey = '';
function renderProjectSwitcher() {
  const trigger = $('#project-switcher'), label = $('#project-switcher-label');
  const title = projects.find((p) => p.id === currentId)?.name || current?.name || 'Switch project';
  if (label.textContent !== title) {
    label.textContent = title;
    trigger.setAttribute('aria-label','Switch project: ' + title);
  }
  const rows = projects.map((p) => [p.id,p.name,projectColour(p),Boolean(p.archived_at)]);
  const key = JSON.stringify([currentId,rows]);
  if (pickerKey === key) return;
  pickerKey = key;
  const tick = '<svg class="ui-icon switcher-check" aria-hidden="true" viewBox="0 0 24 24"><path d="m5 12 4 4L19 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  $('#project-switcher-list').innerHTML = rows.map(([id,name,colour,archived]) => {
    const selected = id === currentId;
    return '<li><button type="button" data-switch-project="' + Number(id) + '" data-project-colour="' + colour + '"' + (selected ? ' aria-current="true"' : '') +
      '><span class="switcher-colour-dot" aria-hidden="true"></span><span class="switcher-option-name">' + escapeHtml(name) +
      (archived ? '<small>Archived</small>' : '') + '</span>' + (selected ? tick : '') + '</button></li>';
  }).join('');
}
function positionProjectSwitcher() {
  const panel = $('#project-switcher-panel');
  const rect = $('#project-switcher').getBoundingClientRect();
  const width = Math.min(Math.max(rect.width,238),innerWidth - 24);
  const below = innerHeight - rect.bottom - 16, above = rect.top - 16;
  const flip = below < 172 && above > below;
  panel.style.width = width + 'px';
  panel.style.left = Math.max(12,Math.min(rect.left,innerWidth - width - 12)) + 'px';
  panel.style.maxHeight = Math.max(0,Math.min(340,flip ? above : below)) + 'px';
  panel.style.top = (flip ? Math.max(8,rect.top - panel.offsetHeight - 6) : rect.bottom + 6) + 'px';
}
function syncNavigationContext() {
  const insideProject = !!current && projectViews.includes(activeView);
  const localNav = $('#project-detail-nav');
  const shell = $('#app-shell');
  shell.classList.toggle('project-mode', insideProject && current?.role !== 'teacher');
  shell.classList.toggle('sidebar-collapsed', !insideProject && localStorage.getItem('threadline-sidebar-collapsed') === '1');
  localNav.hidden = !insideProject || current?.role === 'teacher';
  localNav.querySelectorAll('[data-go]').forEach((button) => {
    if (button.dataset.go === activeView || (button.hasAttribute('data-report-workspace') && activeView === 'draft')) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  });
  const teams = projects.filter(project => !project.archived_at && ['owner','member'].includes(project.role));
  $('#sidebar-team-list').innerHTML = teams.length ? teams.map(project => {
    const name = escapeHtml(project.name);
    const preview = project.team_preview;
    const avatars = (preview?.initials || []).map(initial => '<span>' + escapeHtml(initial) + '</span>').join('');
    const extra = preview?.count > 3 ? '<span>+' + (preview.count - 3) + '</span>' : '';
    const count = preview ? '; ' + preview.count + (preview.count === 1 ? ' member' : ' members') : '';
    const selected = insideProject && current?.id === project.id ? ' aria-current="true"' : '';
    return `<button type="button" class="sidebar-team-preview" data-open-project="${project.id}" data-open-team data-project-colour="${projectColour(project)}" title="${name}" aria-label="Open ${name} team${count}"${selected}><span class="sidebar-team-glyph" aria-hidden="true"><svg class="ui-icon"><use href="#icon-folder"/></svg></span><strong>${name}</strong>${avatars ? `<span class="sidebar-team-avatars" aria-hidden="true">${avatars}${extra}</span>` : ''}</button>`;
  }).join('') : '<p class="sidebar-team-empty">No teams to show.</p>';
  $('#workspace-create').hidden = insideProject || ['overview','projects','profile','workspace-tasks','calendar'].includes(activeView);
  $('#project-switcher').hidden = !insideProject;
  if (!insideProject && $('#project-switcher-panel').matches(':popover-open')) $('#project-switcher-panel').hidePopover();
  $('#workspace-current').hidden = true;
}
function navigate(view) { if (projectViews.includes(view) && !current) view = 'projects'; if (current?.role === 'teacher' && projectViews.includes(view)) view = 'teacher'; if (view === 'teacher' && current?.role !== 'teacher') view = 'overview'; if (activeView === 'draft' && view !== 'draft' && readDraft('report')) toast('Your unsaved report draft is kept on this device. Save it before checking.'); activeView = view; syncWelcomeScreen(); syncNavigationContext(); if (user) sessionStorage.setItem(`threadline-view-${user.id}`, view); document.querySelectorAll('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${view}`)); document.querySelectorAll('.nav-item').forEach((el) => { const selected = projectViews.includes(view) ? el.dataset.view === 'projects' : (view === 'profile' ? el.dataset.go === 'profile' : el.dataset.view === view); el.classList.toggle('active',selected); if (selected) el.setAttribute('aria-current','page'); else el.removeAttribute('aria-current'); }); if (view === 'workspace-tasks') renderWorkspaceTasks(); if (view === 'calendar') renderOverviewCalendar(); if (view === 'brief') renderBrief(); if (view === 'tasks') void refreshTeamReport(); if (view === 'api-settings') { $('#api-settings-title').focus({preventScroll:true}); void loadIlmuSettings(); } for (const id of ['#top-initial','#sidebar-profile-top']) { if (view === 'profile') $(id).setAttribute('aria-current','page'); else $(id).removeAttribute('aria-current'); } if (view === 'profile') { $('#assistant-panel').hidden = true; $('#assistant-toggle').setAttribute('aria-expanded','false'); $('#profile-title').focus({preventScroll:true}); } $('.sidebar').classList.remove('open'); $('#menu-toggle').setAttribute('aria-expanded','false'); scrollTo({top:0,behavior:'smooth'}); if (view === 'teacher' || view === 'people') setTimeout(() => { if (activeView === view) maybeOpenTour(); },0); }
function renderAll() { lastRenderedDay = localToday(); renderOverview(); renderWorkspaceTasks(); renderNotifications(); renderMessages(); renderGlobalSearch(); renderProjectOverview(); renderBrief(); renderTasks(); renderCheck(); renderTeacherView(); syncAssistantProject(); document.querySelectorAll('#new-task-button,#save-brief,#save-announcement,#save-report,#add-resource,#add-deliverable').forEach((el) => { el.disabled = !canEdit() || Array.from(savingSources).some((kind) => el.id === `save-${kind}`); }); for (const kind of draftKinds) { $(`#${kind}-input`).readOnly = !canEdit() || savingSources.has(kind); $(`#${kind}-file`).disabled = !canEdit() || savingSources.has(kind); } refreshScheduleFields(); }
function renderMessages() {
  const comments = current?.role === 'teacher' ? [] : (current?.comments || []);
  const recent = [...comments].slice(-8).reverse();
  $('#message-list').innerHTML = recent.length ? recent.map((comment) => { const task = current?.tasks?.find((item) => item.id === comment.task_id); return `<button type="button" class="message-item" data-message-task="${comment.task_id}"><strong>${escapeHtml(comment.author || 'Team member')}</strong><span>${escapeHtml(comment.content || '')}</span><small>${escapeHtml(task?.title || current?.name || 'Project')}</small></button>`; }).join('') : '<p class="notification-empty">No team discussion in this project yet.</p>';
  $('#message-toggle').setAttribute('aria-label', recent.length ? `Messages, ${recent.length} recent in this project` : 'Messages, none in this project');
}
function closeMessages() { $('#direct-inbox').hidden = true; $('#direct-inbox').replaceChildren(); $('#message-panel').hidden = true; $('#message-toggle').setAttribute('aria-expanded','false'); }
async function renderDirectInbox() {
  const panel = $('#direct-inbox'), projectId = currentId;
  panel.hidden = true;
  panel.replaceChildren();
  if (!current || current.role === 'teacher') return;
  try {
    const peers = await api(`/projects/${projectId}/direct-messages`);
    if ($('#message-panel').hidden || projectId !== currentId) return;
    panel.hidden = false;
    panel.innerHTML = '<h3>Private messages</h3>' + (peers.length ? peers.map(peer =>
      `<button type="button" class="message-item" data-direct-peer="${Number(peer.peer_id)}"><strong>${escapeHtml(peer.name)}</strong></button>`
    ).join('') : '<p class="notification-empty">Start a private message from People.</p>') + '<h3>Task discussion</h3>';
  } catch {
    if ($('#message-panel').hidden || projectId !== currentId) return;
    panel.hidden = false;
    panel.textContent = 'Private messages could not load. Reopen Messages to retry.';
  }
}
function initialsOf(name) {
  return (name || '?').trim().split(/\s+/).filter(Boolean).slice(0,2).map(part => [...part][0]).join('').toUpperCase() || '?';
}
function paintDirectMessages(thread, earlier = false) {
  const history = $('#direct-history'), log = $('#direct-log');
  const pastHeight = history.scrollHeight;
  const follow = history.scrollHeight - history.scrollTop - history.clientHeight < 30;
  const earlierButton = $('#direct-older');
  earlierButton.hidden = !thread.hasOlder;
  if (!thread.rows.length) {
    log.innerHTML = '<li class="direct-empty">No messages yet. Start the conversation below.</li>';
    return;
  }
  log.innerHTML = thread.rows.map(message => {
    const mine = message.sender_id === user?.id;
    return `<li class="${mine ? 'mine' : 'theirs'}"><p>${escapeHtml(message.content)}</p><small>${mine ? 'You' : escapeHtml(thread.name)} &middot; ${escapeHtml(formatTimestamp(message.created_at))}</small></li>`;
  }).join('');
  if (earlier) history.scrollTop += history.scrollHeight - pastHeight;
  else if (follow) history.scrollTop = history.scrollHeight;
}
async function refreshDirectMessages(thread, earlier = false) {
  if (thread !== directThread || thread.loading) return;
  thread.loading = true;
  try {
    const result = await api(thread.path + (earlier ? '?before=' + thread.rows[0].id : ''));
    if (thread !== directThread) return;
    const oldRows = thread.rows;
    const merged = new Map([...oldRows, ...result.messages].map(row => [row.id,row]));
    thread.rows = Array.from(merged.values()).sort((a,b) => a.id-b.id);
    if (earlier || !oldRows.length) thread.hasOlder = result.has_older;
    if (earlier || !oldRows.length || oldRows.length !== thread.rows.length) paintDirectMessages(thread, earlier);
    if ($('#direct-status').textContent === 'Loading messages...' || thread.readFailed) $('#direct-status').textContent = '';
    thread.readFailed = false;
  } catch (error) {
    if (thread !== directThread) return;
    $('#direct-status').textContent = error.message;
    thread.readFailed = true;
    if ([401,403,404].includes(error.status)) {
      $('#direct-log').replaceChildren();
      $('#direct-older').hidden = true;
      $('#direct-content').disabled = true;
      $('#direct-send').disabled = true;
      thread.rows = [];
      clearInterval(directPoll);
    }
  } finally { thread.loading = false; }
}
function openDirectMessages(peerId) {
  const peer = current?.members?.find(member => member.id === peerId);
  if (!peer || peer.id === user?.id || !['owner','member'].includes(peer.role) || current.role === 'teacher') return;
  closeMessages();
  const dialog = $('#direct-dialog');
  if (dialog.open) return;
  directThread = {name:peer.name,path:`/projects/${currentId}/direct-messages/${peerId}`,rows:[],hasOlder:false};
  const thread = directThread;
  $('#direct-title').textContent = peer.name;
  $('#direct-avatar').textContent = initialsOf(peer.name);
  $('#direct-status').textContent = 'Loading messages...';
  $('#direct-content').value = '';
  $('#direct-content').disabled = !!current.archived_at;
  $('#direct-send').disabled = true;
  $('#direct-older').hidden = true;
  $('#direct-log').replaceChildren();
  dialog.showModal();
  void refreshDirectMessages(thread);
  directPoll = setInterval(() => { if (!document.hidden && dialog.open) void refreshDirectMessages(thread); }, 5000);
}
$('#direct-dialog').addEventListener('close', () => {
  clearInterval(directPoll);
  directThread = null;
  $('#direct-log').replaceChildren();
  $('#direct-content').value = '';
});
$('#direct-older').addEventListener('click', () => { if (directThread?.rows.length) void refreshDirectMessages(directThread,true); });
function updateDirectComposer() {
  const input = $('#direct-content');
  $('#direct-send').disabled = !directThread || input.disabled || input.readOnly || !input.value.trim();
}
$('#direct-content').addEventListener('input', updateDirectComposer);
$('#direct-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const thread = directThread, input = $('#direct-content'), send = $('#direct-send');
  const content = input.value.trim();
  if (!thread || send.disabled || !content) return;
  send.disabled = true;
  input.readOnly = true;
  try {
    const message = await api(thread.path, {method:'POST',body:json({content})});
    if (thread !== directThread) return;
    input.value = '';
    if (!thread.rows.some(row => row.id === message.id)) thread.rows.push(message);
    thread.rows.sort((a,b) => a.id-b.id);
    paintDirectMessages(thread);
    $('#direct-history').scrollTop = $('#direct-history').scrollHeight;
    $('#direct-status').textContent = '';
  } catch (error) {
    if (thread === directThread) $('#direct-status').textContent = error.message;
  } finally {
    if (thread === directThread) {
      input.readOnly = false;
      updateDirectComposer();
    }
  }
});
function renderGlobalSearch() {
  const input = $('#global-search-input'), results = $('#global-search-results'), query = input.value.trim().toLocaleLowerCase();
  if (!query) { results.hidden = true; input.setAttribute('aria-expanded','false'); results.replaceChildren(); return; }
  const matches = [];
  for (const project of projects) if (`${project.name} ${project.course || ''}`.toLocaleLowerCase().includes(query)) matches.push(`<button type="button" data-open-project="${project.id}"><strong>${escapeHtml(project.name)}</strong><small>Project · ${escapeHtml(project.course || 'Group project')}</small></button>`);
  if (current?.role !== 'teacher') for (const task of current?.tasks || []) if (`${task.title} ${task.evidence || ''}`.toLocaleLowerCase().includes(query)) matches.push(`<button type="button" data-search-global-task="${task.id}"><strong>${escapeHtml(task.title)}</strong><small>Task · ${escapeHtml(current.name)}</small></button>`);
  results.innerHTML = matches.length ? matches.slice(0,8).join('') : '<p>No matching projects or tasks.</p>';
  results.hidden = false; input.setAttribute('aria-expanded','true');
}
function renderNotifications() {
  const today = localToday();
  const soon = new Date(); soon.setDate(soon.getDate() + 7);
  const weekEnd = `${soon.getFullYear()}-${String(soon.getMonth() + 1).padStart(2, '0')}-${String(soon.getDate()).padStart(2, '0')}`;
  const alerts = [];
  for (const project of projects.filter((item) => !item.archived_at && item.role !== 'teacher' && item.submission_status !== 'Submitted')) {
    if (project.open_issues) alerts.push({project, kind:'issue', title:`${project.open_issues} open ${project.open_issues === 1 ? 'issue' : 'issues'}`, detail:'Needs a team response'});
    if (project.deadline && project.deadline <= weekEnd) alerts.push({project, kind:'deadline', title:project.deadline < today ? 'Project deadline passed' : 'Project deadline coming up', detail:formatDate(project.deadline)});
    for (const task of project.upcoming_tasks || []) {
      if (task.due && task.due <= weekEnd && task.status !== 'Submitted') alerts.push({project, kind:'task', title:task.title, detail:`${task.due < today ? 'Past due' : 'Due'} · ${formatDate(task.due)}`});
    }
  }
  const count = $('#notification-count');
  count.hidden = alerts.length === 0;
  count.textContent = alerts.length > 99 ? '99+' : String(alerts.length);
  $('#notification-toggle').setAttribute('aria-label', alerts.length ? `Notifications, ${alerts.length} active` : 'Notifications, none active');
  $('#notification-summary').textContent = alerts.length ? `${alerts.length} active` : 'All clear';
  $('#notification-list').innerHTML = alerts.length ? alerts.map(({project,kind,title,detail}) => `<button type="button" class="notification-item" data-notification-project="${project.id}" data-notification-kind="${kind}"><span class="notification-mark" aria-hidden="true">${kind === 'issue' ? '!' : kind === 'deadline' ? '◷' : '•'}</span><span><strong>${escapeHtml(title)}</strong><small>${escapeHtml(project.name)} · ${escapeHtml(detail)}</small></span></button>`).join('') : '<p class="notification-empty">No open issues or deadlines in the next 7 days.</p>';
}
function closeNotifications() { $('#notification-panel').hidden = true; $('#notification-toggle').setAttribute('aria-expanded', 'false'); }
function syncAssistantProject() {
  $('#assistant-project-name').textContent = current?.name || 'No project selected';
  const readyProjectId = current?.id ?? null;
  if (assistantProjectId === readyProjectId) return;
  assistantProjectId = readyProjectId;
  assistantAbort?.abort();
  assistantRequest++;
  $('#assistant-question').disabled = !current;
  $('#assistant-send').disabled = !current;
  document.querySelectorAll('[data-assistant-question]').forEach((button) => { button.disabled = !current; });
  $('#assistant-messages').replaceChildren();
  addAssistantMessage(current ? `You're viewing ${current.name}. Ask me about this project's progress, open problems or final check.` : 'Create or select a project to ask about its work.', 'assistant');
}
function addAssistantMessage(content, sender, references = [], bullets = []) {
  const message = document.createElement('div');
  message.className = `assistant-message ${sender}`;
  const paragraphs = sender === 'assistant' ? String(content ?? '').split(/\n[ \t]*\n/) : [content];
  paragraphs.filter(Boolean).forEach((paragraph) => {
    const body = document.createElement('p');
    body.textContent = paragraph.trim();
    message.append(body);
  });
  if (sender === 'assistant' && Array.isArray(bullets) && bullets.length) {
    const list = document.createElement('ul');
    list.className = 'assistant-answer-points';
    bullets.forEach((point) => {
      const item = document.createElement('li');
      item.textContent = point;
      list.append(item);
    });
    message.append(list);
  }
  if (references.length) {
    const links = document.createElement('div');
    links.className = 'assistant-references';
    references.forEach((reference) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.assistantRefType = reference.type;
      button.dataset.assistantRefId = reference.id;
      button.textContent = reference.type === 'tasks' ? 'Team progress' : `${reference.type === 'check' ? 'Final check' : reference.type === 'issue' ? 'Issue' : reference.type === 'requirement' ? 'Requirement' : 'Task'}: ${reference.label}`;
      links.append(button);
    });
    message.append(links);
  }
  $('#assistant-messages').append(message);
  message.scrollIntoView({block:'end'});
  return message;
}
function assistantErrorCopy(error, question) {
  const chinese = /[\u3400-\u9fff]/.test(question);
  let copy;
  if (error.status === 401) copy = ['Your session ended. Sign in again to ask about this project.', '登录已过期。重新登录后就能继续提问。'];
  else if ([403,404].includes(error.status)) copy = ['I can’t open that project right now. Reopen it and try again.', '我现在打不开这个项目。请重新打开项目再试。'];
  else if (error.status === 429) copy = ['Too many requests. Wait a little before sending your question again.', '现在请求有点多，等一下再发送就好。'];
  else if (error.name === 'AbortError' || error.status === 504) copy = ['I took too long to answer. Your question is still here, so you can send it again.', '这次回答等太久了。问题还在输入框里，你可以再发一次。'];
  else copy = ['I couldn’t answer just now. Your question is still here, so you can send it again.', '我刚刚没能回答。问题还在输入框里，你可以再发一次。'];
  return copy[+chinese];
}
let assistantAbort = null;
async function askAssistant(question) {
  const projectId = currentId, text = question.trim(), input = $('#assistant-question');
  if (!projectId || !text || input.disabled) return;
  if ([...text].length < 2) {
    input.setCustomValidity('Ask a question about this project.');
    input.reportValidity();
    input.setCustomValidity('');
    return;
  }
  const requestId = ++assistantRequest;
  const controller = new AbortController();
  assistantAbort = controller;
  const timer = setTimeout(() => controller.abort(), 26000);
  const active = () => requestId === assistantRequest && projectId === currentId;
  addAssistantMessage(text, 'user');
  const pending = addAssistantMessage(/[\u3400-\u9fff]/.test(text) ? '正在查看项目…' : 'Checking this project…', 'assistant');
  input.value = '';
  input.disabled = true;
  $('#assistant-send').disabled = true;
  document.querySelectorAll('[data-assistant-question]').forEach(button => { button.disabled = true; });
  try {
    const result = await api(`/projects/${projectId}/assistant`, {method:'POST',body:json({question:text}),signal:controller.signal});
    if (!active()) return;
    if (typeof result?.answer !== 'string' || !result.answer.trim()) throw new Error('Empty reply');
    pending.remove();
    const needsSettings = ilmuSettingsStates.has(result.state);
    if (needsSettings || ['unavailable','timeout','busy'].includes(result.state)) input.value = text;
    const message = addAssistantMessage(result.answer, 'assistant', Array.isArray(result.references) ? result.references : [], result.bullets);
    if (needsSettings) {
      const settings = document.createElement('button');
      settings.type = 'button';
      settings.className = 'subtle-button assistant-key-action';
      settings.textContent = 'API key settings';
      settings.addEventListener('click', () => {
        $('#assistant-panel').hidden = true;
        $('#assistant-toggle').setAttribute('aria-expanded','false');
        navigate('api-settings');
        $('#api-settings-title').focus();
      });
      message.append(settings);
      settings.scrollIntoView({block:'nearest'});
    }
  } catch (error) {
    if (!active()) return;
    pending.remove();
    input.value = text;
    addAssistantMessage(assistantErrorCopy(error,text), 'assistant');
  } finally {
    clearTimeout(timer);
    if (assistantAbort === controller) assistantAbort = null;
    if (active()) {
      input.disabled = false;
      $('#assistant-send').disabled = false;
      document.querySelectorAll('[data-assistant-question]').forEach(button => { button.disabled = false; });
      if (!$('#assistant-panel').hidden) input.focus();
    }
  }
}
function openAssistantReference(type, id) {
  let targetId;
  if (type === 'tasks') {
    navigate('tasks');
  } else if (type === 'task' || type === 'issue') {
    const taskId = type === 'issue' ? current?.issues?.find((issue) => issue.id === id)?.task_id : id;
    if (!taskId) return;
    navigate('tasks');
    openTeamTask(taskId);
  } else if (type === 'requirement') {
    navigate('brief');
    revealBriefRequirement(id);
    targetId = `requirement-${id}`;
  } else if (type === 'check') {
    navigate('check');
    targetId = 'check-results';
  } else return;
  $('#assistant-panel').hidden = true;
  $('#assistant-toggle').setAttribute('aria-expanded', 'false');
  if (targetId) setTimeout(() => document.getElementById(targetId)?.scrollIntoView({behavior:'smooth', block:'center'}), 120);
}
function syncWelcomeScreen() {
  const show = projects.length === 0 && !['profile', 'api-settings', 'projects', 'workspace-tasks', 'calendar'].includes(activeView);
  $('#app-shell').classList.toggle('is-new-workspace', show);
  $('#welcome-screen').hidden = !show;
}
function renderOverview() {
  syncWelcomeScreen();
  $('#welcome-name').textContent = user?.name || '';
  $('#view-overview').classList.toggle('has-project', projects.length > 0);
  $('#overview-role').textContent = current?.role === 'teacher' ? 'Invited teacher' : 'Project member';
  renderProjectSwitcher();
  $('#workspace-empty').hidden = projects.length !== 0;
  syncNavigationContext();
  const nearest = [...projects].filter((project) => project.role !== 'teacher' && !project.archived_at && project.deadline).sort((a, b) => a.deadline.localeCompare(b.deadline))[0];
  $('#hero-title').textContent = projects.length ? 'Keep every project on track' : 'Start your first project';
  $('#hero-course').textContent = `${projects.length} ${projects.length === 1 ? 'project' : 'projects'}`;
  $('#hero-deadline').textContent = nearest ? `Next due ${formatDate(nearest.deadline)}` : 'No deadline set';
  $('#hero-open').textContent = 'Create project';
  renderAllDeadlines();
  renderProjectLibrary();
  renderDashboardToday();
  $('#share-strip').hidden = !current || current.role === 'teacher';
  $('#invite-teacher').hidden = current?.role !== 'owner';
  $('#manage-project').hidden = current?.role !== 'owner';
  $('#leave-project').hidden = current?.role !== 'member';
  $('#open-teacher-share').hidden = current?.role !== 'owner';
  $('#export-shared').hidden = current?.role !== 'owner' || !current.teacher_shared_at;
  $('#archive-project').hidden = current?.role !== 'owner';
  $('#archive-project').textContent = current?.archived_at ? 'Reopen project' : 'Archive project';
  $('#assistant-toggle').hidden = !projects.length;
  if (!current) { $('#assistant-panel').hidden = true; $('#assistant-toggle').setAttribute('aria-expanded', 'false'); if (!['overview','projects','profile','workspace-tasks','calendar'].includes(activeView)) navigate('overview'); }
  if (!$('#project-search-dialog').open) $('#project-search-results').replaceChildren();
  if (activeView === 'calendar') renderOverviewCalendar();
}
let peopleFilter = 'team', peopleProject = null, peopleRenderKey = '';
function projectInviteUrl(code = current?.invite_code) {
  return code ? location.origin + location.pathname + '?invite=' + encodeURIComponent(code) : '';
}
function openPeopleInvite() {
  if (!canEdit() || !projectInviteUrl()) return;
  const dialog = $('#people-invite-dialog');
  if (dialog.open) return;
  dialog.dataset.project = String(currentId);
  $('#people-invite-url').value = projectInviteUrl();
  $('#people-teacher-form').reset();
  $('#people-teacher-form').hidden = current.role !== 'owner';
  $('#people-reset-link').hidden = current.role !== 'owner';
  $('#people-invite-status').textContent = '';
  dialog.showModal();
}
function renderProjectPeople() {
  if (peopleProject !== current?.id) {
    peopleProject = current?.id;
    peopleFilter = 'team';
    if ($('#people-invite-dialog').open) $('#people-invite-dialog').close();
  }
  const isStudent = current && current.role !== 'teacher';
  const members = isStudent ? (current.members || []) : [];
  const canManage = Boolean(canEdit() && current.role === 'owner');
  const team = members.filter((m) => m.role === 'member' || m.role === 'owner');
  const teachers = members.filter((m) => m.role === 'teacher');
  const list = (peopleFilter === 'teacher' ? teachers : team)
    .sort((a,b) => Number(b.role === 'owner') - Number(a.role === 'owner') || a.name.localeCompare(b.name));
  $('#project-people-count').textContent = current?.name || '';
  $('#project-people-invite').hidden = !canEdit() || !projectInviteUrl();
  $('#people-team-count').textContent = team.length;
  $('#people-teacher-count').textContent = teachers.length;
  $('#people-teacher-info').hidden = peopleFilter !== 'teacher';
  $('#people-teacher-sharing').hidden = !canManage;
  document.querySelectorAll('[data-people-filter]').forEach((b) => b.setAttribute('aria-pressed',String(b.dataset.peopleFilter === peopleFilter)));
  const empty = $('#people-empty');
  empty.hidden = list.length > 0;
  const emptyText = peopleFilter === 'teacher' ? 'No teachers added yet.' : 'No teammates yet.';
  if (empty.textContent !== emptyText) empty.textContent = emptyText;
  const signature = JSON.stringify([current?.id,peopleFilter,canManage,Boolean(canEdit()),user?.id,list]);
  if (peopleRenderKey === signature) return;
  peopleRenderKey = signature;
  const labels = {owner:'Owner',member:'Member',teacher:'Teacher · View only'};
  $('#project-people-list').innerHTML = list.map((m) => {
    const id = Number(m.id), self = id === Number(user?.id);
    const name = escapeHtml(m.name || 'Unnamed member');
    const initial = escapeHtml(initialsOf(m.name));
    const message = canEdit() && !self && m.role !== 'teacher'
      ? '<button type="button" class="secondary-button project-person-message" data-direct-peer="' + id + '" aria-label="Message ' + name + '" title="Message ' + name + '"><svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 5.5h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7l-5 3v-3H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z"/><path d="M8 9.5h8m-8 3h5"/></svg></button>' : '';
    const actions = canManage && !self && m.role !== 'owner'
      ? '<details class="people-row-menu"><summary aria-label="Manage ' + name + '">⋯</summary><button type="button" data-remove-member="' + id + '">Remove access</button></details>' : '';
    return '<li><div class="people-row-person"><span class="project-person-avatar" data-avatar-tone="' + (id % 4) + '" aria-hidden="true">' + initial + '</span><div class="project-person-identity"><strong>' + name + '</strong>' +
      (self ? '<span class="project-person-self">You</span>' : '') +
      '<span class="project-person-role' + (m.role === 'member' ? ' sr-only' : '') + '">' + labels[m.role] + '</span></div></div><div class="people-row-actions">' + message + actions + '</div></li>';
  }).join('');
}

function renderProjectOverview() {
  renderProjectProgress('project-overview');
  $('#project-home-title').textContent = current?.name || 'Project';
  $('#project-overview-meta').textContent = current ? [current.course || 'Group project', current.deadline ? `Due ${formatDate(current.deadline)} (${current.timezone || 'UTC'})` : 'No deadline set'].join(' · ') : '';
  if (current?.archived_at) $('#project-overview-meta').textContent += ' · Archived, read-only';
  renderProjectPeople();
  const tasks = current?.tasks || [];
  const requirements = (current?.requirements || []).filter((item) => item.active && !item.submission_logistics);
  const unreviewed = requirements.filter((item) => !item.confirmed).length;
  const hasBrief = (current?.sources || []).some((source) => source.kind === 'brief');
  const hasReport = (current?.sources || []).some((source) => source.kind === 'report');
  const covered = new Set(tasks.flatMap((task) => task.requirement_ids?.length ? task.requirement_ids : task.requirement_id ? [task.requirement_id] : []));
  const unplanned = requirements.filter((item) => item.confirmed && !covered.has(item.id)).length;
  const unassigned = tasks.filter((task) => !task.owner_id).length;
  const unfinished = tasks.filter((task) => task.status !== 'Submitted').length;
  const openIssues = (current?.issues || []).filter((issue) => !issue.resolved).length;
  const unmerged = tasks.filter((task) => task.status === 'Submitted' && !task.merged_to_report).length;
  $('#project-stat-requirements').textContent = String(requirements.filter((item) => item.confirmed).length);
  $('#project-stat-open-tasks').textContent = String(unfinished);
  $('#project-stat-submitted').textContent = String(tasks.length - unfinished);
  const next = current?.archived_at ? ['check','View final check','This project is archived. You can still view its records.']
    : current?.submission_status === 'Submitted' ? ['check','View hand-in','Your team has recorded the submission.']
    : !hasBrief ? ['brief','Add assignment brief','Start with the teacher’s original instructions.']
    : !requirements.length || unreviewed ? ['brief','Review requirements','Confirm what the team needs to deliver.']
    : !tasks.length || unplanned || unassigned ? ['tasks','Assign tasks','Give each requirement a task and each task an owner.']
    : unfinished || openIssues || unmerged ? ['tasks','Review team progress','Follow up on unfinished work, issues or contributions that still need to be merged.']
    : !hasReport ? ['draft','Add final report','Save the report version you want to check.']
    : ['check','Run final check','Compare the saved report with the confirmed requirements.'];
  const action = $('#project-next-action');
  action.dataset.go = next[0];
  action.textContent = next[1];
  $('#project-focus-list').textContent = next[2];
}
const projectFolderMotion = '<span class="project-folder-motion" aria-hidden="true"><span class="project-folder-back"></span><span class="project-folder-sheet"></span><span class="project-folder-flap"></span></span>';
function renderProjectLibrary() {
  const list = $('#project-library-grid');
  const sorted = [...projects].sort((a,b) => Number(!!a.archived_at) - Number(!!b.archived_at) || a.name.localeCompare(b.name) || a.id - b.id);
  $('#project-library-count').textContent = sorted.length + (sorted.length === 1 ? ' project' : ' projects');
  list.innerHTML = sorted.length ? sorted.map((project) => renderFolderTile(project, 'project-classroom-card')).join('') : '<div class="panel project-library-empty"><strong>No projects yet</strong><p>Add a project or join with an invitation.</p><button type="button" class="secondary-button" data-go="overview">Go to workspace home</button></div>';
}

function renderAllDeadlines() {
  const list = $('#all-deadlines-list');
  const sorted = [...projects].sort((a, b) => (a.deadline || '9999-12-31').localeCompare(b.deadline || '9999-12-31') || a.name.localeCompare(b.name));
  if (!sorted.length) {
    list.innerHTML = '<p class="deadlines-empty">Create a project to start your first folder.</p>';
    return;
  }
  list.innerHTML = sorted.map((project) => renderFolderTile(project, 'deadline-row')).join('');
}
function renderFolderTile(project, kind) {
  const title = escapeHtml(project.name);
  const tasks = project.all_tasks || [];
  const submitted = tasks.filter(task => task.status === 'Submitted').length;
  const percent = tasks.length ? Math.round(submitted*100/tasks.length) : 0;
  const extra = kind === 'deadline-row' && project.role !== 'teacher' && !project.archived_at ?
    '<span class="dashboard-folder-meta"><span>'+ (project.deadline ? 'Due '+escapeHtml(formatDate(project.deadline)) : 'No deadline')+
    '</span>'+(tasks.length ? '<span class="dashboard-folder-track" aria-hidden="true"><i style="width:'+percent+'%"></i></span><span>'+
      submitted+' of '+tasks.length+' submitted</span>' : '<span>No tasks yet</span>')+'</span>' : '';
  return '<button type="button" class="' + kind + ' folder-first" data-project-colour="' + projectColour(project) + '" data-open-project="' + project.id + '" title="' + title + '">' + projectFolderMotion + '<span class="folder-title">' + title + '</span>'+extra+'</button>';
}
const projectPalette = ['blue', 'sage', 'lavender', 'peach', 'gold', 'cocoa'];
function projectColour(project) {
  return projectPalette.includes(project.color) ? project.color : projectPalette[Math.abs(Number(project.id) || 0) % projectPalette.length];
}
function projectProgress() {
  if (!current || current.role === 'teacher' || current.archived_at) return null;
  const tasks = current.tasks || [];
  const daily = current.daily_progress;
  const stages = new Map((daily?.sections || []).map((section) => [Number(section.task_id), section.stage]));
  const weights = {no_update:0, working:35, evidence_shared:70, submitted:100};
  const hasReview = tasks.some(task => stages.has(Number(task.id)) && task.updated_at <= daily.created_at);
  const percent = tasks.length ? Math.round(tasks.reduce((total, task) => total + (task.status === 'Submitted' ? 100 : hasReview && task.updated_at <= daily.created_at ? (weights[stages.get(Number(task.id))] === 100 ? 0 : weights[stages.get(Number(task.id))] ?? 0) : 0), 0) / tasks.length) : 0;
  return {percent, source:hasReview ? `ILMUcode review · ${daily.local_date}` : 'Submitted tasks', caption:hasReview ? `${daily.reviewed_task_count} of ${daily.total_task_count} sections reviewed. Estimate based on saved updates and evidence.` : `${tasks.filter((task) => task.status === 'Submitted').length} of ${tasks.length} tasks submitted. AI estimate appears after an evening review.`};
}
function renderProjectProgress(place) {
  const section = $(`#${place}-progress`);
  const data = place === 'project-overview' && !(current?.tasks || []).length ? null : projectProgress();
  section.hidden = !data;
  if (!data) return;
  $(`#${place}-progress-title`).textContent = place === 'project-overview' ? 'Team progress' : current.name + ' progress';
  const source = $(`#${place}-progress-source`);
  if (source) source.textContent = data.source;
  $(`#${place}-progress-percent`).textContent = data.percent + '%';
  $(`#${place}-progress-meter`).value = data.percent;
  $(`#${place}-progress-caption`).textContent = data.caption;
}
function renderOverviewCalendar() {
  renderProjectProgress('calendar');
  const activeProjects = projects.filter((project) => !project.archived_at && project.role !== 'teacher');
  const events = activeProjects.flatMap((project) => [
    ...(project.deadline ? [{date:project.deadline, title:'Project deadline', project}] : []),
    ...(project.upcoming_tasks || []).filter((task) => task.due && task.status !== 'Submitted').map((task) => ({date:task.due, title:task.title, taskId:task.id, project})),
  ]).sort((a,b) => a.date.localeCompare(b.date) || Number(Boolean(a.taskId)) - Number(Boolean(b.taskId)) || a.project.name.localeCompare(b.project.name));
  const now = calendarMonth || new Date(), year = now.getFullYear(), month = now.getMonth(), today = localToday();
  const firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7;
  const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}-`;
  const byDay = new Map();
  for (const event of events) if (event.date.startsWith(monthPrefix)) {
    if (!byDay.has(event.date)) byDay.set(event.date, []);
    byDay.get(event.date).push(event);
  }
  if (!selectedCalendarDate.startsWith(monthPrefix)) selectedCalendarDate = today.startsWith(monthPrefix) && byDay.has(today) ? today : [...byDay.keys()].find(date => date >= today) || (today.startsWith(monthPrefix) ? today : byDay.keys().next().value || monthPrefix + '01');
  $('#calendar-title').textContent = now.toLocaleDateString('en-MY', {month:'long', year:'numeric'});
  $('#calendar-days').innerHTML = Array.from({length:firstWeekday}, () => '<span aria-hidden="true"></span>').join('') + Array.from({length:new Date(year,month+1,0).getDate()}, (_,index) => {
    const day=index+1, date=monthPrefix+String(day).padStart(2,'0'), entries=byDay.get(date) || [];
    const entryLabels = entries.map(event => event.taskId ? event.title : event.project.name + ' deadline');
    const dateLabel = formatDate(date) + (entryLabels.length ? ': ' + entryLabels.slice(0,2).join('; ') + (entryLabels.length > 2 ? '; more deadlines' : '') : '');
    const previews = entries.slice(0, 2).map((event,index) => `<span class="calendar-event-chip${event.taskId ? '' : ' project-deadline-mark'}" data-project-colour="${projectColour(event.project)}" title="${escapeHtml(entryLabels[index])}"><i></i><span>${escapeHtml(event.taskId ? event.title : event.project.name)}</span></span>`).join('');
    return `<button class="calendar-project-day${entries.length ? ' has-deadline' : ''}" type="button" data-calendar-date="${date}" aria-pressed="${date === selectedCalendarDate}" ${date === today ? 'aria-current="date"' : ''} aria-label="${escapeHtml(dateLabel)}"><b>${day}</b><span class="calendar-day-events" aria-hidden="true">${previews}${entries.length > 2 ? `<small>+${entries.length - 2} more</small>` : ''}</span></button>`;
  }).join('');
  const selected = $('#calendar-date-events');
  const groups = new Map();
  for (const event of byDay.get(selectedCalendarDate) || []) {
    const key = event.project.id;
    if (!groups.has(key)) groups.set(key, {project:event.project, events:[]});
    groups.get(key).events.push(event);
  }
  selected.innerHTML = '<h3>' + escapeHtml(formatDate(selectedCalendarDate)) + '</h3>' + (groups.size ?
    [...groups.values()].map(({project,events}) => {
      const due = events.some(event => !event.taskId);
      const tasks = events.filter(event => event.taskId);
      const name = escapeHtml(project.name);
      const heading = due
        ? `<button type="button" class="calendar-agenda-due" aria-label="${name}: project deadline" data-open-project="${project.id}"><span>${name}</span><small class="project-deadline-mark" aria-hidden="true">Deadline</small></button>`
        : name;
      const items = tasks.map(event => `<li><button type="button" class="overview-calendar-event" aria-label="${escapeHtml(event.title)}: ${name}" data-open-workspace-task="${event.taskId}" data-task-project="${project.id}">${escapeHtml(event.title)}</button></li>`).join('');
      return `<section class="calendar-agenda-project" data-project-colour="${projectColour(project)}"><h4>${heading}</h4>${items ? `<ul>${items}</ul>` : ''}</section>`;
    }).join('') : '<p class="calendar-empty-day">No deadlines on this day.</p>');

}

function sortedWorkspaceTasks(available, todayOnly) {
  const day = localToday();
  return available.flatMap((project) => (project.all_tasks || []).map((task) => ({...task, project_id:project.id, project_name:project.name, project_color:projectColour(project)})))
    .filter((task) => !todayOnly || (task.status !== 'Submitted' && task.due && task.due <= day))
    .sort((a,b) => (a.due || '9999-12-31').localeCompare(b.due || '9999-12-31') || a.project_name.localeCompare(b.project_name) || a.id - b.id);
}


function renderDashboardToday() {
  const available = projects.filter(project => !project.archived_at && project.role !== 'teacher');
  const today = localToday();
  const all = sortedWorkspaceTasks(available, false);
  const open = all.filter(task => task.status !== 'Submitted');
  const due = open.filter(task => task.due === today);
  const overdue = open.filter(task => task.due && task.due < today);
  const stats = [
    ['Open tasks',open.length], ['Submitted',all.length-open.length], ['Blocked',open.filter(task => task.status === 'Blocked').length],
  ];
  $('#dashboard-work-status').innerHTML = stats.map(([label,count]) =>
    '<div><strong>'+count+'</strong><span>'+label+'</span></div>').join('');
  const row = (task,late) => '<button type="button" class="dashboard-today-task" data-open-workspace-task="' +
    Number(task.id) + '" data-task-project="' + Number(task.project_id) + '"><span><strong>' +
    escapeHtml(task.title) + '</strong><small>' + escapeHtml(task.project_name) +
    '</small></span><span class="dashboard-task-due'+(late ? ' is-overdue' : '')+'">'+
    (late ? escapeHtml(formatDate(task.due)) : 'Today')+'</span></button>';
  const group = (label,list,late) => '<section class="dashboard-priority-group"><h3>'+label+
    (list.length ? ' <small>'+list.length+'</small>' : '')+'</h3>'+
    (list.length ? list.slice(0,4).map(task=>row(task,late)).join('') : '<p>None</p>')+'</section>';
  $('#dashboard-today-list').innerHTML = group('Today',due,false)+group('Overdue',overdue,true);
}
function renderWorkspaceTasks() {
  const select = $('#workspace-task-project');
  const selected = select.value;
  const available = projects.filter((project) => !project.archived_at && project.role !== 'teacher');
  select.innerHTML = '<option value="">All projects</option>' + available.map((project) => `<option value="${project.id}">${escapeHtml(project.name)}</option>`).join('');
  select.value = available.some((project) => String(project.id) === selected) ? selected : '';
  const today = localToday();
  const tasks = sortedWorkspaceTasks(available.filter(project => !select.value || String(project.id) === select.value), false);
  const active = tasks.filter(task => task.status !== 'Submitted');
  const submitted = tasks.filter(task => task.status === 'Submitted');
  $('#workspace-task-count').textContent = active.length ? active.length + (active.length === 1 ? ' open task' : ' open tasks') : '';
  const groups = [
    ['Overdue','overdue',active.filter(task => task.due && task.due < today)],
    ['Due today','today',active.filter(task => task.due === today)],
    ['Upcoming','upcoming',active.filter(task => task.due > today)],
    ['No due date','undated',active.filter(task => !task.due)],
  ];
  const styles = {'Blocked':'blocked','In progress':'working','Submitted':'submitted'};
  const renderRows = rows => '<div class="workspace-task-group-list">'+rows.map(task =>
    '<button type="button" class="workspace-task-row" data-open-workspace-task="'+Number(task.id)+'" data-task-project="'+
    Number(task.project_id)+'"><i class="workspace-task-dot" data-project-colour="'+escapeHtml(task.project_color)+'" aria-hidden="true"></i>'+
    '<span class="workspace-task-main"><strong>'+escapeHtml(task.title)+'</strong><small>'+escapeHtml(task.project_name)+'</small></span>'+
    '<span class="workspace-task-meta"><span class="workspace-task-status '+(styles[task.status] || 'todo')+'">'+escapeHtml(task.status)+'</span>'+
    (task.due ? '<small>'+escapeHtml(formatDate(task.due))+'</small>' : '')+'</span></button>').join('')+'</div>';
  const list = $('#workspace-task-list');
  const showSubmitted = list.querySelector('.workspace-task-completed')?.open && list.dataset.project === select.value;
  list.dataset.project = select.value;
  list.innerHTML = (active.length ? groups.filter(group=>group[2].length).map(([heading,klass,rows]) =>
    '<section class="workspace-task-group '+klass+'"><h2>'+heading+' <span>'+rows.length+'</span></h2>'+renderRows(rows)+'</section>').join('') :
    '<div class="workspace-task-empty"><strong>No open tasks</strong><p>'+
    (submitted.length ? 'See submitted work below.' : select.value ? 'Try another project.' : 'Tasks you add in a project will appear here.')+'</p></div>')+
    (submitted.length ? '<details class="workspace-task-completed"'+(showSubmitted?' open':'')+'><summary>Submitted ('+
      submitted.length+')</summary>'+renderRows(submitted)+'</details>' : '');
}
function extractionHint(source) {
  if (source?.extraction_status === 'unavailable') return 'Original saved. Text could not be read. Paste the text or upload a readable copy.';
  if (source?.extraction_status === 'partial') return 'Part of this file could not be read. Open the original and review any missing pages or visual details.';
  return '';
}
function renderAIAction(kind, disabled) {
  const final = kind === 'final', button = $(final ? '#run-check' : '#extract-requirements');
  const status = $(final ? '#report-ai-status' : '#brief-ai-status'), state = aiStates.get(aiKey(kind));
  button.disabled = disabled || !!state?.busy;
  if (!final) button.toggleAttribute('data-extracting', Boolean(state?.busy));
  button.textContent = state?.busy ? (final ? 'Checking…' : 'Extracting…') : (final ? 'Check report' : 'Extract requirements');
  status.classList.toggle('sr-only', !final && Boolean(state?.busy));
  status.textContent = !final && state?.busy ? 'Extracting requirements.' : state?.message || '';
  $(final ? '#final-connect-ilmu' : '#brief-connect-ilmu').hidden = !state?.showKeySettings;
  status.classList.toggle('is-error', !!state?.error);
}
async function runAIAction(kind, execute) {
  const id = currentId, key = aiKey(kind,id), render = kind === 'final' ? renderCheck : renderBrief;
  if (aiStates.get(key)?.busy) return;
  aiStates.set(key, {busy:true,message:'ILMUcode is working. You can keep using the project.'});
  render();
  try {
    const message = await execute(id);
    aiStates.set(key, {message});
    if (currentId === id) await loadCurrent();
  } catch (error) {
    const connection = ilmuConnectionMessage(error);
    aiStates.set(key, {error:true,showKeySettings:!!connection || /API key settings|ILMU_API_KEY/i.test(error.message),message:(connection || error.message) + ' Your saved files were not changed.'});
    if (currentId === id && error.status === 409) await loadCurrent().catch(() => {});
  } finally {
    if (currentId === id) render();
  }
}

function setBriefInputMode(mode) {
  const group = $('#brief-input-mode');
  group.dataset.mode = mode;
  $('#brief-dropzone').hidden = false;
  $('#brief-paste-option').hidden = false;
  $('#brief-file-name').hidden = false;
  $('#save-brief').textContent = current?.sources?.some((source) => source.kind === 'brief') ? 'Submit new version' : 'Submit brief';
}
function queueBriefRequirements(projectId, source) {
  if (!source || source.extraction_status === 'unavailable' || !source.content?.trim() || !canEdit() || !ilmuAvailable) return;
  const key = `threadline-auto-requirements-${projectId}-${source.id}`;
  if (sessionStorage.getItem(key) || aiStates.get(aiKey('extract', projectId))?.busy) return;
  sessionStorage.setItem(key, '1');
  queueMicrotask(() => {
    if (currentId === projectId) void runAIAction('extract', (id) => suggestBriefRequirements(id, source.id));
    else sessionStorage.removeItem(key);
  });
}
function editableBriefItems() {
  return (current?.requirements || []).filter(r => r.active && !r.submission_logistics);
}
function effectiveRequirementState(r) {
  return pendingRequirementSaves.get(r.id) ?? Boolean(r.confirmed);
}
function syncBriefSelection() {
  const items = editableBriefItems(), count = items.filter(effectiveRequirementState).length;
  const bar = $('#brief-selection-bar'), all = $('#brief-select-all'), badge = $('#requirements-count');
  bar.hidden = !canEdit() || !items.length;
  all.checked = items.length > 0 && count === items.length;
  all.indeterminate = count > 0 && count < items.length;
  all.setAttribute('aria-label', 'Select all ' + items.length + ' requirements');
  badge.hidden = !items.length;
  badge.textContent = count + ' confirmed · ' + (items.length - count) + ' to review';
  $('#brief-selection-status').textContent = items.some(r => pendingRequirementSaves.has(r.id)) ? 'Saving…' : '';
  for (const checkbox of $('#requirements-list').querySelectorAll('[data-confirm]')) {
    const choice = pendingRequirementSaves.get(Number(checkbox.dataset.confirm));
    if (choice !== undefined) checkbox.checked = choice;
  }
}
function queueRequirementChoices(items, checked) {
  if (!canEdit() || !items.length) return;
  const id = currentId;
  let queue = requirementSaveQueues.get(id);
  if (!queue) {
    queue = {items:new Map(), running:false, timer:null, user};
    requirementSaveQueues.set(id,queue);
  }
  for (const item of items) {
    if (effectiveRequirementState(item) === checked) continue;
    pendingRequirementSaves.set(item.id,checked);
    queue.items.set(item.id,checked);
  }
  syncBriefSelection();
  if (queue.items.size && !queue.running) {
    clearTimeout(queue.timer);
    queue.timer = setTimeout(() => flushRequirementChoices(id,queue),100);
  }
}
async function flushRequirementChoices(id, queue) {
  if (queue.running) return;
  queue.running = true;
  let changed = false;
  try {
    while (queue.items.size) {
      const batch = new Map([...queue.items].slice(0,500));
      for (const key of batch.keys()) queue.items.delete(key);
      try {
        if (queue.user !== user) throw new Error('Sign in again before confirming requirements.');
        await api('/projects/' + id + '/requirements/confirm',{method:'POST',body:json({choices:Object.fromEntries(batch)})});
        changed = true;
        if (currentId === id && queue.user === user) {
          for (const r of current?.requirements || []) {
            if (batch.has(r.id)) r.confirmed = batch.get(r.id);
          }
          if (current) current.final_input_hash = null;
        }
      } catch (error) {
        if (currentId === id && queue.user === user) toast('Could not save choices. ' + error.message);
      } finally {
        for (const key of batch.keys()) if (!queue.items.has(key)) pendingRequirementSaves.delete(key);
        if (currentId === id && queue.user === user) syncBriefSelection();
      }
    }
    if (changed && currentId === id && queue.user === user) await loadCurrent(false).catch(() => {});
  } finally {
    queue.running = false;
    if (queue.items.size) void flushRequirementChoices(id,queue);
    else {
      requirementSaveQueues.delete(id);
      if (currentId === id && queue.user === user) {
        const focused = document.activeElement?.closest('#requirements-list [data-confirm]');
        const focusedId = focused?.dataset.confirm;
        renderAll();
        if (focusedId) $('#requirements-list [data-confirm="' + focusedId + '"]')?.focus({preventScroll:true});
      }
    }
  }
}
$('#brief-select-all').addEventListener('change',event => queueRequirementChoices(editableBriefItems(),event.target.checked));
const briefPageSize = 6;
function updateBriefList() {
  const button = $('#more-brief-requirements');
  const rows = [...$('#requirements-list').querySelectorAll('.requirement-item')];
  const expanded = button.getAttribute('aria-expanded') === 'true';
  rows.forEach((row, index) => { row.hidden = !expanded && index >= briefPageSize; });
  button.hidden = rows.length <= briefPageSize;
  button.textContent = expanded ? 'Show fewer requirements' : 'Show ' + Math.max(0, rows.length - briefPageSize) + ' more requirements';
}
function revealBriefRequirement(id) {
  if (!document.getElementById('requirement-' + id)?.hidden) return;
  $('#more-brief-requirements').setAttribute('aria-expanded', 'true');
  updateBriefList();
}
$('#more-brief-requirements').addEventListener('click', (event) => {
  const button = event.currentTarget;
  const expand = button.getAttribute('aria-expanded') !== 'true';
  button.setAttribute('aria-expanded', String(expand));
  updateBriefList();
  if (expand) $('#requirements-list .requirement-item:nth-child(7) summary')?.focus();
});
$('#brief-preview').addEventListener('click', (event) => {
  const button = event.target.closest('#brief-toggle-full');
  if (!button) return;
  const open = button.getAttribute('aria-expanded') !== 'true';
  button.setAttribute('aria-expanded', String(open));
  $('#brief-short-text').hidden = open;
  $('#brief-full-text').hidden = !open;
  button.textContent = open ? 'Show less' : 'Show full brief';
});
const requirementIcons = {
  source: '<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7m-7 4h7"/>',
  assign: '<circle cx="9" cy="7.5" r="3"/><path d="M3 19v-1.5A4.5 4.5 0 0 1 7.5 13h3a4.5 4.5 0 0 1 4.5 4.5V19m4-11v6m-3-3h6"/>',
  edit: '<path d="m15 5 4 4M4 20l4-1L20 7l-4-4L4 15z"/>',
  remove: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7"/>'
};
function requirementIcon(type, attribute, label, id) {
  return '<button type="button" class="brief-requirement-icon" ' + attribute + '="' + id + '" aria-label="' + label + '" title="' + label + '"><svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + requirementIcons[type] + '</svg></button>';
}
function requirementSourceMatch(r) {
  const source = current?.sources?.find(item => item.id === r?.source_id);
  const quote = r?.source_quote?.trim();
  if (!source || !quote) return null;
  const content = source.content || '';
  const offset = content.indexOf(quote);
  return offset < 0 ? null : {source, quote, content, offset};
}
$('#requirements-list').addEventListener('click', (event) => {
  const button = event.target.closest('[data-brief-source]');
  if (!button) return;
  const match = requirementSourceMatch(current?.requirements?.find(r => r.id === Number(button.dataset.briefSource)));
  if (!match) return;
  const {source,quote,content,offset} = match;
  const end = offset + quote.length;
  const before = content.slice(Math.max(0, offset - 240), offset);
  const after = content.slice(end, Math.min(content.length, end + 240));
  const clean = (text) => text.replace(/\s+/g, ' ').replace(/([.!?])(?=\d+\.\s|Task\s+\d)/g, '$1\n').trim();
  const previousBoundary = Math.max(before.lastIndexOf('. '), before.lastIndexOf('? '), before.lastIndexOf('! '), before.lastIndexOf('\n'));
  const nextBoundary = after.search(/[.!?](?:\s|$)|\n/);
  const prefix = previousBoundary < 0 ? '' : clean(before.slice(previousBoundary + 1));
  const suffix = nextBoundary < 0 ? '' : clean(after.slice(0, nextBoundary + 1));
  const mark = document.createElement('mark');
  mark.textContent = clean(quote);
  $('#requirement-source-name').textContent = (source.filename || 'Pasted instructions') + (source.has_original ? ' · Saved text' : '');
  $('#requirement-source-context').replaceChildren(prefix ? prefix + ' ' : '', mark, suffix ? ' ' + suffix : '');
  const download = $('#requirement-source-download');
  download.hidden = !source.has_original;
  if (source.has_original) download.href = '/api/projects/' + currentId + '/sources/' + source.id + '/file';
  else download.removeAttribute('href');
  $('#requirement-source-dialog').showModal();
});
let briefPaneProject = null, briefPane = 'original', briefPaneCanReview = false;
function setBriefPane(pane, focus = false) {
  briefPane = pane === 'requirements' && briefPaneCanReview ? 'requirements' : 'original';
  const reviewing = briefPane === 'requirements';
  $('#view-brief').dataset.pane = briefPane;
  $('#brief-page-title').textContent = reviewing ? 'Requirements' : 'Assignment brief';
  $('#brief-pane-back').hidden = !reviewing;
  $('#brief-pane-requirements').hidden = reviewing || !briefPaneCanReview;
  if (focus) {
    $('#brief-page-title').focus({preventScroll:true});
    $('#view-brief').scrollIntoView({block:'start'});
  }
}
$('#brief-pane-back').addEventListener('click', () => setBriefPane('original', true));
$('#brief-pane-requirements').addEventListener('click', () => setBriefPane('requirements', true));
function renderBrief() {
  const brief = current?.sources?.find((s) => s.kind === 'brief');
  briefPaneCanReview = Boolean(brief || current?.requirements?.length);
  if (briefPaneProject !== (current?.id ?? null)) {
    briefPaneProject = current?.id ?? null;
    briefPane = briefPaneCanReview && !readDraft('brief') && brief?.extraction_status !== 'unavailable' ? 'requirements' : 'original';
  }
  setBriefPane(briefPane);
  $('#view-brief').classList.toggle('has-brief', !!brief || !!current?.requirements?.length);
  $('#brief-section-help').textContent = brief ? 'Read the saved brief, then edit the text or replace the file.' : 'Upload a file or paste the instructions.';
  renderDraftEditor('brief', brief);
  const preview = $('#brief-preview');
  preview.hidden = !brief;
  const previewKey = brief ? `${currentId}:${brief.id}` : '';
  if (!brief) { preview.replaceChildren(); delete preview.dataset.source; }
  if (brief && preview.dataset.source !== previewKey) {
    preview.dataset.source = previewKey;
    const fileUrl = `/api/projects/${currentId}/sources/${brief.id}/file`;
    const suffix = (brief.filename || '').split('.').pop().toLowerCase();
    const file = brief.has_original;
    const original = suffix === 'pdf'
      ? '<iframe class="brief-file-frame" loading="lazy" src="' + fileUrl + '?inline=true" title="Original PDF"></iframe>'
      : suffix === 'docx'
        ? '<iframe class="brief-file-frame" sandbox loading="lazy" src="' + fileUrl + '?preview=true" title="Word document preview"></iframe>'
        : ['png','jpg','jpeg','webp'].includes(suffix)
          ? '<img class="brief-file-image" loading="lazy" src="' + fileUrl + '?inline=true" alt="Original assignment file"/>'
          : '';
    const plain = !file || suffix === 'txt';
    const pasted = brief.content || '';
    const short = pasted.split(/\r?\n/).slice(0, 8).join('\n').slice(0, 520).trimEnd();
    const long = short.length < pasted.trimEnd().length;
    const copy = plain ? '<div class="brief-readable-copy"><pre id="brief-short-text">' + escapeHtml(short || 'No text saved.') + '</pre>' +
      (long ? '<pre id="brief-full-text" tabindex="0" aria-label="Full assignment brief" hidden>' + escapeHtml(pasted) + '</pre><div class="brief-preview-actions"><button type="button" class="secondary-button" id="brief-toggle-full" aria-controls="brief-full-text" aria-expanded="false">Show full brief</button></div>' : '') + '</div>' : '';
    preview.innerHTML = '<div class="brief-document-heading"><div><span class="brief-preview-label">Original brief</span><strong>' + escapeHtml(brief.filename || 'Pasted instructions') + '</strong></div>' +
      (file ? '<a class="subtle-button" href="' + fileUrl + '" download>Download original</a>' : '') +
      '</div>' + (file ? original : '') + copy;
  }
  const reading = $('#brief-reading-status');
  const warning = brief?.extraction_status === 'unavailable' ? 'AI could not read this file.' : brief?.extraction_status === 'partial' ? 'AI could only read part of this file. Check the original.' : '';
  reading.hidden = !warning;
  reading.textContent = warning;
  const editor = $('#brief-edit');
  const editorKey = String(currentId) + ':' + (brief?.id || '');
  if (editor.dataset.sourceKey !== editorKey) {
    editor.dataset.sourceKey = editorKey;
    editor.open = !brief || !!readDraft('brief') || $('#brief-file').files.length > 0;
  }
  const briefEditLabel = $('#brief-edit-label');
  briefEditLabel.setAttribute('aria-label', brief ? 'Edit original brief' : 'Add brief');
  briefEditLabel.title = brief ? 'Edit original brief' : 'Add brief';
  editor.classList.toggle('has-original-brief', !!brief);
  editor.hidden = !canEdit();
  setBriefInputMode($('#brief-file').files.length ? 'file' : readDraft('brief') ? 'text' : $('#brief-input-mode').dataset.mode || 'file');
  renderDraftEditor('announcement', latestSource('announcement'));
  const sourceLabel = (source) => `${source.kind === 'announcement' ? 'Update' : 'Brief'} #${source.id} · ${formatTimestamp(source.created_at)}${source.filename ? ` · ${source.filename}` : ''}`;
  const sources = (current?.sources || []).filter((source) => ['brief','announcement'].includes(source.kind));
  $('#extract-source-wrap').hidden = sources.filter((source) => source.extraction_status !== 'unavailable').length < 2;
  const selected = Number($('#extract-source').value);
  $('#extract-source').innerHTML = sources.length ? sources.map((source) => `<option value="${source.id}" ${source.extraction_status === 'unavailable' ? 'disabled' : ''}>${escapeHtml(sourceLabel(source))}</option>`).join('') : '<option value="">Save a brief or teacher update first</option>';
  const nextSource = sources.find((source) => source.id === selected && source.extraction_status !== 'unavailable') || sources.find((source) => source.kind === 'brief' && source.extraction_status !== 'unavailable') || sources.find((source) => source.extraction_status !== 'unavailable');
  $('#extract-source').value = nextSource?.id || '';
  renderAIAction('extract', !canEdit() || !nextSource);
  $('#brief-extraction').textContent = '';
  $('#announcement-extraction').textContent = extractionHint(latestSource('announcement'));
  const history = (kind) => (current?.sources || []).filter((source) => source.kind === kind).map((source) => `<button type="button" class="history-row" data-open-source="${source.id}" data-source-kind="${kind}">${escapeHtml(sourceLabel(source))}</button>`).join('') || '<p class="field-help">None saved yet.</p>';
  $('#brief-history').innerHTML = history('brief');
  $('#announcement-history').innerHTML = history('announcement');
  const requirements = current?.requirements || [];
  if (!requirements.length && activeView === 'brief') queueBriefRequirements(currentId, brief);
  $('#jump-to-brief-preview').hidden = true;
  const activeRequirements = requirements.filter((r) => r.active && !r.submission_logistics);
  const submissionTiming = requirements.filter((r) => r.active && r.submission_logistics);
  let timingNote = $('#submission-timing-note');
  if (!timingNote) { timingNote = document.createElement('div'); timingNote.id = 'submission-timing-note'; timingNote.className = 'submission-timing-note'; $('#requirements-list').after(timingNote); }
  timingNote.hidden = !submissionTiming.length;
  if (submissionTiming.length) timingNote.innerHTML = `<strong>Submission timing</strong><p>${submissionTiming.length} saved ${submissionTiming.length === 1 ? 'instruction is' : 'instructions are'} excluded from the report text check. ${current.deadline ? `Project deadline: ${escapeHtml(formatDate(current.deadline))}.` : 'Set the project deadline so the team can track it.'}</p>${current?.role === 'owner' && !current.deadline ? '<button type="button" class="secondary-button" data-set-project-deadline>Set project deadline</button>' : ''}`;
  const list = $('#requirements-list'), more = $('#more-brief-requirements');
  const extracting = Boolean(aiStates.get(aiKey('extract'))?.busy);
  list.setAttribute('aria-busy', String(extracting));
  const skeleton = '<div class="requirements-skeleton" aria-hidden="true"><i></i><i></i><i></i></div>';
  const sameListProject = list.dataset.project === String(currentId);
  if (!sameListProject) more.setAttribute('aria-expanded', 'false');
  list.dataset.project = String(currentId);
  const openDetails = new Set(sameListProject ? [...list.querySelectorAll('details[open]')].map(el => el.closest('.requirement-item').id) : []);
  const ordered = [...requirements].sort((a,b) => Number(!!b.active) - Number(!!a.active) || Number(!!a.submission_logistics) - Number(!!b.submission_logistics));
  const taskUsed = new Set((current?.tasks || []).flatMap(t => [...(t.requirement_ids || []), t.requirement_id]));
  list.innerHTML = ordered.length ? ordered.map((r) => {
    const id = 'requirement-' + r.id;
    const labels = r.active ? (r.supersedes_id ? 'Replaces #' + r.supersedes_id : '') : 'Superseded';
    const actions = canEdit() && r.active
      ? requirementIcon('edit','data-edit-requirement','Correct checklist item',r.id) + requirementIcon('remove','data-remove-requirement','Remove item',r.id)
      : '';
    const match = requirementSourceMatch(r);
    const needsReview = r.review_status === 'needs_review';
    const reviewBadge = needsReview ? '<span class="review-tag">Needs review</span>' : '';
    const choiceBadge = r.choice_rule ? '<span class="choice-tag">Choice</span>' : '';
    const unmatched = r.source_quote && !match ? '<small>Saved quote (not located): '+escapeHtml(r.source_quote)+'</small>' :
      needsReview ? '<small>Compare this suggestion with the original brief before confirming.</small>' : '';
    const sourceAction = match ? requirementIcon('source','data-brief-source','View source passage',r.id) : '';
    const taskAction = canEdit() && r.active && r.confirmed && !r.submission_logistics && !taskUsed.has(r.id) ?
      requirementIcon('assign','data-requirement-task','Assign task',r.id) : '';
    const tools = sourceAction + actions + taskAction;
    const extra = (labels ? '<small>'+escapeHtml(labels)+'</small>' : '') + unmatched;
    return '<div class="requirement-item' + (r.active ? '' : ' superseded') + '" id="' + id + '">' +
      (r.submission_logistics ? '<span class="submission-tag">Timing</span>' : '<input type="checkbox" data-confirm="' + r.id + '" ' + (effectiveRequirementState(r) ? 'checked ' : '') + (!canEdit() || !r.active ? 'disabled ' : '') + 'aria-labelledby="' + id + '-text"/>') +
      '<div class="brief-checklist-body"><div class="brief-checklist-line"><strong id="' + id + '-text">'  + escapeHtml(r.text) + reviewBadge + choiceBadge + '</strong>' +
      (tools ? '<div class="brief-requirement-icons">' + tools + '</div>' : '') + '</div>' +
      (extra ? '<details class="brief-checklist-details"'+(openDetails.has(id)?' open':'')+'><summary>Details</summary>'+extra+'</details>' : '') +
      '</div></div>';
  }).join('') : extracting ? skeleton : '<div class="empty-state"><strong>' + 'No requirements yet.' + '</strong><p>' + (brief ? 'Let AI draft a checklist, or add an item.' : 'Add the original brief to begin.') + '</p></div>';
  updateBriefList();
  syncBriefSelection();
  $('#task-requirement').innerHTML = activeRequirements.filter((r) => r.confirmed).map((r) => `<label class="check-label"><input type="checkbox" name="requirement_ids" value="${r.id}"/>${escapeHtml(r.text)}</label>`).join('') || '<p class="field-help">No confirmed report requirements yet.</p>';
  $('#open-requirement-row').hidden = !canEdit();
  const requirementRow = $('#requirement-add-row');
  if (!canEdit() || (requirementRow.dataset.project && requirementRow.dataset.project !== String(currentId))) closeRequirementRow();
  requirementRow.dataset.project = String(currentId);
  $('#task-owner').innerHTML = '<option value="">Unassigned</option>' + (current?.members || []).filter((m) => m.role !== 'teacher').map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join('');
  if ((current?.members || []).filter((m) => m.role !== 'teacher').length === 1) $('#task-owner').value = String(user?.id || '');
  $('#task-participants').innerHTML = (current?.members || []).filter((m) => m.role !== 'teacher').map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join('');
}
function taskEstimate(task) {
  const tracking = current?.report_tracking;
  const estimate = ['checked','partial'].includes(tracking?.status) ? tracking.items?.find(item => item.task_id === task.id)?.percent : null;
  return task.status !== 'Submitted' && Number.isInteger(estimate) && estimate >= 0 && estimate <= 100 ? estimate : null;
}
function taskProgress(task, compact = false) {
  const estimate = taskEstimate(task);
  if (estimate !== null) {
    return `<span class="month-task-progress"><progress value="${estimate}" max="100" aria-label="AI estimated completion"></progress><small>AI estimate · ${estimate}%</small></span>`;
  }
  const stage = task.status === 'Submitted' ? 3 : task.status === 'Not started' ? 0 : 2;
  return `<span class="month-task-progress"><span class="task-stage-track" aria-hidden="true">${[1,2,3].map(step => `<i class="${step <= stage ? 'filled' : ''}"></i>`).join('')}</span> ${compact ? '' : `<small>${escapeHtml(task.status)}</small>`}</span>`;
}
function recentTaskReviews() {
  const entries = new Map();
  for (const check of current?.checks || []) {
    if (check.kind !== 'task' || entries.has(check.task_id)) continue;
    const findings = JSON.parse(check.result_json || '[]');
    const issue = findings.find(item => item.status === 'possible_gap') || findings.find(item => item.status === 'unable_to_determine');
    entries.set(check.task_id, check.stale ? {label:'AI review outdated'} :
      issue ? {label:issue.status === 'possible_gap' ? 'AI: possible gap' : 'AI: cannot verify',reason:issue.question || issue.reason} :
      findings.some(item => item.status === 'evidence_found') ? {label:'AI: evidence found'} : null);
  }
  return entries;
}
function taskHasAiSuggestion(task, review) {
  return task.status !== 'Submitted' && (review?.label === 'AI: possible gap' || Boolean(reportEstimateItem(task.id)?.next_step));
}
function calendarTaskBar(task, review) {
  const estimate = taskEstimate(task);
  const stage = task.status === 'Submitted' ? 3 : task.status === 'Not started' ? 0 : 2;
  const status = estimate === null ? task.status : `AI estimate ${estimate}%`;
  return `<span class="month-task-preview" aria-hidden="true" title="${escapeHtml([task.title,status,review?.label].filter(Boolean).join(' · '))}"><span>${escapeHtml(task.title)}</span>${estimate === null ?
    `<i class="month-preview-stages ${task.status === 'Blocked' ? 'is-blocked' : ''}">${[1,2,3].map(step => `<b ${step <= stage ? 'class="filled"' : ''}></b>`).join('')}</i>` :
    `<i class="month-preview-estimate"><b style="width:${estimate}%"></b></i>`}${estimate !== null || review ? `<em class="calendar-ai-note">${escapeHtml(estimate !== null ? 'AI ' + estimate + '%' : review.label)}</em>` : ''}</span>`;
}
const teamDateKey = value => value.getFullYear() + '-' + String(value.getMonth()+1).padStart(2,'0') + '-' + String(value.getDate()).padStart(2,'0');
function teamWorkRow(task, review, dueIndex = null) {
  const estimate = taskEstimate(task);
  const initials = (task.owner_name || '?').trim().split(/\s+/).slice(0,2).map(word => [...word][0] || '').join('').toUpperCase();
  const owner = task.owner_name || 'Unassigned';
  return `<button type="button" class="team-work-row ${dueIndex !== null ? 'timeline-row' : 'list-row'}" data-team-work-task="${task.id}">
    <span class="team-work-title">${dueIndex !== null ? `<span class="task-teammate-avatar" aria-hidden="true">${escapeHtml(initials)}</span>` : ''}<span><strong>${escapeHtml(task.title)}</strong>${dueIndex !== null ? `<small>${escapeHtml(owner)}</small>` : ''}</span></span>
    ${dueIndex === null ? `<span class="team-row-owner"><span class="task-teammate-avatar" aria-hidden="true">${escapeHtml(initials)}</span><small>${escapeHtml(owner)}</small></span>` : ''}
    ${dueIndex !== null ? `<span class="timeline-rail" aria-hidden="true">${Array.from({length:7},(_,i) => `<i>${dueIndex === i ? '<b></b>' : ''}</i>`).join('')}</span>` : ''}
    <span class="team-work-date">${escapeHtml(formatDate(task.due))}${estimate !== null ? `<small>${escapeHtml(task.status)}</small>` : ''}</span>
    <span class="team-work-progress">${taskProgress(task)}${taskHasAiSuggestion(task,review) ? '<small class="team-work-ai">AI suggestion</small>' : review ? `<small class="team-work-ai">${escapeHtml(review.label)}</small>` : ''}</span>
  </button>`;
}
function renderTeamTimeline(tasks, reference, reviews) {
  const start = new Date(reference.getTime());
  start.setDate(start.getDate() - (start.getDay() + 6) % 7 + taskTimelineOffset * 7);
  const days = Array.from({length:7}, (_,i) => { const day = new Date(start.getTime()); day.setDate(day.getDate()+i); return day; });
  const keys = days.map(teamDateKey);
  const planned = tasks.filter(task => keys.includes(task.due)).sort((a,b) => a.due.localeCompare(b.due) || a.title.localeCompare(b.title));
  $('#task-week-range').textContent = formatDate(keys[0]) + ' – ' + formatDate(keys[6]);
  const header = `<div class="team-timeline-header"><span>Task</span><span class="timeline-rail">${days.map((day,i) => `<span class="${keys[i] === teamDateKey(reference) ? 'is-today' : ''}${keys[i] === current?.deadline ? ' project-deadline-mark' : ''}" ${keys[i] === current?.deadline ? 'title="Project deadline"' : ''}>${day.toLocaleDateString('en-MY',{weekday:'short'})}<b>${day.getDate()}</b></span>`).join('')}</span><span>Progress</span></div>`;
  const deadlineInWeek = keys.includes(current?.deadline);
  $('#task-week-grid').innerHTML = (deadlineInWeek ? `<p class="team-deadline-note"><span class="project-deadline-mark">Project deadline</span> ${escapeHtml(formatDate(current.deadline))}</p>` : '') + header + (planned.length ? planned.map(task => teamWorkRow(task,reviews.get(task.id),keys.indexOf(task.due))).join('') :
    '<p class="team-view-empty">No tasks are due this week. Switch weeks or open List to see all tasks.</p>');
}
function renderTeamList(tasks, reviews) {
  $('#task-week-range').textContent = '';
  const order = ['Not started','In progress','Blocked','Submitted'];
  const columns = '<div class="team-list-columns" aria-hidden="true"><span>Task</span><span>Owner</span><span>Due date</span><span>Progress &amp; AI review</span></div>';
  $('#task-week-grid').innerHTML = tasks.length ? columns + order.map(status => {
    const rows = tasks.filter(task => task.status === status).sort((a,b) => (a.due || '9999').localeCompare(b.due || '9999') || a.title.localeCompare(b.title));
    return rows.length ? `<section class="team-list-group"><h3>${status} <small>${rows.length}</small></h3>${rows.map(task => teamWorkRow(task,reviews.get(task.id))).join('')}</section>` : '';
  }).join('') : `<p class="team-view-empty">${teamMember ? 'No tasks for this teammate.' : 'No tasks yet. Assign work from Requirements.'}</p>`;
}
let taskCalendarDate = '', taskReturnSelector = '', selectedTeamTaskId = null, teamMember = '';
function visibleTeamTasks(tasks) {
  return teamMember ? tasks.filter(task => String(task.owner_id) === teamMember || (task.participants || []).some(person => String(person.id ?? person.user_id ?? person) === teamMember)) : tasks;
}
function renderTeamMembers() {
  const box = $('#team-member-filter');
  const people = (current?.members || []).filter(person => person.role !== 'teacher');
  if (!people.some(person => String(person.id) === teamMember)) teamMember = '';
  box.hidden = people.length < 2 || current?.role === 'teacher';
  if (box.hidden) { teamMember = ''; return; }
  const key = JSON.stringify([teamMember, people.map(({id,name}) => [id,name])]);
  if (box.dataset.renderKey === key) return;
  box.dataset.renderKey = key;
  const buttons = people.map(person => {
    const initials = (person.name || '?').trim().split(/\s+/).slice(0,2).map(word => [...word][0]).join('').toUpperCase();
    return `<button type="button" class="team-filter-member" data-team-member="${Number(person.id)}" title="${escapeHtml(person.name)}" aria-label="Show tasks for ${escapeHtml(person.name)}" aria-pressed="${String(person.id) === teamMember}">${escapeHtml(initials)}</button>`;
  }).join('');
  box.innerHTML = `<button type="button" class="team-filter-all" data-team-member="" aria-pressed="${!teamMember}">Everyone</button>${buttons}`;
}
function showTeamTaskScreen(launcher) {
  taskReturnSelector = launcher;
  $('#task-search').value = '';
  renderTasks();
  const title = $('#team-task-heading');
  title.focus({preventScroll:true});
  $('#team-task-back').scrollIntoView({block:'nearest'});
}
function renderTaskWeek(tasks) {
  const today = scheduleMin($('#task-week-grid'));
  if (taskWeekProject !== currentId) { taskWeekProject = currentId; taskWeekOffset = 0; taskTimelineOffset = 0; teamView = 'month'; teamCalendarScale = 'month'; teamMember = ''; }
  renderTeamMembers();
  tasks = visibleTeamTasks(tasks);
  const reference = new Date(today + 'T12:00:00');
  const reviews = recentTaskReviews();


  for (const button of document.querySelectorAll('[data-team-view]')) button.setAttribute('aria-pressed',String((teamView === 'list' ? 'list' : 'calendar') === button.dataset.teamView));
  for (const button of document.querySelectorAll('[data-team-scale]')) button.setAttribute('aria-pressed', String(teamCalendarScale === button.dataset.teamScale));
  $('.team-calendar-mode').hidden = teamView === 'list';
  $('.month-due-legend').hidden = $('.month-ai-legend').hidden = true;
  $('#team-task-back-label').textContent = teamView === 'list' ? 'Back to list' : 'Back to calendar';
  $('#task-week-heading').textContent = teamView === 'list' ? 'Task list' : 'Team calendar';
  $('.task-week-controls').hidden = teamView === 'list';
  $('[data-task-week="-1"]').setAttribute('aria-label',teamView === 'timeline' ? 'Previous week' : 'Previous month');
  $('[data-task-week="1"]').setAttribute('aria-label',teamView === 'timeline' ? 'Next week' : 'Next month');
  $('[data-task-week="0"]').setAttribute('aria-label',teamView === 'timeline' ? 'Return to this week' : 'Return to this month');
  const submitted = tasks.filter(t => t.status === 'Submitted').length;
  $('#team-progress-caption').textContent = tasks.length ? `${submitted} of ${tasks.length} tasks submitted` : teamMember ? 'No tasks for this teammate' : 'No tasks yet';
  const undated = tasks.filter(task => !task.due).length;
  const unscheduled = $('#task-unscheduled');
  unscheduled.hidden = !undated || teamView === 'list';
  unscheduled.textContent = undated ? `No due date (${undated})` : '';
  if (teamView === 'list') { renderTeamList(tasks,reviews); return; }
  if (teamView === 'timeline') { renderTeamTimeline(tasks,reference,reviews); return; }
  const month = new Date(reference.getFullYear(), reference.getMonth() + taskWeekOffset, 1,12);
  const count = new Date(month.getFullYear(), month.getMonth()+1, 0,12).getDate();
  const pad = (month.getDay() + 6) % 7;
  const prefix = month.getFullYear() + '-' + String(month.getMonth()+1).padStart(2,'0') + '-';
  const byDate = new Map();
  for (const task of tasks) {
    if (!task.due?.startsWith(prefix)) continue;
    if (!byDate.has(task.due)) byDate.set(task.due,[]);
    byDate.get(task.due).push(task);
  }
  $('#task-week-heading').textContent = month.toLocaleDateString('en-MY',{month:'long',year:'numeric'});
  $('#task-week-range').textContent = '';
  const dayHeaders = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(day => `<span class="task-month-weekday">${day}</span>`).join('');
  $('#task-week-grid').innerHTML = '<div class="task-month">' + dayHeaders + '<span aria-hidden="true"></span>'.repeat(pad) +
    Array.from({length:count}, (_,i) => {
      const key = prefix + String(i+1).padStart(2,'0');
      const priority = task => taskHasAiSuggestion(task,reviews.get(task.id)) ? 0 : task.status === 'Blocked' ? 1 : 2;
      const entries = (byDate.get(key) || []).sort((a,b) => priority(a) - priority(b));
      const projectDue = key === current?.deadline;
      const hasSuggestion = entries.some(task => taskHasAiSuggestion(task,reviews.get(task.id)));
      const label = formatDate(key) + (projectDue ? ', project deadline' : '') + ', ' + entries.length + (entries.length === 1 ? ' task' : ' tasks') + (hasSuggestion ? ', AI suggestion available' : '');
      const attrs = key === today ? 'aria-current="date"' : '';
      if (!entries.length && !projectDue) return `<div class="task-month-day is-empty" ${attrs} aria-label="${escapeHtml(label)}"><span class="month-day-number">${i+1}</span></div>`;
      const limit = projectDue ? 1 : 2;
      const titleList = entries.slice(0,limit).map(task => task.title + ', ' + (taskEstimate(task) === null ? task.status : 'AI estimate ' + taskEstimate(task) + '%') + (reviews.get(task.id) ? ', ' + reviews.get(task.id).label : '')).join('; ');
      return `<button type="button" class="task-month-day has-tasks${projectDue ? ' has-project-deadline' : ''}" data-task-calendar-date="${key}" ${attrs} aria-label="${escapeHtml(label + (titleList ? ' — ' + titleList : ''))}"><span class="month-day-number">${i+1}${hasSuggestion ? '<span class="month-ai-indicator" aria-hidden="true">&#10022;</span>' : ''}${entries.length > limit ? '<small class="month-more">+'+(entries.length-limit)+'</small>' : ''}${entries.length ? '<small class="month-mobile-count" aria-hidden="true">'+entries.length+'</small>' : ''}</span><span class="month-task-previews">${projectDue ? '<span class="project-deadline-mark month-deadline-label"><span class="month-deadline-flag" aria-hidden="true">&#9873;</span><span>Project due</span></span>' : ''}${entries.slice(0,limit).map(task => calendarTaskBar(task,reviews.get(task.id))).join('')}</span></button>`;
    }).join('') + '</div>';
  $('.month-due-legend').hidden = !$('#task-week-grid .has-project-deadline');
  $('.month-ai-legend').hidden = !$('#task-week-grid .month-ai-indicator');

}
let showUndatedTasks = false, selectedTaskProject = null;
let sectionPlanDraft = new Map(), sectionPlanProject = null, sectionPlanBusy = false, sectionPlanOpen = false;
function renderSectionPlan(tasks) {
  const panel = $('#section-plan');
  const projectChanged = sectionPlanProject !== currentId;
  if (projectChanged) { sectionPlanProject = currentId; sectionPlanDraft = new Map(); sectionPlanOpen = false; $('#section-plan-status').textContent = ''; $('#section-plan-key-settings').hidden = true; }
  const covered = new Set(tasks.flatMap((task) => task.requirement_ids?.length ? task.requirement_ids : task.requirement_id ? [task.requirement_id] : []));
  const pending = (current?.requirements || []).filter((item) => item.active && item.confirmed && !item.submission_logistics && !covered.has(item.id)).slice(0,30);
  const planning = canEdit() && pending.length > 0;
  panel.hidden = !planning || !sectionPlanOpen;
  $('#suggest-sections').hidden = !planning;
  $('#suggest-sections').setAttribute('aria-expanded', String(planning && sectionPlanOpen));
  $('#new-task-button').hidden = !canEdit();
  $('#section-plan-title').textContent = 'Assignment plan (' + pending.length + ')';
  $('#section-plan-columns').hidden = !pending.length;
  $('.section-plan-footer').hidden = !pending.length;
  const members = (current?.members || []).filter((member) => member.role !== 'teacher');
  $('#suggest-sections').disabled = !canEdit() || sectionPlanBusy || !pending.length;
  $('#confirm-sections').disabled = !canEdit() || sectionPlanBusy || !pending.length || !members.length;
  if (!pending.length) {
    $('#section-plan-list').innerHTML = `<div class="section-plan-empty"><strong>No sections to assign yet.</strong><p>${tasks.length ? 'Your team has assigned the confirmed requirements.' : 'Add and confirm requirements from the assignment brief first.'}</p>${!tasks.length ? '<button type="button" class="subtle-button" data-go="brief">Open assignment brief</button>' : ''}</div>`;
    return;
  }
  $('#section-plan-list').innerHTML = pending.map((item, index) => {
    const draft = sectionPlanDraft.get(item.id) || {title:item.text.slice(0,200),owner_id:members.length === 1 ? members[0].id : ''};
    sectionPlanDraft.set(item.id,draft);
    const source = escapeHtml(item.text);
    const quote = item.source_quote && item.source_quote !== item.text ? `<small>${escapeHtml(item.source_quote.slice(0,180))}</small>` : '';
    return `<div class="section-plan-row" data-plan-row="${item.id}"><span class="section-plan-number" aria-hidden="true">${String(index+1).padStart(2,'0')}</span><div class="section-plan-task"><label><span class="sr-only">Task ${index+1}</span><textarea data-plan-title="${item.id}" rows="2" maxlength="200">${escapeHtml(draft.title)}</textarea></label><details class="section-plan-source"><summary>Original requirement</summary><strong>${source}</strong>${quote}</details></div><div class="section-plan-assignment"><label class="section-plan-owner"><span class="sr-only">Owner for task ${index+1}</span><select data-plan-owner="${item.id}"><option value="">Choose an owner</option>${members.map((member) => `<option value="${member.id}" ${String(draft.owner_id) === String(member.id) ? 'selected' : ''}>${escapeHtml(member.name)}</option>`).join('')}</select></label><label class="section-plan-date"><span class="sr-only">Due date for task ${index+1}</span><input type="date" required data-plan-due="${item.id}" value="${escapeHtml(draft.due || '')}"></label></div></div>`;
  }).join('');
  refreshScheduleFields(panel);
}
function openTeamTask(id) {
  const task = current?.tasks?.find(task => task.id === Number(id));
  if (!task) return;
  selectedTaskProject = currentId;
  showUndatedTasks = !task.due;
  taskCalendarDate = task.due || '';
  selectedTeamTaskId = task.id;
  showTeamTaskScreen(teamView !== 'month' ? `.team-work-row[data-team-work-task="${task.id}"]` : task.due ? `[data-task-calendar-date="${task.due}"]` : '#task-unscheduled');
  const card = document.getElementById(`task-${id}`);
  if (!card) return;
  const heading = card.querySelector("h3");
  heading.tabIndex = -1;
  heading.focus({preventScroll:true});
  card.scrollIntoView({block:'center',behavior:'smooth'});
}
const taskUpdateDrafts = new Map();
const taskUpdateStates = new Map();
const taskUpdateKey = (projectId, taskId) => `${user?.id}:${projectId}:${taskId}`;
function updateTaskComposer(taskId) {
  const card = document.getElementById(`task-${taskId}`);
  if (!card) return;
  const key = taskUpdateKey(currentId,taskId), state = taskUpdateStates.get(key), draft = taskUpdateDrafts.get(key);
  const status = card.querySelector('[data-task-update-status]'), save = card.querySelector('[data-save-evidence]');
  card.querySelector('[data-task-key-settings]').hidden = !state?.needsSettings;
  if (status) {
    status.textContent = state?.message || '';
    status.classList.toggle('sr-only', state?.message === 'AI review complete.' && Boolean(card.querySelector('.task-review')));
  }
  const taskStatus = card.querySelector('[data-status]');
  if (taskStatus) taskStatus.disabled = Boolean(state?.saving);
  if (save) save.disabled = Boolean(state?.busy) || !(draft?.text?.trim() || draft?.file);
  const attach = card.querySelector('[data-task-attach]'), remove = card.querySelector('[data-remove-task-file]');
  const input = card.querySelector('[data-evidence-input]');
  if (input) input.readOnly = Boolean(state?.saving);
  if (attach) attach.disabled = Boolean(state?.saving);
  if (remove) { remove.hidden = !draft?.file; remove.disabled = Boolean(state?.saving); }
  const filename = card.querySelector('[data-task-file-name]');
  if (filename) filename.textContent = draft?.file?.name || '';
}
async function saveAndReviewTask(taskId) {
  const projectId = currentId, account = user, key = taskUpdateKey(projectId,taskId);
  const task = current?.tasks?.find(item => item.id === taskId), draft = taskUpdateDrafts.get(key);
  const text = draft?.text?.trim() || '', file = draft?.file;
  if (!canEdit() || !task || (!text && !file) || taskUpdateStates.get(key)?.busy) return;
  const active = () => currentId === projectId && user === account;
  const set = (message,busy = false,saving = false,needsSettings = false) => {
    if (user !== account) return;
    taskUpdateStates.set(key,{message,busy,saving,needsSettings});
    if (active()) updateTaskComposer(taskId);
  };
  set('Saving update…',true,true);
  let savedSome = false;
  try {
    if (text) {
      const combined = [task.evidence?.trim(),text].filter(Boolean).join('\n\n');
      if (combined.length > 50000) throw new Error('This task has reached its text limit. Save the rest as a file.');
      await api(`/projects/${projectId}/tasks/${taskId}`,{method:'PATCH',body:json({evidence:combined,expected_updated_at:task.updated_at})});
      savedSome = true;
      if (user === account) taskUpdateDrafts.set(key,{text:'',file});
    }
    if (user !== account) return;
    if (file) {
      const body = new FormData(); body.append('file',file);
      await api(`/projects/${projectId}/tasks/${taskId}/evidence-file`,{method:'POST',body});
      savedSome = true;
    }
    if (user !== account) return;
    taskUpdateDrafts.delete(key);
    if (active()) { const editor = document.querySelector(`#task-${taskId} [data-task-extra="update"]`); if (editor) editor.open = false; }
    set('Saved. Checking update…',true);
    if (active()) await loadCurrent(false).catch(() => {});
  } catch(error) {
    set((savedSome ? 'Text saved. Attachment not confirmed: ' : 'Could not save the update: ') + error.message);
    if (active()) await loadCurrent(false).catch(() => {});
    return;
  }
  if (user !== account) return;
  try {
    const body = new FormData(); body.append('kind','task'); body.append('task_id',String(taskId));
    await api(`/projects/${projectId}/checks`,{method:'POST',body});
    set('AI review complete.');
    if (active()) await loadCurrent(false).catch(() => {});
  } catch(error) {
    const connection = ilmuConnectionMessage(error);
    const hint = connection || (/readable|requirement/i.test(error.message) ? error.message : 'AI could not finish the check. You can still review the saved evidence.');
    set('Update saved. ' + hint,false,false,Boolean(connection));
  }
}
document.addEventListener('input', event => {
  const id = Number(event.target.dataset.evidenceInput);
  if (!id || !currentId) return;
  const key = taskUpdateKey(currentId,id);
  taskUpdateDrafts.set(key,{...taskUpdateDrafts.get(key),text:event.target.value});
  updateTaskComposer(id);
});
function renderTasks() {
  const openExtras = [...document.querySelectorAll('#task-list .task-card [data-task-extra][open]')]
    .map(detail => [detail.closest('.task-card').id, detail.dataset.taskExtra]);
  const tasks = current?.tasks || [];

  renderSectionPlan(tasks);
  if (selectedTaskProject !== currentId) { selectedTaskProject = currentId; showUndatedTasks = false; taskCalendarDate = ''; taskReturnSelector = ''; selectedTeamTaskId = null; }
  const today = scheduleMin($('#task-week-grid'));
  const byTask = items => {
    const index = new Map();
    for (const item of items) {
      if (!index.has(item.task_id)) index.set(item.task_id, []);
      index.get(item.task_id).push(item);
    }
    return index;
  };
  const commentsByTask = byTask(current?.comments || []);
  const issuesByTask = byTask(current?.issues || []);
  const checkByTask = byTask((current?.checks || []).filter(check => check.kind === 'task'));
  const requirementById = new Map((current?.requirements || []).map(requirement => [requirement.id, requirement]));
  const detailOpen = Boolean(taskCalendarDate || showUndatedTasks || selectedTeamTaskId);
  $('#team-calendar-screen').hidden = detailOpen;
  $('#team-task-screen').hidden = !detailOpen;
  const heading = $('#team-task-heading');
  heading.textContent = selectedTeamTaskId ? 'Task details' : taskCalendarDate ? formatDate(taskCalendarDate) : 'Tasks without a due date';
  heading.classList.toggle('sr-only', Boolean(selectedTeamTaskId));
  const teacherSharing = Boolean(current?.members?.some(member => member.role === 'teacher') || current?.teacher_shared_at);
  renderTaskWeek(tasks);
  const matching = detailOpen ? tasks.filter(task => selectedTeamTaskId ? task.id === selectedTeamTaskId :
    visibleTeamTasks([task]).length && (taskCalendarDate ? task.due === taskCalendarDate : showUndatedTasks && !task.due)) : [];
  $('#task-search').hidden = matching.length < 6;
  const query = $('#task-search').hidden ? '' : $('#task-search').value.trim().toLowerCase();
  const visible = matching.filter(task => !query || `${task.title} ${task.evidence || ''} ${task.owner_name || ''}`.toLowerCase().includes(query))
    .sort((a,b) => (a.due || '9999').localeCompare(b.due || '9999') || a.title.localeCompare(b.title));
  const projectDeadline = detailOpen && !selectedTeamTaskId && Boolean(taskCalendarDate && taskCalendarDate === current?.deadline);
  const dueNote = projectDeadline ? '<p class="team-deadline-note"><span class="project-deadline-mark">Project deadline</span></p>' : '';
  $('#task-list').innerHTML = dueNote + (visible.length ? visible.map((t) => {
    const attachmentOptions = (t.attachments || []).map((file) => `<option value="${file.id}">${escapeHtml(file.filename)} · #${file.id}</option>`).join('');
    const linkedIds = t.requirement_ids?.length ? t.requirement_ids : t.requirement_id ? [t.requirement_id] : []; const linked = linkedIds.map(id => requirementById.get(id)).filter(Boolean).sort((a,b) => a.id-b.id); const comments = commentsByTask.get(t.id) || []; const issues = issuesByTask.get(t.id) || [];
    const taskCheck = checkByTask.get(t.id)?.[0];
    const taskItems = taskCheck && !taskCheck.stale ? JSON.parse(taskCheck.result_json) : [];
    const updateDraft = taskUpdateDrafts.get(taskUpdateKey(currentId,t.id)) || {};
    const dueLabel = t.status !== 'Submitted' && t.due && t.due < today ? 'Overdue' : '';
    const workText = t.evidence?.replace(/^\[Uploaded: [^\r\n]*\]\s*/gm,'').trim() || '';
    const lastUpdate = workText.split(/\n\n/).pop() || '';
    const hasWork = Boolean(workText || t.attachments?.length);
    const checkLabels = {evidence_found:'Evidence found',possible_gap:'Possible gap',unable_to_determine:'Could not verify'};
    const reviewSummary = renderTaskAi(t,taskCheck,taskItems,hasWork);
    const checkRows = items => items.map(item => `<p><b>${escapeHtml(checkLabels[item.status] || 'Needs review')}</b> · ${escapeHtml(item.question || item.reason || '')}</p>`).join('');
    const canSubmit = t.owner_id === user?.id && hasWork;
    const options = ['Not started','In progress','Blocked',...(t.status === 'Submitted' || canSubmit ? ['Submitted'] : [])];
    return `<article class="task-card" id="task-${t.id}">
      <div class="task-card-top"><div><h3>${escapeHtml(t.title)}</h3>${linked.some(requirement => requirement.text !== t.title) ? `<small>${escapeHtml(linked[0].text.slice(0,130))}${linked[0].text.length > 130 ? '…' : ''}</small>` : ''}</div></div>
      <div class="task-card-body"><span class="due-pill">${escapeHtml(taskCalendarDate && !selectedTeamTaskId ? t.owner_name || 'Unassigned' : t.due ? formatDate(t.due) : 'No due date')}</span>${dueLabel ? `<span class="status-pill ${dueLabel === 'Overdue' ? 'blocked' : 'unowned'}">${dueLabel}</span>` : ''}${canEdit() ? `<select data-status="${t.id}" aria-label="Task status">${options.map(status => `<option ${status === t.status ? 'selected' : ''}>${status}</option>`).join('')}</select>` : `<span class="status-pill">${escapeHtml(t.status)}</span>`}</div>
      ${current?.role !== 'teacher' ? `<div class="task-work">
        ${reviewSummary}
        ${lastUpdate ? `<p class="task-last-update">${escapeHtml(lastUpdate.slice(0,160))}${lastUpdate.length > 160 ? '…' : ''}</p>` : ''}
        ${t.attachments?.length ? `<div class="task-work-files">${(t.attachments || []).map((attachment) => `<div class="resource-item"><a href="/api/projects/${currentId}/tasks/${t.id}/attachments/${attachment.id}/file" download>${escapeHtml(attachment.filename)}</a><small>${attachment.extraction_status === 'unavailable' ? 'Text unavailable' : attachment.extraction_status === 'partial' ? 'Text partly readable' : 'Original file'} · #${attachment.id}</small></div>`).join('')}</div>` : ''}
        <p class="field-help task-save-feedback" role="status" data-task-update-status></p><button class="subtle-button" type="button" data-task-key-settings data-go="api-settings" hidden>API key settings</button>
      </div>
      <div class="task-actions-line">${canEdit() ? `<details class="task-edit-disclosure" data-task-extra="update"><summary>Add update</summary><div class="task-update"><textarea data-evidence-input="${t.id}" aria-label="Task update" placeholder="Paste a document link or write an update…">${escapeHtml(updateDraft.text || '')}</textarea><div class="task-update-actions"><input id="task-upload-${t.id}" type="file" data-evidence-file="${t.id}" accept=".pdf,.docx,.txt,.png,.jpg,.jpeg,.webp" hidden/><button type="button" class="subtle-button task-attach-button" data-task-attach data-pick-file="task-upload-${t.id}"><svg class="ui-icon" aria-hidden="true"><use href="#icon-file"></use></svg>Attach file</button><span data-task-file-name></span><button type="button" class="subtle-button" data-remove-task-file="${t.id}" title="Remove selected file" aria-label="Remove selected file" hidden>×</button><button type="button" class="primary-button" data-save-evidence="${t.id}" disabled>Save update</button></div></div></details>` : ''}
      ${canEdit() ? `<details class="task-more" data-task-extra="edit"><summary>Edit task</summary>
        <div class="task-more-settings"><label>Owner <select data-task-owner="${t.id}" aria-label="Task owner"><option value="">Unassigned</option>${(current?.members || []).filter((m) => m.role !== 'teacher').map((m) => `<option value="${m.id}" ${m.id === t.owner_id ? 'selected' : ''}>${escapeHtml(m.name)}</option>`).join('')}</select></label><label class="task-date-edit">Due date <input type="date" required data-task-due="${t.id}" value="${escapeHtml(t.due || '')}"></label></div>
        ${t.status === 'Submitted' ? `<label class="check-label"><input type="checkbox" data-merged="${t.id}" ${t.merged_to_report ? 'checked' : ''}/> Merged into the current main report</label>` : ''}
        ${t.status === 'Blocked' || t.blocker_note ? `<div class="add-line"><input data-blocker-input="${t.id}" value="${escapeHtml(t.blocker_note || '')}" placeholder="Blocker note (optional)"/><button data-save-blocker="${t.id}" aria-label="Save blocker note">✓</button></div>` : ''}

        ${teacherSharing ? `<label class="check-label"><input type="checkbox" data-teacher-visible="${t.id}" ${t.teacher_visible ? 'checked' : ''}/>Include progress in the next teacher snapshot</label>` : ''}
      </details>` : ''}
      ${hasWork || taskItems.length > 2 || taskEstimate(t) !== null ? `<details class="task-more" data-task-extra="evidence"><summary>Work and AI evidence</summary>
        ${workText ? `<p class="evidence-text">${linkifyText(workText)}</p>` : ''}
        ${!taskCheck?.stale ? checkRows(taskItems) + taskItems.map(renderEvidenceCitation).join('') : ''}
        ${taskEstimate(t) !== null && reportEstimateItem(t.id)?.quote ? '<blockquote class="evidence-quote">' + escapeHtml(reportEstimateItem(t.id).quote) + '</blockquote>' : ''}
      </details>` : ''}
      ${canEdit() || comments.length || issues.length ? `<details class="task-more task-discussion" data-task-extra="discussion"><summary>Discussion${comments.length + issues.length ? ` (${comments.length + issues.length})` : ''}</summary>
        <div class="comment-list">${comments.map((c) => `<p><strong>${escapeHtml(c.author)}</strong>${c.attachment_id ? ` <small>${escapeHtml(c.attachment_name)} · #${c.attachment_id}</small>` : ''} ${escapeHtml(c.content)}</p>`).join('')}</div>${canEdit() ? `${attachmentOptions ? `<label class="field-label">Discussion relates to<select data-discussion-attachment="${t.id}"><option value="">Whole task</option>${attachmentOptions}</select></label>` : ''}<div class="add-line"><input data-comment-input="${t.id}" placeholder="Add a comment"/><button data-add-comment="${t.id}" aria-label="Add comment">Post</button></div>` : ''}<div class="comment-list">${issues.map((i) => `<p><strong>${escapeHtml(i.author)} · ${i.resolved ? 'Resolved' : 'Open issue'}</strong>${i.attachment_id ? ` <small>${escapeHtml(i.attachment_name)} · #${i.attachment_id}</small>` : ''} ${escapeHtml(i.content)} ${canEdit() ? `<button class="subtle-button" data-resolve-issue="${i.id}" data-resolved="${i.resolved ? 0 : 1}">${i.resolved ? 'Reopen' : 'Resolve'}</button>` : ''}</p>`).join('')}</div>
      </details>` : ''}</div>` : ''}
    </article>`;
  }).join('') : detailOpen && !projectDeadline ? `<div class="empty-state"><p>${query ? 'No tasks match your search.' : 'No tasks to show.'}</p></div>` : '');
  for (const [id,key] of openExtras) {
    const detail = document.getElementById(id)?.querySelector(`[data-task-extra="${key}"]`);
    if (detail) detail.open = true;
  }
  visible.forEach(task => updateTaskComposer(task.id));
  renderProjectTimeline();
  refreshScheduleFields($('#view-tasks'));
}
let activityProject = null;
$('#activity-member').addEventListener('change',renderProjectTimeline);
function renderProjectTimeline() {
  const events = current?.activity || [];
  const members = (current?.members || []).filter(member => member.role !== 'teacher');
  const picker = $('#activity-member');
  const value = activityProject === currentId ? picker.value : '';
  activityProject = currentId;
  const options = members.map(member => [String(member.id), member.name]);
  const choices = '<option value="">All teammates</option>' + options.map(([id,name]) => '<option value="' + id + '">' + escapeHtml(name) + '</option>').join('');
  if (picker.innerHTML !== choices) picker.innerHTML = choices;
  picker.value = options.some(([id]) => id === value) ? value : '';
  $('#activity-member-wrap').hidden = options.length < 2 || !events.length;
  if ($('#activity-member-wrap').hidden) picker.value = '';
  const selected = picker.value;
  const timezone = current?.timezone || 'UTC';
  const dayLabel = new Intl.DateTimeFormat('en-MY',{weekday:'short',day:'numeric',month:'short',year:'numeric',timeZone:timezone});
  const clock = new Intl.DateTimeFormat('en-MY',{hour:'numeric',minute:'2-digit',timeZone:timezone});
  const groups = new Map();
  for (const event of events) {
    if (selected && String(event.author_id) !== selected) continue;
    const date = new Date(Number(event.created_at) * 1000);
    if (!Number.isFinite(date.getTime())) continue;
    const day = dayLabel.format(date);
    if (!groups.has(day)) groups.set(day,[]);
    groups.get(day).push({event,date});
  }
  const labels = {project_created:'Project created',brief_saved:'Assignment brief saved',report_saved:'Report version saved',sections_confirmed:'Sections assigned',check_run:'AI check run',submission_status:'Submission status changed',edition_locked:'Report copy frozen'};
  let latest = true;
  $('#activity-list').innerHTML = [...groups].map(([day,rows]) => `<li class="timeline-day"><h3>${escapeHtml(day)}</h3><ol>${rows.map(({event,date}) => {
    const action = String(event.action || 'project_updated');
    const readable = action.replaceAll('_',' ');
    const title = labels[action] || (readable[0].toUpperCase() + readable.slice(1));
    const newest = latest;
    latest = false;
    return `<li class="timeline-event${newest ? ' is-latest' : ''}"><div><div class="timeline-event-title"><strong>${escapeHtml(title)}</strong>${newest ? '<span class="timeline-latest">Latest</span>' : ''}</div><p>${escapeHtml(event.detail || '')}</p><span class="timeline-author">${escapeHtml(event.author || 'Team member')}</span></div><time datetime="${date.toISOString()}">${escapeHtml(clock.format(date))}</time></li>`;
  }).join('')}</ol></li>`).join('') || '<li class="project-activity-empty">' + (selected ? 'No recent updates from this teammate.' : 'No updates yet.') + '</li>';
}

let pickerLoading, pickerReady = false, pickerBusy = false;
let sharedImportBusy = false, sharedImportProject = null;
let trackingBusy = false, trackingNextAttempt = 0, reportImportStage = null;
function setReportImportStage(projectId, percent, label) {
  if (percent) reportImportStage = {projectId,percent,label};
  else if (reportImportStage?.projectId === projectId) reportImportStage = null;
  renderTeamReportProgress();
}
function reportEstimateItem(taskId) {
  const tracking = current?.report_tracking;
  if (!['checked','partial'].includes(tracking?.status)) return null;
  const item = tracking.items?.find(match => match.task_id === taskId);
  return Number.isInteger(item?.percent) && item.percent >= 0 && item.percent <= 100 ? item : null;
}
function renderTaskAi(task, check, findings, hasWork) {
  const estimate = taskEstimate(task);
  const item = estimate !== null ? reportEstimateItem(task.id) : null;
  const issue = findings.find(entry => entry.status === 'possible_gap');
  const unknown = findings.find(entry => entry.status === 'unable_to_determine');
  const found = findings.find(entry => entry.status === 'evidence_found');
  const explanation = issue?.question || issue?.reason || unknown?.reason || unknown?.question || item?.next_step || found?.reason;
  const headline = issue ? 'Possible gap' : unknown ? 'Could not verify this update' : item ? `Estimated ${estimate}% complete` :
    found ? 'Evidence found' : check?.stale ? 'Review is out of date' : hasWork ? 'No AI review yet' : 'Waiting for an update';
  const detail = explanation || (check?.stale ? 'The work changed after the last check.' : hasWork ? '' : 'AI checks your next saved update for gaps.');
  return `<div class="task-review task-ai-inline"><span class="task-ai-wordmark"><span aria-hidden="true">✦</span> AI review</span><div><strong>${escapeHtml(headline)}</strong>${detail ? `<p>${escapeHtml(detail)}</p>` : ''}${item ? `<progress value="${estimate}" max="100" aria-label="AI estimated completion"></progress>${issue || unknown ? `<small>Report estimate: ${estimate}%</small>` : ''}` : ''}</div></div>`;
}
function renderTeamDocument() {
  const tracking = current?.report_tracking;
  const googleCopies = current?.sources?.filter(source => source.kind === 'report' && source.connected_google_doc) || [];
  const copy = tracking ? googleCopies.find(source => source.id === tracking.source_id) : googleCopies[0];
  const avail = canImportGoogleReport();
  $('#team-doc-strip').hidden = !current || current.role === 'teacher' || !(tracking || copy || avail);
  $('#team-doc-title').textContent = tracking?.title || copy?.filename || 'Google Docs';
  $('#team-doc-status').textContent = trackingBusy ? 'Checking progress…' :
    ['unavailable','unreadable'].includes(tracking?.status) ? 'Connected · AI could not read this Doc' :
    tracking && !avail && current?.submission_status === 'Submitted' ? 'Tracking paused · Project submitted' :
    tracking ? 'Connected · Auto-tracking on' : copy ? 'Saved copy · Not tracking changes' : 'Optional: Use a shared draft to estimate task progress.';
  const original = $('#team-doc-original');
  const url = tracking?.original_url;
  if (url) original.href = url;
  else original.removeAttribute('href');
  original.hidden = !url;
  const savedCopy = $('#team-doc-copy');
  savedCopy.hidden = !copy || Boolean(url);
  if (copy) savedCopy.dataset.openSource = String(copy.id);
  else delete savedCopy.dataset.openSource;
}
function renderTeamReportProgress() {
  const tracking = current?.report_tracking;

  const working = tracking?.items || [];
  const tasks = current?.tasks || [];
  const relevant = working.filter(item => Number.isInteger(item.percent) && tasks.some(task => task.id === item.task_id));
  const stage = reportImportStage?.projectId === currentId ? reportImportStage : null;
  $('#team-report-import').hidden = !stage;
  if (stage) {
    $('#team-report-import-label').textContent = stage.label;
    $('#team-report-import-percent').textContent = stage.percent + '%';
    $('#team-report-import-meter').value = stage.percent;
  }
  renderTeamDocument();
  const status = $('#team-report-status');
  status.textContent = trackingBusy ? 'Checking the linked document…' :
    tracking?.status === 'unavailable' || tracking?.status === 'unreadable' ? 'Could not check the linked document. Check sharing or try again.' :
    tracking?.checked_at ? 'Checked ' + formatTimestamp(tracking.checked_at) + (tracking.status === 'partial' ? ' · Text only' : '') :
    tracking ? 'Connected. Checks run automatically while this page is open.' :
    latestSource('report') ? 'Report version saved.' :
    'AI uses a shared draft to estimate task progress. Your team decides when tasks are complete.';
  $('#team-report-tools').hidden = !tracking || !canImportGoogleReport();
  $('#check-team-report').hidden = !['unavailable','unreadable'].includes(tracking?.status);
  $('#check-team-report').disabled = trackingBusy || !tasks.length;
  $('#stop-team-report').disabled = trackingBusy;
  const coverage = $('#team-report-coverage');
  coverage.hidden = !tracking?.checked_at || !['checked','partial'].includes(tracking?.status) || !tasks.length;
  coverage.textContent = relevant.length + ' of ' + tasks.length + ' tasks estimated. Review estimates before marking work complete.';
}
async function refreshTeamReport(force = false) {
  if (!current?.report_tracking || !canImportGoogleReport() || !current?.tasks?.length || trackingBusy || sharedImportBusy || pickerBusy) return;
  const projectId = currentId;
  if (!force && (activeView !== 'tasks' || document.hidden || Date.now() < trackingNextAttempt ||
      Date.now() - (current.report_tracking.requested_at || 0) * 1000 < 600000)) return;
  trackingBusy = true;
  trackingNextAttempt = Date.now() + 120000;
  renderTeamReportProgress();
  try {
    const result = await api('/projects/' + projectId + '/google-docs/progress',{method:'POST'});
    if (projectId === currentId) {
      if (force && result.status === 'recent') toast('A check was just requested. Give it a moment.');
      await loadCurrent(false);
    }
  } catch (error) {
    if (force && projectId === currentId) toast(error.message);
  } finally {
    trackingBusy = false;
    renderTeamReportProgress();
  }
}
$('#check-team-report').onclick = () => refreshTeamReport(true);
$('#stop-team-report').onclick = () => handle(async () => {
  if (!canImportGoogleReport() || trackingBusy) return;
  const projectId = currentId;
  await api('/projects/' + projectId + '/google-docs/progress',{method:'DELETE'});
  if (currentId === projectId) await loadCurrent(false);
});
setInterval(() => { void refreshTeamReport(); }, 30000);
function canImportGoogleReport() {
  return canEdit() && current?.role === 'owner' && current.submission_status !== 'Submitted';
}
function renderSharedGoogleReport() {
  const panel = $('#shared-google-report');
  if (sharedImportProject !== currentId) {
    sharedImportProject = currentId;
    $('#shared-google-report-form').reset();
    $('#shared-google-report-status').textContent = '';
  }
  panel.hidden = !canImportGoogleReport();
  $('#shared-google-report-button').disabled = sharedImportBusy || pickerBusy;
}
$('#shared-google-report-form').onsubmit = async (event) => {
  event.preventDefault();
  if (!canImportGoogleReport() || sharedImportBusy || pickerBusy) return;
  const form = event.currentTarget, projectId = currentId;
  if (readDraft('report') || $('#report-file').files.length) {
    $('#shared-google-report-status').textContent = 'Save or discard your current report edits first.';
    return;
  }
  const status = (text) => { if (currentId === projectId) $('#shared-google-report-status').textContent = text; };
  sharedImportBusy = true;
  setReportImportStage(projectId,33,'Link submitted · importing report');
  renderGoogleReportImport();
  try {
    const result = await api('/projects/' + projectId + '/google-docs/import-link', {
      method: 'POST', body: json({url: $('#shared-google-report-url').value.trim(),
        consent: $('#shared-google-report-consent').checked, include_visuals: true, track_progress: $('#shared-google-report-track').checked, expected_source_id: latestSource('report')?.id || 0}),
    });
    if (currentId !== projectId) return;
    setReportImportStage(projectId,67,'Copy saved · loading version');
    await loadCurrent(false);
    if (currentId !== projectId) return;
    form.reset();
    setReportImportStage(projectId,100,result.unchanged ? 'Already up to date' : 'Import complete');
  } catch (error) {
    setReportImportStage(projectId,null);
    status(error.message);
  } finally {
    sharedImportBusy = false;
    renderGoogleReportImport();
    if (currentId === projectId) void refreshTeamReport();
  }
};
let reportConnectProject, reportConnectOpen = false, teamReportPanelOpen = false;
$('#toggle-google-report').addEventListener('click', () => {
  reportConnectOpen = !reportConnectOpen;
  renderGoogleReportImport();
});
function renderGoogleReportImport() {
  if (reportConnectProject !== currentId) { reportConnectProject = currentId; reportConnectOpen = false; teamReportPanelOpen = false; }
  const panel = $('#google-report-import');
  panel.hidden = !(current?.google_docs_picker && canImportGoogleReport());
  $('#pick-google-report').disabled = pickerBusy || sharedImportBusy;
  renderSharedGoogleReport();
  const available = !panel.hidden || !$('#shared-google-report').hidden;
  const toggle = $('#toggle-google-report');
  toggle.hidden = !available;
  const expanded = available && reportConnectOpen;
  toggle.setAttribute('aria-expanded', String(expanded));
  toggle.textContent = expanded ? 'Close connection options' : current?.report_tracking ? 'Connection options' : 'Connect Google Docs';
  $('#report-google-methods').hidden = !expanded;
  const linkedReport = Boolean(current?.report_tracking || current?.sources?.some(source => source.kind === 'report' && source.connected_google_doc));
  $('.team-report-connection').hidden = !available;
  const reportAction = $('#team-ai-connect');
  reportAction.hidden = !available;
  reportAction.dataset.connectPrimary = String(!linkedReport && !teamReportPanelOpen);
  $('#team-ai-connect-label').textContent = teamReportPanelOpen ? 'Close settings' : linkedReport ? 'Manage connection' : 'Connect Google Docs';
  reportAction.setAttribute('aria-expanded',String(teamReportPanelOpen && !reportAction.hidden));
  $('#team-report-settings').hidden = !teamReportPanelOpen || reportAction.hidden;
  toggle.hidden = !available || !linkedReport;
  renderTeamReportProgress();
}
function loadGooglePicker() {
  const load = (url) => new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = url; el.async = true; el.onload = resolve;
    el.onerror = () => { el.remove(); reject(new Error('Google did not load')); };
    document.head.append(el);
  });
  if (!pickerLoading) pickerLoading = Promise.all([
    window.google?.accounts?.oauth2 ? Promise.resolve() : load('https://accounts.google.com/gsi/client'),
    window.gapi ? Promise.resolve() : load('https://apis.google.com/js/api.js'),
  ]).then(() => new Promise((resolve, reject) => {
    window.gapi.load('picker',{callback:resolve, onerror:reject, timeout:8000, ontimeout:reject});
  })).then(() => { pickerReady = true; }).catch((error) => { pickerLoading = null; throw error; });
  return pickerLoading;
}
function pickGoogleReport() {
  const settings = current?.google_docs_picker, projectId = currentId;
  if (!settings || !canImportGoogleReport() || pickerBusy || sharedImportBusy) return;
  const dirty = () => Boolean(readDraft('report') || $('#report-file').files.length);
  if (dirty()) return toast('Save or discard the current report edits first.');
  const status = (text) => { if (currentId === projectId) $('#google-report-status').textContent = text; };
  const finish = (text) => { status(text); pickerBusy = false; renderGoogleReportImport(); };
  pickerBusy = true; renderGoogleReportImport();
  if (!pickerReady) {
    status('Loading Google…');
    loadGooglePicker().then(() => finish('Google is ready. Click Choose a private Google Doc.'))
      .catch(() => finish('Google did not load. Try again or upload your report.'));
    return;
  }
  const expectedId = latestSource('report')?.id || 0;
  try {
    window.google.accounts.oauth2.initTokenClient({
      client_id: settings.client_id,
      scope: 'https://www.googleapis.com/auth/drive.file',
      include_granted_scopes: false,
      error_callback: () => finish('Google was closed. No report was imported.'),
      callback: (response) => {
        if (response.error || !response.access_token) return finish('Google did not authorize the connection.');
        if (currentId !== projectId) return finish('');
        let token = response.access_token;
        try {
          const picker = window.google.picker;
          new picker.PickerBuilder().setTitle('Choose the project report')
            .setDeveloperKey(settings.api_key).setAppId(settings.app_id).setOrigin(location.origin)
            .setOAuthToken(token)
            .addView(new picker.DocsView(picker.ViewId.DOCS).setMimeTypes('application/vnd.google-apps.document'))
            .setCallback(async (event) => {
              if (event.action === picker.Action.CANCEL || (picker.Action.ERROR && event.action === picker.Action.ERROR)) {
                token = ''; return finish('No report was imported.');
              }
              if (event.action !== picker.Action.PICKED || !token) return;
              const id = event.docs?.[0]?.id;
              const authorization = 'Bearer ' + token; token = '';
              if (currentId !== projectId || dirty()) return finish('Your draft or project changed. Try again when ready.');
              if (!/^[A-Za-z0-9_-]{15,160}$/.test(id || '')) return finish('Google did not return a valid document.');
              setReportImportStage(projectId,33,'Document selected · importing report…');
              try {
                const result = await api('/projects/' + projectId + '/google-docs/import', {
                  method:'POST', headers:{Authorization:authorization},
                  body:json({document_id:id, expected_source_id:expectedId, include_visuals:true}),
                });
                if (currentId === projectId) { setReportImportStage(projectId,67,'Copy saved · loading version'); await loadCurrent(false); }
                if (currentId === projectId) setReportImportStage(projectId,100,result.unchanged ? 'Already up to date' : 'Import complete');
                finish('');
              } catch (error) { setReportImportStage(projectId,null); finish(error.message); }
            }).build().setVisible(true);
          status('Choose one Google Doc.');
        } catch { token = ''; finish('Google Picker did not open. Try again or upload a file.'); }
      },
    }).requestAccessToken();
  } catch { finish('Could not connect to Google. Try again or upload the report.'); }
}
$('#pick-google-report').onclick = pickGoogleReport;
function renderCheck() {
  renderGoogleReportImport();
  const report = latestSource('report');
  renderDraftEditor('report', report);
  $('#report-history').innerHTML = (current?.sources || []).filter((source) => source.kind === 'report').map((source) => `<button type="button" class="history-row" data-open-source="${source.id}" data-source-kind="report">Version #${source.id} · ${escapeHtml(formatTimestamp(source.created_at))}${source.filename ? ` · ${escapeHtml(source.filename)}` : ''}</button>`).join('') || '<p class="field-help">No saved version yet.</p>';
  $('#check-report-name').textContent = report?.filename || 'Report';
  $('#check-time').textContent = report ? 'Version #' + report.id + ' | Saved ' + formatTimestamp(report.created_at) : 'No saved version';
  $('#final-upload-link').textContent = report ? 'Update report' : 'Add report';
  $('#report-extraction').textContent = extractionHint(report);
  renderAIAction('final', !canEdit() || pendingRequirementSaves.size > 0 || !current?.final_input_hash || !!readDraft('report') || !!$('#report-file').files.length);
  $('#report-check-hint').textContent = pendingRequirementSaves.size ? 'Saving requirement choices.' :
    !report || readDraft('report') || $('#report-file').files.length ? '' :
    !current?.final_input_hash ? 'Confirm at least one report requirement and save readable report text.' :
    report.connected_google_doc ? 'Checks the saved Google Doc version. Reconnect after editing the Doc.' : '';
  const check = current?.checks?.find((c) => c.kind === 'final');
  if (readDraft('report') || $('#report-file').files.length) {
    $('#check-results').className = 'empty-state';
    $('#check-results').innerHTML = `<strong>Unsaved report changes.</strong><p>Save the current draft before running or trusting a final check. The last check used ${check?.source_id ? `report version #${check.source_id}` : 'an earlier report'}.</p>`;
  } else if (check?.stale || (check && report && check.source_id !== report.id)) {
    $('#check-results').className = 'empty-state';
    $('#check-results').innerHTML = `<strong>Previous check is out of date.</strong><p>It used report version #${check.source_id || 'unknown'} and requirements ${escapeHtml((check.requirements_hash || 'unknown').slice(0,8))}. Save and check the current version again.</p>`;
  } else {
    showCheck(check ? JSON.parse(check.result_json) : null, check);
  }
  renderSubmission(check, report);
}
function showCheck(items, check) {
  const container = $('#check-results');
  if (!items) {
    const savedReport = latestSource('report');
    container.className = 'empty-state';
    container.innerHTML = savedReport
      ? '<strong>Not checked yet</strong><p>Check this report against the confirmed requirements.</p>'
      : '<strong>Start with a report</strong><p>Upload a file or paste your draft to run the check.</p>';
    return;
  }
  const key = String(check?.id || '');
  const opened = new Set(container.dataset.checkKey === key ?
    [...container.querySelectorAll('details[open][data-review-key]')].map(el => el.dataset.reviewKey) : []);
  container.dataset.checkKey = key;
  container.className = 'preflight-review';
  const snapshot = check?.requirements_snapshot ? JSON.parse(check.requirements_snapshot) : current?.requirements || [];
  const coverage = check?.coverage;
  const categories = [
    {key:'possible_gap', label:'Possible gaps', className:'gap'},
    {key:'unable_to_determine', label:'Cannot verify', className:'uncertain'},
    {key:'evidence_found', label:'Evidence found', className:'verified'},
  ];
  const grouped = categories.map(category => ({...category, rows:items.filter(item =>
    (item.status === 'evidence_found' && item.question ? 'possible_gap' : item.status) === category.key)}));
  const statusNames = {full:'Read',partial:'Partly read',unreadable:'Could not read',external:'External link, not read',missing:'Missing file'};
  const materials = (coverage?.materials || []).map(m => '<li><strong>'+escapeHtml(m.title)+'</strong><span>'+
    escapeHtml(statusNames[m.status] || 'Not checked')+(m.reason ? ' | '+escapeHtml(m.reason) : '')+'</span></li>').join('');
  const visual = coverage?.visual_review;
  const visualCount = visual?.pages.filter(page => page.status === 'reviewed').length || 0;
  const coverageNote = coverage?.status === 'partial' ? 'Some material could not be fully read.' :
    coverage?.status === 'unreadable' ? 'No readable material was verified.' : '';
  const summaries = grouped.map(group => '<div class="'+group.className+'"><strong>'+group.rows.length+
    '</strong><span>'+group.label+'</span></div>').join('');
  function finding(item) {
    const rank = Number(item.requirement_id);
    const requirement = snapshot.find(r => r.id === item.requirement_id);
    const review = current?.check_reviews?.find(r => r.check_id === check?.id && r.requirement_id === item.requirement_id);
    const parts = (item.evidence_parts || []).map(part => '<li><strong>'+escapeHtml(part.text)+'</strong>'+
      (renderEvidenceCitation(part) || '<p>No verified quote for this part.</p>')+'</li>').join('');
    return '<details class="review-finding" data-review-key="'+rank+'"'+(opened.has(String(rank))?' open':'')+
      '><summary><strong>'+escapeHtml(requirement?.text || 'Requirement')+'</strong>'+
      (review ? '<small>'+escapeHtml(review.decision)+'</small>' : '')+'</summary><div class="review-finding-body">'+
      (item.reason ? '<p>'+escapeHtml(item.reason)+'</p>' : '')+
      (item.question ? '<p><strong>Check:</strong> '+escapeHtml(item.question)+'</p>' : '')+
      renderEvidenceCitation(item)+(parts ? '<ol class="evidence-parts">'+parts+'</ol>' : '')+
      (review ? '<p>Reviewed by '+escapeHtml(review.reviewer)+(review.note ? ': '+escapeHtml(review.note) : '')+'</p>' : '')+
      (canEdit() && check?.id ? '<button type="button" class="secondary-button" data-review-item="'+rank+
        '" data-check-id="'+Number(check.id)+'">Record human review</button>' : '')+'</div></details>';
  }
  const list = grouped.filter(group => group.rows.length).map(group => {
    const rows = group.rows.map(finding).join('');
    const heading = group.label+' <small>'+group.rows.length+'</small>';
    return group.key === 'evidence_found' ? '<details class="review-group verified" data-review-key="evidence"'+
      (opened.has('evidence')?' open':'')+'><summary>'+heading+'</summary>'+rows+'</details>' :
      '<section class="review-group '+group.className+'"><h3>'+heading+'</h3>'+rows+'</section>';
  }).join('');
  const sources = materials || visual ? '<details class="check-materials review-sources" data-review-key="sources"'+
    (opened.has('sources')?' open':'')+'><summary>Materials checked</summary>'+
    (materials ? '<ul>'+materials+'</ul>' : '')+
    (visual ? '<p>Visual review: '+visualCount+'/'+Number(visual.total_pages)+' pages checked.</p><ul>'+
      visual.pages.map(p=>'<li><strong>Page '+Number(p.page)+'</strong><span>'+escapeHtml(p.note || 'Not checked')+'</span></li>').join('')+'</ul>' : '')+
    '</details>' : '';
  container.innerHTML = '<div class="review-counts" aria-label="AI check summary">'+summaries+'</div>'+
    '<p class="check-model">Checked version #'+Number(check?.source_id || 0)+
    (check?.created_at ? ' | '+escapeHtml(formatTimestamp(check.created_at)) : '')+'.</p>'+
    (coverageNote ? '<p class="review-coverage">'+escapeHtml(coverageNote)+'</p>' : '')+
    (list || '<p class="field-help">No findings were returned for this check.</p>')+sources;
}
function renderEvidenceCitation(item) {
  if (!item.evidence_quote) return '';
  const evidence = item.evidence_source;
  if (!evidence) return `<p>Evidence: “${escapeHtml(item.evidence_quote)}”</p>`;
  const [kind,id] = String(evidence.id).split(':');
  const sourceLink = /^\d+$/.test(id) && kind === 'report' ? ` <button type="button" class="subtle-button" data-open-source="${id}" data-evidence-position="${evidence.offset}" data-evidence-end="${evidence.end_offset}">Open report</button>` : /^\d+$/.test(id) && kind === 'deliverable' ? ` <a href="/api/projects/${currentId}/deliverables/${id}/file" download>Download original</a>` : '';
  return `<blockquote class="evidence-quote">“${escapeHtml(item.evidence_quote)}”</blockquote><p>${escapeHtml(evidence.title)} · extracted text position ${Number(evidence.offset) + 1}${sourceLink}</p>`;
}
function renderSubmission(check, report) {
  const tasks = current?.tasks || [], issues = (current?.issues || []).filter((issue) => !issue.resolved), deliverables = current?.deliverables || [];
  const blockers = [];
  if (pendingRequirementSaves.size) blockers.push('Saving requirement choices…');
  if (!tasks.length) blockers.push('No team tasks recorded');
  if (current?.requirements?.some((r) => r.active && !r.confirmed && !r.submission_logistics)) blockers.push('Some report requirements still need confirmation');
  if (current?.requirements?.some((r) => r.active && r.submission_logistics) && !current?.deadline) blockers.push('Set the project deadline from the brief');
  if (tasks.some((task) => task.status !== 'Submitted')) blockers.push('Some task contributions are not submitted');
  if (tasks.some((task) => task.status === 'Submitted' && !task.merged_to_report)) blockers.push('Some submitted contributions are not merged into the main report');
  if (issues.length) blockers.push(`${issues.length} open ${issues.length === 1 ? 'issue' : 'issues'}`);
  if (deliverables.some((item) => item.status === 'Not started' || !item.file_ref)) blockers.push('Other deliverables still need a file link and ready status');
  if (!report || !check || check.stale || readDraft('report') || $('#report-file').files.length) blockers.push('No current final check for the latest saved report and requirements');
  if (check && !check.stale) { const reviews = current?.check_reviews || []; const pending = JSON.parse(check.result_json).filter((item) => (item.status !== 'evidence_found' || item.question) && !reviews.some((review) => review.check_id === check.id && review.requirement_id === item.requirement_id && ['Confirmed','Accepted exception'].includes(review.decision))); if (pending.length) blockers.push(`${pending.length} AI findings still need human confirmation`); if (reviews.some((review) => review.check_id === check.id && review.decision === 'Needs work')) blockers.push('A human review still needs work'); }
  $('#submission-blockers').innerHTML = blockers.length ? `<strong>Before marking ready:</strong><ul>${blockers.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : '<p>All recorded checks are ready for the team to review.</p>';
  const editions = current?.editions || [];
  const selectedEdition = $('#submission-edition').value;
  $('#submission-edition').innerHTML = '<option value="">Not linked</option>' + editions.map((edition) => `<option value="${edition.id}">Package #${edition.id} · Report #${edition.report_id}</option>`).join('');
  if (editions.some((edition) => String(edition.id) === selectedEdition)) $('#submission-edition').value = selectedEdition;
  $('#edition-list').innerHTML = editions.length ? editions.map((edition) => `<div class="resource-item"><a href="/api/projects/${currentId}/editions/${edition.id}/file" download>Download package #${edition.id} · Report #${edition.report_id}</a><small>${escapeHtml(new Date(edition.created_at * 1000).toLocaleString('en-MY'))}</small></div>`).join('') : '<p class="field-help">No frozen package yet.</p>';
  $('#lock-edition').disabled = !canEdit() || !report || !!readDraft('report') || !!$('#report-file').files.length;
  const history = current?.hand_ins || [];
  $('#submission-status').textContent = history.length ? 'Recorded hand-ins are kept when the report changes.' : 'No external hand-in recorded yet.';
  $('#submission-summary-status').textContent = history.length ? 'Hand-in recorded' : blockers.length ? 'Not marked ready' : 'Ready to review';
  $('#submission-history').innerHTML = history.map((item) => `<div class="resource-item"><span>${escapeHtml(item.submitted_by)} · ${escapeHtml(item.submitted_where)}${item.report_id ? ` · Report #${item.report_id}` : ''}${item.receipt_ref ? ` · Receipt: ${escapeHtml(item.receipt_ref)}` : ''}</span><small>${escapeHtml(new Date(item.submitted_at || item.recorded_at * 1000).toLocaleString('en-MY'))}</small></div>`).join('');
  $('#mark-ready').disabled = !canEdit() || current?.role !== 'owner' || blockers.length > 0;
  $('#mark-submitted').disabled = !canEdit() || !['owner','member'].includes(current?.role) || !$('#submission-by').value.trim() || !$('#submission-where').value.trim();
}
async function saveSource(kind) {
  if (!requireProject()) return;
  if (savingSources.has(kind)) return;
  if (kind === 'brief' && briefPreviewPending) return toast('Wait for text extraction to finish before submitting.');
  const editor = $(`#${kind}-input`), fileInput = $(`#${kind}-file`), saveButton = $(`#save-${kind}`);
  const text = editor.value.trim();
  const file = fileInput.files[0];
  if (!text && !file) return toast('Choose a file or paste the instructions first.');
  const body = new FormData(); body.append('kind',kind); body.append('expected_source_id',String(file ? fileInput.dataset.baseId ?? latestSource(kind)?.id ?? 0 : readDraft(kind)?.baseId ?? latestSource(kind)?.id ?? 0)); if (file) { body.append('file',file); if (kind === 'brief' && fileInput.dataset.previewReady === '1' && text) body.append('text',text); } else body.append('text',text);
  savingSources.add(kind); editor.readOnly = true; fileInput.disabled = true; saveButton.disabled = true;
  const label = saveButton.textContent; saveButton.textContent = kind === 'brief' ? 'Submitting…' : 'Saving…';
  try {
    const result = await api(`/projects/${currentId}/sources`, {method:'POST',body});
    fileInput.value = ''; delete fileInput.dataset.baseId; delete fileInput.dataset.previewReady;
    if ($(`#${fileInput.id}-name`)) $(`#${fileInput.id}-name`).textContent = kind === 'brief' ? '' : fileHint;
    if (kind === 'brief') $('#brief-dropzone').classList.remove('has-file');
    clearDraft(kind);
    await loadCurrent();
    if (kind === 'brief' && result.extraction_status !== 'unavailable') { $('#brief-edit').open = false; setBriefPane('requirements', activeView === 'brief'); }
    toast(result.extraction_status === 'unavailable' ? `Original saved as version #${result.id}. Paste readable text to continue.` : kind === 'brief' ? `Brief submitted as version #${result.id}.` : `${kind === 'report' ? 'Report' : 'Teacher update'} saved as version #${result.id}.`);
    if (kind === 'brief' && latestSource('brief')?.id === result.id) queueBriefRequirements(currentId, latestSource('brief'));
  } catch (error) {
    if (error.status === 409) { await loadCurrent(); draftStatus(kind, latestSource(kind)); }
    throw error;
  } finally {
    savingSources.delete(kind); editor.readOnly = !canEdit(); fileInput.disabled = !canEdit(); saveButton.disabled = !canEdit(); saveButton.textContent = kind === 'brief' ? (latestSource('brief') ? 'Submit new version' : 'Submit brief') : label;
  }
}
async function handle(action) { try { await action(); } catch (error) { toast(error.message); } }
document.addEventListener('click', (event) => {
  if (event.target.closest('#message-toggle')) { closeNotifications(); const panel = $('#message-panel'); panel.hidden = !panel.hidden; $('#message-toggle').setAttribute('aria-expanded', String(!panel.hidden)); if (!panel.hidden) renderDirectInbox(); return; }
  if (event.target.closest('#notification-toggle')) { closeMessages(); const panel = $('#notification-panel'); panel.hidden = !panel.hidden; $('#notification-toggle').setAttribute('aria-expanded', String(!panel.hidden)); return; }
  const direct = event.target.closest('[data-direct-peer]');
  if (direct) { openDirectMessages(Number(direct.dataset.directPeer)); return; }
  const viewToggle = event.target.closest('[data-team-view]');
  if (viewToggle) { teamView = viewToggle.dataset.teamView === 'calendar' ? teamCalendarScale : 'list'; renderTaskWeek(current?.tasks || []); return; }
  const memberFilter = event.target.closest('[data-team-member]');
  if (memberFilter) {
    teamMember = memberFilter.dataset.teamMember;
    renderTaskWeek(current?.tasks || []);
    document.querySelector(`[data-team-member="${teamMember}"]`)?.focus({preventScroll:true});
    return;
  }
  const calendarScale = event.target.closest('[data-team-scale]');
  if (calendarScale) { teamCalendarScale = teamView = calendarScale.dataset.teamScale; renderTaskWeek(current?.tasks || []); return; }
  const teamWork = event.target.closest('[data-team-work-task]');
  if (teamWork) { openTeamTask(teamWork.dataset.teamWorkTask); return; }
  if (event.target.closest('#team-ai-connect')) {
    teamReportPanelOpen = !teamReportPanelOpen;
    if (!current?.report_tracking) reportConnectOpen = teamReportPanelOpen;
    renderGoogleReportImport();
    return;
  }
  const weekMove = event.target.closest('[data-task-week]');
  if (weekMove) {
    const step = Number(weekMove.dataset.taskWeek);
    if (teamView === 'timeline') taskTimelineOffset = step ? taskTimelineOffset + step : 0;
    else taskWeekOffset = step ? taskWeekOffset + step : 0;
    renderTaskWeek(current?.tasks || []);
    return;
  }
  if (event.target.closest('#team-task-back')) {
    const launcher = taskReturnSelector;
    showUndatedTasks = false; taskCalendarDate = ''; taskReturnSelector = ''; selectedTeamTaskId = null;
    renderTasks();
    const prior = launcher && $(launcher);
    const target = prior?.getClientRects().length ? prior : $('#task-week-heading');
    target.focus({preventScroll:true});
    target.scrollIntoView({block:'nearest'});
    return;
  }
  if (event.target.closest('#task-unscheduled')) {
    showUndatedTasks = true; taskCalendarDate = '';
    showTeamTaskScreen('#task-unscheduled');
    return;
  }
  const day = event.target.closest('[data-task-calendar-date]');
  if (day) {
    taskCalendarDate = day.dataset.taskCalendarDate; showUndatedTasks = false;
    showTeamTaskScreen(`[data-task-calendar-date="${taskCalendarDate}"]`);
    return;
  }
  if (event.target.closest('#close-section-plan')) { sectionPlanOpen = false; renderSectionPlan(current?.tasks || []); $('#suggest-sections').focus(); return; }
  if (event.target.closest('#suggest-sections')) { handle(async () => {
    if (sectionPlanBusy || !canEdit()) return;
    sectionPlanOpen = true;
    sectionPlanBusy = true; $('#section-plan-key-settings').hidden = true; $('#section-plan-status').textContent = 'Generating AI suggestions…'; renderSectionPlan(current?.tasks || []);
    try {
      const projectId = currentId;
      const result = await api(`/projects/${projectId}/sections/suggest`,{method:'POST'});
      if (projectId !== currentId) return;
      sectionPlanDraft = new Map(result.items.map((item) => [item.requirement_id,{...item,due:sectionPlanDraft.get(item.requirement_id)?.due || item.due || ''}]));
      $('#section-plan-status').textContent = result.items.some(item => item.date_source === 'default') ? 'Some dates use a starting suggestion. Check all due dates before confirming.' : '';
    } catch (error) {
      const message = ilmuConnectionMessage(error);
      $('#section-plan-status').textContent = message || error.message;
      $('#section-plan-key-settings').hidden = !message;
    }
    finally { sectionPlanBusy = false; renderSectionPlan(current?.tasks || []); }
  }); return; }
  if (event.target.closest('#confirm-sections')) { handle(async () => {
    if (sectionPlanBusy || !canEdit()) return;
    const projectId = currentId;
    const rows = [...document.querySelectorAll('[data-plan-row]')];
    if (rows.some(row => !checkScheduleField(row.querySelector('[data-plan-due]')))) return;
    const items = rows.map((row) => ({requirement_id:Number(row.dataset.planRow),title:row.querySelector('[data-plan-title]').value.trim().replace(/\s+/g, ' '),owner_id:Number(row.querySelector('[data-plan-owner]').value),due:row.querySelector('[data-plan-due]').value}));
    if (items.some((item) => item.title.length < 2 || !item.owner_id)) { $('#section-plan-status').textContent = 'Give every section a task name and owner.'; return; }
    sectionPlanBusy = true; $('#section-plan-status').textContent = 'Saving the confirmed plan…'; renderSectionPlan(current?.tasks || []);
    try { await api(`/projects/${projectId}/sections/confirm`,{method:'POST',body:json({items})}); if (projectId !== currentId) return; sectionPlanDraft = new Map(); $('#section-plan-status').textContent = ''; await loadCurrent(); if (projectId !== currentId) return; taskWeekOffset = 0; renderTaskWeek(current?.tasks || []); toast('Assignments saved to Team progress.'); }
    catch (error) { $('#section-plan-status').textContent = error.message; }
    finally { sectionPlanBusy = false; renderSectionPlan(current?.tasks || []); }
  }); return; }
  const message = event.target.closest('[data-message-task]');
  if (message) { closeMessages(); navigate('tasks'); setTimeout(() => document.getElementById(`task-${message.dataset.messageTask}`)?.scrollIntoView({block:'center'}), 120); return; }
  const searchTask = event.target.closest('[data-search-global-task]');
  if (searchTask) { $('#global-search-results').hidden = true; $('#global-search-input').setAttribute('aria-expanded','false'); navigate('tasks'); setTimeout(() => document.getElementById(`task-${searchTask.dataset.searchGlobalTask}`)?.scrollIntoView({block:'center'}), 120); return; }
  if (!event.target.closest('.global-search')) { $('#global-search-results').hidden = true; $('#global-search-input').setAttribute('aria-expanded','false'); }
  const notification = event.target.closest('[data-notification-project]');
  if (notification) { closeNotifications(); handle(async () => { const id = Number(notification.dataset.notificationProject); if (!projects.some((project) => project.id === id) || (id !== currentId && !allowProjectSwitch())) return; currentId = id; await loadCurrent(); navigate(notification.dataset.notificationKind === 'issue' || notification.dataset.notificationKind === 'task' ? 'tasks' : 'project'); }); return; }
  if (!event.target.closest('#notification-panel')) closeNotifications();
  if (!event.target.closest('#message-panel')) closeMessages();
  if (event.target.closest('[data-set-project-deadline]')) { $('#manage-project').click(); return; }
  if (event.target.closest('[data-open-requirement]')) { $('#open-requirement-row').click(); return; }
  const draftAction = event.target.closest('[data-draft-action]');
  if (draftAction && canEdit()) { const {draftAction:action,draftKind:kind} = draftAction.dataset; const source = latestSource(kind); if (!source) return; if (action === 'compare') { document.querySelector(`[data-open-source="${source.id}"]`)?.click(); return; } const draft = readDraft(kind); if (draft) writeDraft(kind,draft.value,source.id); const file = $(`#${kind}-file`); if (file.files.length) file.dataset.baseId = String(source.id); draftStatus(kind,source); toast('Draft kept. Save to create a new version; the previous team version remains in history.'); return; }
  const filePicker = event.target.closest('[data-pick-file]'); if (filePicker && canEdit()) { document.getElementById(filePicker.dataset.pickFile)?.click(); return; }
  const sourceButton = event.target.closest('[data-open-source]');
  if (sourceButton) {
    const source = current?.sources?.find(item => item.id === Number(sourceButton.dataset.openSource));
    if (source && activeView === 'brief' && source.id === latestSource('brief')?.id && sourceButton.closest('#requirements-list')) {
      setBriefPane('original'); $('#brief-preview').focus({preventScroll:true}); $('#brief-preview').scrollIntoView({block:'nearest'}); return;
    }
    if (source) void openSourceHistory(source, sourceButton.dataset);
    return;
  }
  const reviewButton = event.target.closest('[data-review-item]'); if (reviewButton) { const form = $('#review-form'); form.reset(); form.elements.decision.value = ''; form.dataset.projectId = String(currentId); form.dataset.checkId = reviewButton.dataset.checkId; form.dataset.requirementId = reviewButton.dataset.reviewItem; $('#review-dialog').showModal(); return; }
  const downloadDeliverable = event.target.closest('[data-download-deliverable]'); if (downloadDeliverable) handle(async () => { const id = Number(downloadDeliverable.dataset.downloadDeliverable), item = current.deliverables.find((entry) => entry.id === id); const response = await fetch(`/api/projects/${currentId}/deliverables/${id}/file`, {credentials:'same-origin'}); if (!response.ok) throw new Error('Could not download the deliverable file.'); const url = URL.createObjectURL(await response.blob()); const link = document.createElement('a'); link.href = url; link.download = item.file_name || `deliverable-${id}`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); });
  const monthControl = event.target.closest('[data-calendar-month]');
  if (monthControl) {
    const action = monthControl.dataset.calendarMonth, base = calendarMonth || new Date();
    calendarMonth = action === 'today' ? null : new Date(base.getFullYear(), base.getMonth() + Number(action), 1, 12);
    selectedCalendarDate = action === 'today' ? localToday() : '';
    renderOverviewCalendar();
    return;
  }
  const calendarDay = event.target.closest('[data-calendar-date]');
  if (calendarDay) {
    selectedCalendarDate = calendarDay.dataset.calendarDate;
    renderOverviewCalendar();
    document.querySelector(`[data-calendar-date="${selectedCalendarDate}"]`)?.focus({preventScroll:true});
    return;
  }
  const workspaceTask = event.target.closest('[data-open-workspace-task]');
  if (workspaceTask) {
    handle(async () => {
      const id = Number(workspaceTask.dataset.taskProject), taskId = Number(workspaceTask.dataset.openWorkspaceTask);
      if (!projects.some((project) => project.id === id && project.role !== 'teacher' && !project.archived_at)) return;
      if (!await showProject(id, 'tasks') || current?.id !== id) return;
      if (!current.tasks?.some((task) => task.id === taskId)) { toast('This task is no longer available.'); return; }
      navigate('tasks');
      requestAnimationFrame(() => openTeamTask(taskId));
    });
    return;
  }
  const requirementTask = event.target.closest('[data-requirement-task]');
  if (requirementTask) { openTaskForm(Number(requirementTask.dataset.requirementTask)); return; }
  const nav = event.target.closest('[data-view],[data-go]'); if (nav) navigate(nav.dataset.view || nav.dataset.go);
  const projectLink = event.target.closest('[data-open-project],[data-open-upcoming-project]');
  if (projectLink) handle(async () => {
    $('#global-search-results').hidden = true;
    $('#global-search-input').setAttribute('aria-expanded','false');
    await showProject(Number(projectLink.dataset.openProject || projectLink.dataset.openUpcomingProject), projectLink.hasAttribute('data-open-team') ? 'people' : projectLink.dataset.openUpcomingProject ? 'tasks' : 'project');
  });
  const close = event.target.closest('[data-close]'); if (close) { document.getElementById(close.dataset.close).close(); return; }
  const remove = event.target.closest('[data-remove-requirement]'); if (remove) handle(async () => { await api(`/projects/${currentId}/requirements/${remove.dataset.removeRequirement}`,{method:'DELETE'}); await loadCurrent(); });
  const edit = event.target.closest('[data-edit-requirement]'); if (edit) { const r = current.requirements.find((x) => x.id === Number(edit.dataset.editRequirement)); const content = edit.closest('.requirement-item')?.querySelector('div'); if (r && content && !content.querySelector('.requirement-inline-edit')) { const form = document.createElement('form'); form.className = 'requirement-inline-edit'; form.dataset.requirementId = String(r.id); form.innerHTML = '<textarea aria-label="Edit requirement text" rows="3"></textarea><div><button type="submit" class="primary-button">Save change</button><button type="button" class="secondary-button" data-cancel-requirement-edit>Cancel</button></div>'; form.querySelector('textarea').value = r.text; content.prepend(form); content.classList.add('is-editing'); form.querySelector('textarea').focus(); } return; }
  if (event.target.closest('[data-cancel-requirement-edit]')) { renderBrief(); return; }
  const evidence = event.target.closest('[data-save-evidence]');
  if (evidence) { void saveAndReviewTask(Number(evidence.dataset.saveEvidence)); return; }
  const removeTaskFile = event.target.closest('[data-remove-task-file]');
  if (removeTaskFile) {
    const id = Number(removeTaskFile.dataset.removeTaskFile), key = taskUpdateKey(currentId,id);
    if (!taskUpdateStates.get(key)?.saving) {
      taskUpdateDrafts.set(key,{...taskUpdateDrafts.get(key),file:null});
      const input = document.getElementById(`task-upload-${id}`); if (input) input.value = '';
      updateTaskComposer(id);
    }
    return;
  }
  const blocker = event.target.closest('[data-save-blocker]'); if (blocker) handle(async () => { const id = Number(blocker.dataset.saveBlocker); const value = document.querySelector(`[data-blocker-input="${id}"]`).value.trim(); const task = current.tasks.find((entry) => entry.id === id); await api(`/projects/${currentId}/tasks/${id}`,{method:'PATCH',body:json({blocker_note:value,expected_updated_at:task.updated_at})}); await loadCurrent(); toast('Blocker note saved.'); });
  const removeMember = event.target.closest('[data-remove-member]'); if (removeMember) handle(async () => { const id = Number(removeMember.dataset.removeMember); const member = current.members.find((m) => m.id === id); if (!canEdit() || current.role !== 'owner' || !member || !confirm(`Remove ${member.name} from this project? Their tasks will become unassigned and the team invite link will reset.`)) return; await api(`/projects/${currentId}/members/${id}`,{method:'DELETE'}); await loadCurrent(); renderManageMembers(); toast('Access removed. The team invite link was reset.'); });
});
document.addEventListener('input', (event) => {
  const title = event.target.closest('[data-plan-title]');
  if (title) { const id = Number(title.dataset.planTitle); sectionPlanDraft.set(id,{...(sectionPlanDraft.get(id) || {}),title:title.value}); }
});
document.addEventListener('change', (event) => {
  const attachmentTask = Number(event.target.dataset.evidenceFile);
  if (attachmentTask) {
    const key = taskUpdateKey(currentId,attachmentTask), file = event.target.files[0];
    if (file && file.size > 10 * 1024 * 1024) { event.target.value = ''; toast('Choose a file up to 10 MB.'); return; }
    if (file && !taskUpdateStates.get(key)?.saving) taskUpdateDrafts.set(key,{...taskUpdateDrafts.get(key),file});
    updateTaskComposer(attachmentTask);
    return;
  }

  const due = event.target.closest('[data-plan-due]');
  if (due) { const id = Number(due.dataset.planDue); sectionPlanDraft.set(id,{...(sectionPlanDraft.get(id) || {}),due:due.value}); }
  const owner = event.target.closest('[data-plan-owner]');
  if (owner) { const id = Number(owner.dataset.planOwner); sectionPlanDraft.set(id,{...(sectionPlanDraft.get(id) || {}),owner_id:Number(owner.value)}); }
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !$('#notification-panel').hidden) { closeNotifications(); $('#notification-toggle').focus(); } });
document.addEventListener('change', (event) => {

  if (event.target.dataset.confirm) {
    const r = editableBriefItems().find(item => item.id === Number(event.target.dataset.confirm));
    if (r) queueRequirementChoices([r],event.target.checked);
  }
  if (event.target.dataset.status) handle(async () => {
    const control = event.target, id = Number(control.dataset.status), projectId = currentId;
    const task = current?.tasks?.find(entry => entry.id === id);
    if (!task) return;
    control.disabled = true;
    try {
      await api(`/projects/${projectId}/tasks/${id}`,{method:'PATCH',body:json({status:control.value,expected_updated_at:task.updated_at})});
      if (currentId === projectId) await loadCurrent();
    } catch (error) { control.value = task.status; throw error; }
    finally { control.disabled = false; }
  });
  if (event.target.dataset.merged) handle(async () => { const id = Number(event.target.dataset.merged), task = current.tasks.find((entry) => entry.id === id); await api(`/projects/${currentId}/tasks/${id}`,{method:'PATCH',body:json({merged_to_report:event.target.checked,expected_updated_at:task.updated_at})}); await loadCurrent(); toast(event.target.checked ? 'Marked as merged into the main report.' : 'Marked as not yet merged.'); });
  if (event.target.dataset.taskDue) handle(async () => {
    const input = event.target, projectId = currentId, id = Number(input.dataset.taskDue);
    const previous = current?.tasks?.find(task => task.id === id)?.due || '';
    if (!checkScheduleField(input, previous)) { input.value = previous; return; }

    const task = current?.tasks?.find((entry) => entry.id === id);
    if (!task) return;
    input.disabled = true;
    try { await api('/projects/'+projectId+'/tasks/'+id,{method:'PATCH',body:json({due:input.value,expected_updated_at:task.updated_at})}); if (projectId === currentId) await loadCurrent(); }
    catch (error) { input.value = task.due || ''; throw error; }
    finally { input.disabled = false; }
  });
  if (event.target.dataset.taskOwner) handle(async () => { const id = Number(event.target.dataset.taskOwner), task = current.tasks.find((entry) => entry.id === id); await api(`/projects/${currentId}/tasks/${id}`,{method:'PATCH',body:json({owner_id:event.target.value ? Number(event.target.value) : null,expected_updated_at:task.updated_at})}); await loadCurrent(); toast('Task owner updated.'); });
  if (event.target.dataset.teacherVisible) handle(async () => { const id = Number(event.target.dataset.teacherVisible), task = current.tasks.find((entry) => entry.id === id); await api(`/projects/${currentId}/tasks/${id}`,{method:'PATCH',body:json({teacher_visible:event.target.checked,expected_updated_at:task.updated_at})}); await loadCurrent(); });
  const fileKind = draftKinds.find((kind) => event.target.id === `${kind}-file`);
  if (fileKind) { const selected = event.target.files[0]; event.target.dataset.baseId = String(latestSource(fileKind)?.id || 0); const label = $(`#${event.target.id}-name`); if (label) label.textContent = selected?.name ? `Selected: ${selected.name}${fileKind === 'brief' ? ' · Extracting text…' : ' · Text recognition runs after saving.'}` : fileKind === 'brief' ? '' : fileHint; if (fileKind === 'brief') { const previewRequest = ++briefPreviewRequest; briefPreviewPending = false; delete event.target.dataset.previewReady; $('#brief-dropzone').classList.toggle('has-file', !!selected); setBriefInputMode('file'); if (selected) { const input = $('#brief-input'), startingText = input.value, projectId = currentId, body = new FormData(); body.append('file',selected); briefPreviewPending = true; handle(async () => { try { const preview = await api(`/projects/${projectId}/sources/preview`,{method:'POST',body}); if ($('#brief-file').files[0] !== selected || currentId !== projectId) return; if (input.value === startingText) { input.value = preview.content; writeDraft('brief',preview.content,latestSource('brief')?.id || 0); } event.target.dataset.previewReady = '1'; label.textContent = `${selected.name} · ${preview.extraction_status === 'partial' ? 'Partial text. Review before submitting.' : 'Review before submitting.'}`; draftStatus('brief',latestSource('brief')); } catch (error) { if ($('#brief-file').files[0] !== selected || currentId !== projectId) return; label.textContent = `${selected.name} · ${error.message}. You can type the brief above.`; } finally { if (previewRequest === briefPreviewRequest) briefPreviewPending = false; } }); } } draftStatus(fileKind,latestSource(fileKind)); if (fileKind === 'report') renderCheck(); }
});
const projectSwitcherButton = $('#project-switcher');
const projectSwitcherPanel = $('#project-switcher-panel');
projectSwitcherPanel.addEventListener('beforetoggle', (event) => {
  if (event.newState === 'open') positionProjectSwitcher();
});
projectSwitcherPanel.addEventListener('toggle', (event) => {
  const open = event.newState === 'open';
  projectSwitcherButton.setAttribute('aria-expanded',String(open));
  if (open) positionProjectSwitcher();
});
projectSwitcherPanel.addEventListener('click', (event) => {
  const choice = event.target.closest('[data-switch-project]');
  if (!choice) return;
  projectSwitcherPanel.hidePopover();
  projectSwitcherButton.focus({preventScroll:true});
  const id = Number(choice.dataset.switchProject);
  if (id !== currentId) handle(() => showProject(id,'project'));
});
function projectSwitcherKeys(event) {
  if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
  event.preventDefault();
  if (!projectSwitcherPanel.matches(':popover-open')) projectSwitcherPanel.showPopover({source:projectSwitcherButton});
  const items = [...projectSwitcherPanel.querySelectorAll('[data-switch-project]')];
  if (!items.length) return;
  const index = items.indexOf(document.activeElement);
  const selected = items.findIndex((button) => button.getAttribute('aria-current') === 'true');
  const step = event.key === 'ArrowUp' ? -1 : 1;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length-1 :
    index < 0 ? Math.max(0,selected) : (index+step+items.length)%items.length;
  items[next].focus();
}
projectSwitcherButton.addEventListener('keydown', projectSwitcherKeys);
projectSwitcherPanel.addEventListener('keydown', projectSwitcherKeys);
function repositionOpenSwitcher() {
  if (projectSwitcherPanel.matches(':popover-open')) positionProjectSwitcher();
}
window.addEventListener('resize',repositionOpenSwitcher);
window.addEventListener('scroll',repositionOpenSwitcher,{passive:true});
$('#brief-input-mode').addEventListener('click', (event) => {
  const button = event.target.closest('[data-brief-mode]');
  if (!button) return;
  if (button.dataset.briefMode === 'text' && $('#brief-file').files.length) {
    $('#brief-file').value = '';
    $('#brief-file-name').textContent = '';
    $('#brief-dropzone').classList.remove('has-file');
  }
  setBriefInputMode(button.dataset.briefMode);
});
const briefDropzone = $('#brief-dropzone');
briefDropzone.addEventListener('click', (event) => { if (!event.target.closest('[data-pick-file]') && canEdit()) $('#brief-file').click(); });
briefDropzone.addEventListener('keydown', (event) => { if ((event.key === 'Enter' || event.key === ' ') && event.target === briefDropzone && canEdit()) { event.preventDefault(); $('#brief-file').click(); } });
for (const name of ['dragenter','dragover']) briefDropzone.addEventListener(name, (event) => { event.preventDefault(); if (canEdit()) briefDropzone.classList.add('drag-over'); });
for (const name of ['dragleave','drop']) briefDropzone.addEventListener(name, (event) => { event.preventDefault(); briefDropzone.classList.remove('drag-over'); });
briefDropzone.addEventListener('drop', (event) => {
  if (!canEdit() || !event.dataTransfer?.files?.length) return;
  const file = event.dataTransfer.files[0];
  if (!/\.(pdf|docx|txt|png|jpe?g|webp)$/i.test(file.name)) return toast('Use a PDF, Word, image, or text file.');
  if (file.size > 10 * 1024 * 1024) return toast('Files must be 10 MB or smaller.');
  const transfer = new DataTransfer(); transfer.items.add(file);
  $('#brief-file').files = transfer.files;
  $('#brief-file').dispatchEvent(new Event('change', {bubbles:true}));
});
draftKinds.forEach((kind) => {
  $(`#${kind}-input`).addEventListener('input', () => {
    const file = $(`#${kind}-file`);
    if (file.files.length && kind !== 'brief') {
      file.value = '';
      if ($(`#${kind}-file-name`)) $(`#${kind}-file-name`).textContent = kind === 'brief' ? '' : fileHint;
      if (kind === 'brief') $('#brief-dropzone').classList.remove('has-file');
    }
    const input = $(`#${kind}-input`), source = latestSource(kind), existing = readDraft(kind);
    if (kind === 'brief' && file.files.length) file.dataset.previewReady = '1';
    if (kind !== 'announcement' && input.value === (source?.content || '')) clearDraft(kind);
    else if (kind === 'announcement' && !input.value) clearDraft(kind);
    else writeDraft(kind, input.value, existing?.baseId ?? source?.id ?? 0);
    draftStatus(kind, source);
    if (kind === 'report') renderCheck();
  });
});
window.addEventListener('beforeunload', (event) => { if (draftKinds.some((kind) => $(`#${kind}-file`).files.length)) { event.preventDefault(); event.returnValue = ''; } });
$('#login-tab').addEventListener('click', () => { setAuthMode('login'); $('#auth-heading').focus(); });
$('#register-tab').addEventListener('click', () => { setAuthMode('register'); $('#auth-heading').focus(); });
$('#auth-password-toggle').addEventListener('click', () => setAuthPasswordVisibility($('#auth-password').type === 'password'));
$('#auth-form').addEventListener('submit', (event) => { event.preventDefault(); handle(async () => { const data = new FormData(event.currentTarget); $('#auth-error').textContent = ''; try { await api(`/auth/${authMode}`,{method:'POST',body:json({name:data.get('name') || '',email:data.get('email'),password:data.get('password')})}); await enterWorkspace(true); } catch (error) { $('#auth-error').textContent = error.message; } }); });
$('#google-login').addEventListener('click', (event) => { if (!googleAvailable) { event.preventDefault(); $('#auth-error').textContent = 'Google login is not configured yet. Use your email and password for now.'; } });
const signOut = () => handle(async () => { await api('/auth/logout',{method:'POST'}); clearTourPause(); ++ilmuSettingsRequest; $('#ilmu-key').value = ''; showIlmuConnection(false); ++workspaceRequest; ++detailRequest; ++switchRequest; pendingSwitch = 0; projectReads.clear(); taskUpdateDrafts.clear(); taskUpdateStates.clear(); $('#project-opening-status').hidden = true; user = null; projects = []; current = null; currentId = null; selectedCalendarDate = ''; calendarMonth = null; $('#workspace-task-project').value = ''; showAuth(); });
let ilmuSettingsRequest = 0;
function showIlmuConnection(connected, workspaceKey = false) {
  $('#ilmu-key-disconnect').hidden = !connected;
  $('#ilmu-key-status').textContent = connected ? 'Personal key connected for this sign-in.' :
    workspaceKey ? 'No personal key connected. The workspace key is available.' : 'No API key connected.';
}
async function loadIlmuSettings() {
  const request = ++ilmuSettingsRequest;
  try {
    const info = await api('/settings/ilmu', {cache:'no-store'});
    if (request === ilmuSettingsRequest) showIlmuConnection(info.connected, info.workspace_key);
  } catch (error) {
    if (request === ilmuSettingsRequest) $('#ilmu-key-status').textContent = error.message;
  }
}
$('#ilmu-key-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = $('#ilmu-key'), connect = $('#ilmu-key-connect'), disconnect = $('#ilmu-key-disconnect');
  if (connect.disabled) return;
  const request = ++ilmuSettingsRequest;
  connect.disabled = disconnect.disabled = true;
  $('#ilmu-key-status').textContent = 'Testing connection...';
  const key = input.value.trim();
  input.value = '';
  try {
    await api('/settings/ilmu', {method:'POST', body:json({key})});
    if (request === ilmuSettingsRequest) showIlmuConnection(true);
  } catch (error) {
    if (request === ilmuSettingsRequest) $('#ilmu-key-status').textContent = error.message;
  } finally {
    connect.disabled = disconnect.disabled = false;
  }
});
$('#ilmu-key-disconnect').addEventListener('click', () => handle(async () => {
  await api('/settings/ilmu', {method:'DELETE'});
  await loadIlmuSettings();
}));
const closeAccountMenu = () => { $('#sidebar-account-menu').hidden = true; $('#sidebar-profile-top').setAttribute('aria-expanded','false'); };
$('#sidebar-profile-top').addEventListener('click', () => { const menu = $('#sidebar-account-menu'); menu.hidden = !menu.hidden; $('#sidebar-profile-top').setAttribute('aria-expanded',String(!menu.hidden)); if (!menu.hidden) menu.querySelector('button')?.focus(); });
$('#sidebar-account-menu').addEventListener('click', (event) => { if (event.target.closest('button')) closeAccountMenu(); });
document.addEventListener('pointerdown', (event) => { if (!event.target.closest('.sidebar-account')) closeAccountMenu(); });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !$('#sidebar-account-menu').hidden) { closeAccountMenu(); $('#sidebar-profile-top').focus(); } });
$('#logout-button').addEventListener('click', signOut);
$('#sidebar-collapse').addEventListener('click', () => setSidebarCollapsed(!$('#app-shell').classList.contains('sidebar-collapsed')));
$('#welcome-signout').addEventListener('click', signOut);
const tourByRole = {
  owner:[
    {view:'project', target:'#project-next-action, .project-next-step h2', title:'Start with a project', copy:'Keep the assignment, teammates and deadline together.'},
    {view:'brief', pane:'original', target:'#brief-input, #brief-dropzone button, #brief-edit-label', title:'Add the assignment brief', copy:'Upload the original instructions, then review the requirements AI suggests.'},
    {view:'brief', pane:'requirements', target:'[data-requirement-task]:not([disabled]), #suggest-sections:not([disabled])', title:'Give each task an owner', copy:'Confirm the requirements, then give each task an owner and due date.'},
    {view:'tasks', target:'#task-week-grid .task-month-day.has-tasks, #task-week-grid .team-work-row, .team-view-picker [data-team-view=list]', title:'Share a task update', copy:'Open a task from the calendar or list, then select Add update. Saving starts the AI review automatically.'},
    {view:'check', target:'#run-check:not([disabled]), #final-upload-link', title:'Check before submitting', copy:'Save your report, then check for gaps against the confirmed requirements.'},
  ],
  member:[
    {view:'people',target:'.people-page-head h1, .people-page-head h2',title:'Meet your team',copy:'See who is in the project and message a teammate.'},
    {view:'tasks',target:'#task-week-grid .task-month-day.has-tasks, #task-week-grid .team-work-row, .team-view-picker [data-team-view=list]',title:'Find and update your tasks',copy:'Open your task from the calendar or list, then select Add update. Saving starts the AI review automatically.'},
    {view:'brief',pane:'requirements',target:'#brief-page-title',title:'Check the assignment requirements',copy:'Open the original instructions when you need more context.'},
  ],
  teacher:[
    {view:'teacher',target:'#teacher-project-title',title:'Open the shared project',copy:'This read-only view shows what the team chooses to share.'},
    {view:'teacher',target:'.teacher-section:has(#teacher-tasks) h2',title:'Review shared progress',copy:'See the published task updates, without opening private team discussions.'},
    {view:'teacher',target:'.teacher-section:has(#teacher-links) h2',title:'Open shared materials',copy:'Use the published links to inspect the work the team has made available.'},
  ],
};
const tourDialog = $('#threadline-tour');
const tourSpot = tourDialog.querySelector('.tour-spotlight');
let tourRole = 'owner', tourStep = 0, tourAfterCreate = false, tourPaused = null;
const tourSeenKey = role => 'threadline-tour-v2-' + user?.id + '-' + role;
const tourSteps = () => tourByRole[tourRole] || tourByRole.owner;
function tourCanNavigate() { return Boolean(current); }
function clearTourPause() {
  tourPaused = null;
  $('#tour-resume').hidden = true;
}
const tourFeatures = [
  {view:'projects', target:'#project-library-create', title:'Create and organize projects', copy:'Create, switch and organize projects and their deadlines.', access:'all'},
  {view:'overview', target:'#dashboard-today-list, #hero-title', title:'Dashboard and upcoming work', copy:'See your own tasks, overdue work and active projects at a glance.', access:'all'},
  {view:'calendar', target:'#calendar-days', title:'Project calendar and export', copy:'Read deadlines by date and export them to your own calendar.', access:'all'},
  {view:'workspace-tasks', target:'#workspace-task-project', title:'Tasks across projects', copy:'See work assigned to you and filter it by project.', access:'all'},
  {view:'brief', pane:'original', target:'#brief-input, #brief-dropzone button, #brief-edit-label', title:'Assignment brief and versions', copy:'Paste instructions or upload PDF, Word or an image. Review the original and reopen saved versions.', access:'team'},
  {view:'brief', pane:'requirements', target:'#extract-requirements:not([disabled]), #requirements-list', title:'AI requirements checklist', copy:'Extract requirements, verify the original passage, edit mistakes and confirm the checklist.', access:'team'},
  {view:'brief', pane:'requirements', target:'#suggest-sections:not([disabled]), [data-requirement-task]:not([disabled])', title:'Assign tasks', copy:'Set owners, teammates and due dates. Review AI suggestions before confirming them.', access:'team'},
  {view:'tasks', target:'.team-view-picker', title:'Calendar, list and task updates', copy:'Switch views, filter by teammate and open a task. Add notes, links or files, read comments, and report blockers.', access:'team'},
  {view:'tasks', target:'#team-ai-connect, #team-doc-original', title:'Google Docs (optional)', copy:'A shared draft can provide AI progress estimates. A private Doc is saved as a copy, not tracked live. Your team marks tasks complete.', access:'owner'},
  {view:'tasks', target:'#task-week-grid .task-month-day.has-tasks, .team-view-picker', title:'AI suggestions on tasks', copy:'Open a flagged task to see what may be missing and what to do next. AI cannot verify work it cannot read.', access:'team'},
  {view:'people', target:'#project-people-invite, #project-people-list', title:'People, invitations and chat', copy:'Invite teammates, check roles and open a private message. Project owners choose what teachers can see.', access:'team'},
  {view:'activity', target:'#activity-member, #team-activity-heading', title:'Activity and notifications', copy:'See changes, filter by teammate, and use the bell for reminders. The search bar finds projects and tasks.', access:'team'},
  {view:'draft', target:'#report-input, #report-file', title:'Report drafts and versions', copy:'Save, replace or reopen a report before checking the final version.', access:'team'},
  {view:'check', target:'#run-check:not([disabled]), #final-upload-link', title:'Final Check and submission record', copy:'Check the report against the brief, review evidence and possible gaps, freeze a version and record the actual hand-in. Threadline does not submit it for you.', access:'team'},
  {view:'project', target:'#share-strip summary', title:'Project settings and backups', copy:'Manage project details and access, export a backup, or archive a project. The available actions depend on your role.', access:'team'},
  {view:'tasks', target:'#assistant-toggle', title:'Ask Threadline', copy:'Open the sparkle button to ask what is missing, who is blocked, or what to work on next.', access:'team'},
  {view:'profile', target:'#profile-accounts-title, #profile-title', title:'Profile and connected accounts', copy:'Manage your profile, linked accounts and ILMUcode access. Reopen this guide from your profile.', access:'all'},
  {view:'api-settings', target:'#ilmu-key', title:'ILMUcode API key', copy:'Connect a personal key if your project does not already have AI access.', access:'team'},
  {view:'teacher', target:'#teacher-project-title', title:'Teacher view', copy:'Open a project shared with you and read only its published task updates and materials; private team conversations are not visible.', access:'teacher'}
];
let tourFeature = null, tourCatalogOpen = false;
const tourCatalog = $('#tour-feature-list');
function canUseTourFeature(feature) {
  return feature.access === 'all' || (feature.access === 'teacher' ? tourRole === 'teacher' : feature.access === 'owner' ? tourRole === 'owner' : tourRole !== 'teacher');
}
const tourEntry = () => tourFeature || tourSteps()[tourStep];
const tourFirstCreate = () => !tourFeature && !projects.length && tourStep === 0;
function visibleTourTarget() {
  if (tourCatalogOpen) return null;
  const selectors = tourFirstCreate() ? '#welcome-create' : tourEntry().target;
  for (const selector of selectors.split(',')) {
    for (const el of document.querySelectorAll(selector.trim())) {
      if (!el.closest('[hidden], .view:not(.active)') && el.checkVisibility({visibilityProperty:true, opacityProperty:true}) && el.getClientRects().length) return el;
    }
  }
  return null;
}
function tourPanelPosition(rect, width, height, vw, vh) {
  const pad = 12, gap = 12;
  const clamp = (start, extent, screen) => Math.max(pad, Math.min(start, screen - extent - pad));
  const x = clamp(rect.left, width, vw), y = clamp(rect.top, height, vh);
  if (rect.bottom + gap + height <= vh - pad) return [x, rect.bottom + gap];
  if (rect.top - gap - height >= pad) return [x, rect.top - gap - height];
  if (rect.right + gap + width <= vw - pad) return [rect.right + gap, y];
  if (rect.left - gap - width >= pad) return [rect.left - gap - width, y];
  return null;
}
function placeTourSpotlight(scroll = false) {
  if (!tourDialog.open) return;
  const target = visibleTourTarget();
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  // The docked and anchored cards share a width so text never reflows mid-placement.
  const {width, height} = tourDialog.getBoundingClientRect();
  let spotBox, panel;
  if (target && width && height) {
    for (const alignment of scroll ? ['center','start','end'] : [null]) {
      if (alignment) target.scrollIntoView({block:alignment,inline:'nearest',behavior:'instant'});
      const box = target.getBoundingClientRect();
      if (box.top < 5 || box.left < 5 || box.bottom > vh-5 || box.right > vw-5) continue;
      const left = Math.max(6,box.left - 6), top = Math.max(6,box.top - 6);
      const right = Math.min(vw-6,box.right + 6), bottom = Math.min(vh-6,box.bottom + 6);
      if (right <= left || bottom <= top) continue;
      const candidate = {left,top,right,bottom};
      panel = tourPanelPosition(candidate,width,height,vw,vh);
      if (panel) { spotBox = candidate; break; }
    }
  }
  if (!panel || !spotBox) {
    tourDialog.classList.remove('has-spotlight');
    tourSpot.hidden = true;
    return;
  }
  const {left,top,right,bottom} = spotBox;
  Object.assign(tourSpot.style,{left:left+'px',top:top+'px',width:(right-left)+'px',height:(bottom-top)+'px'});
  tourDialog.style.setProperty('--tour-x',panel[0]+'px');
  tourDialog.style.setProperty('--tour-y',panel[1]+'px');
  tourDialog.classList.add('has-spotlight');
  tourSpot.hidden = false;
}
let tourLayoutFrame = 0, tourScrollRequested = false, tourMeasure = '';
function queueTourLayout(scroll = false) {
  if (!tourDialog.open) return;
  tourScrollRequested ||= scroll;
  if (tourLayoutFrame) return;
  tourLayoutFrame = requestAnimationFrame(() => {
    tourLayoutFrame = 0;
    const shouldScroll = tourScrollRequested;
    tourScrollRequested = false;
    const box = visibleTourTarget()?.getBoundingClientRect();
    const {width,height} = tourDialog.getBoundingClientRect();
    const key = [box?.left,box?.top,box?.right,box?.bottom,width,height,innerWidth,innerHeight].join(',');
    if (shouldScroll || tourMeasure !== key) {
      tourMeasure = key;
      placeTourSpotlight(shouldScroll);
    }
    queueTourLayout();
  });
}
window.addEventListener('resize', () => queueTourLayout(true));
window.addEventListener('scroll', () => queueTourLayout(), {capture:true,passive:true});
document.addEventListener('animationend', event => {
  if (event.target.matches?.('.view.active')) queueTourLayout();
});
new ResizeObserver(() => queueTourLayout()).observe(tourDialog);
tourDialog.addEventListener('close', () => {
  if (tourLayoutFrame) cancelAnimationFrame(tourLayoutFrame);
  tourLayoutFrame = 0;
  tourMeasure = '';
  tourScrollRequested = false;
});
function renderTour() {
  const steps = tourSteps(), step = tourEntry();
  $('#tour-feature-toggle').textContent = tourCatalogOpen ? 'Back to tour' : 'All features';
  $('#tour-feature-toggle').setAttribute('aria-expanded',String(tourCatalogOpen));
  tourCatalog.hidden = !tourCatalogOpen;
  $('#tour-meter').hidden = tourCatalogOpen || Boolean(tourFeature);
  $('#tour-count').textContent = tourCatalogOpen ? 'Feature guide' : tourFeature ? 'Feature guide' : `Step ${tourStep + 1} of ${steps.length}`;
  $('#tour-skip').textContent = tourCatalogOpen || tourFeature ? 'Close guide' : 'Skip tour';
  if (tourCatalogOpen) {
    $('#tour-title').textContent = 'What would you like to learn?';
    $('#tour-copy').textContent = 'Choose a feature to see what it does and where to find it.';
    tourCatalog.replaceChildren(...tourFeatures.flatMap((entry,index) => {
      if (!canUseTourFeature(entry)) return [];
      const button=document.createElement('button');
      button.type='button'; button.dataset.tourFeature=String(index); button.textContent=entry.title;
      return [button];
    }));
    $('#tour-open').hidden = $('#tour-next').hidden = $('#tour-back').hidden = true;
    return;
  }
  $('#tour-fill').style.width = `${(tourStep + 1) * 100 / steps.length}%`;
  $('#tour-title').textContent = step.title;
  $('#tour-copy').textContent = step.copy;
  const canCreate = tourFirstCreate();
  const open = $('#tour-open');
  open.hidden = !canCreate && !(tourCanNavigate() || (tourFeature && !projectViews.includes(tourFeature.view)));
  open.textContent = canCreate ? 'Create a project now' : tourFeature ? 'Open feature' : 'Try this step';
  $('#tour-back').hidden = tourStep === 0 || Boolean(tourFeature);
  $('#tour-next').hidden = canCreate || Boolean(tourFeature);
  $('#tour-next').textContent = tourStep === steps.length - 1 ? 'Done' : 'Next';
}
function navigateTourStep() {
  const step = tourEntry();
  if (tourCanNavigate() || (tourFeature && !projectViews.includes(step.view))) {
    navigate(step.view);
    if (step.pane) setBriefPane(step.pane);
  } else if (!projects.length) navigate('overview');
  // Override navigate()'s smooth scroll while the guide is positioning its target.
  window.scrollTo({top:0,behavior:'instant'});
}
function openTour(step = 0) {
  if (!user || tourDialog.open || $('#app-shell').hidden) return;
  clearTourPause();
  tourRole = current?.role || 'owner';
  tourStep = Math.min(step, tourSteps().length - 1);
  tourFeature = null; tourCatalogOpen = false;
  navigateTourStep();
  renderTour();
  tourDialog.showModal();
  queueTourLayout(true);
  $('#tour-title').focus({preventScroll:true});
}
function markTourSeen() { if (user) localStorage.setItem(tourSeenKey(tourRole), '1'); }
function maybeOpenTour(joined = false) {
  if (!user || tourDialog.open || tourPaused || $('#app-shell').hidden) return;
  const role = current?.role || 'owner';
  if (localStorage.getItem(tourSeenKey(role))) return;
  if (!projects.length && activeView === 'overview' && !new URLSearchParams(location.search).has('invite')) {
    openTour();
  } else if ((joined && role === 'member') || (role === 'teacher' && activeView === 'teacher') ||
    (role === 'member' && activeView === 'people')) {
    openTour();
  }
}
function moveTour(step) {
  tourStep = step;
  navigateTourStep();
  renderTour();
  queueTourLayout(true);
  $('#tour-title').focus({preventScroll:true});
}
document.querySelectorAll('[data-start-tour]').forEach(button => button.addEventListener('click', () => openTour()));
$('#tour-skip').addEventListener('click', () => { markTourSeen(); clearTourPause(); tourDialog.close(); });
tourDialog.addEventListener('cancel', () => { markTourSeen(); clearTourPause(); });
tourDialog.addEventListener('close', () => { tourDialog.classList.remove('has-spotlight'); $('.tour-spotlight').hidden = true; });
$('#tour-back').addEventListener('click', () => { if (tourStep > 0) moveTour(tourStep - 1); });
$('#tour-next').addEventListener('click', () => {
  if (tourStep === tourSteps().length - 1) { markTourSeen(); clearTourPause(); tourDialog.close(); }
  else moveTour(tourStep + 1);
});
$('#tour-feature-toggle').addEventListener('click', () => {
  if (tourCatalogOpen) {
    tourCatalogOpen = false;
    navigateTourStep();
  } else {
    tourFeature = null; tourCatalogOpen = true;
  }
  renderTour(); queueTourLayout(true);
  $('#tour-title').focus({preventScroll:true});
});
tourCatalog.addEventListener('click', event => {
  const button=event.target.closest('[data-tour-feature]');
  const entry=button && tourFeatures[Number(button.dataset.tourFeature)];
  if (!entry || !canUseTourFeature(entry)) return;
  tourFeature=entry; tourCatalogOpen=false;
  navigateTourStep(); renderTour(); queueTourLayout(true);
  $('#tour-title').focus({preventScroll:true});
});
$('#tour-open').addEventListener('click', () => {
  if (tourFeature) {
    const target=visibleTourTarget();
    tourDialog.close(); target?.focus({preventScroll:true});
  } else if (tourFirstCreate()) {
    tourAfterCreate = true;
    tourDialog.close();
    $('#project-dialog').showModal();
  } else if (tourCanNavigate()) {
    const target = visibleTourTarget();
    tourPaused = {step:tourStep,projectId:currentId};
    tourDialog.close();
    target?.focus({preventScroll:true});
    $('#tour-resume').hidden = false;
  }
});
$('#tour-resume').addEventListener('click', () => {
  const step = tourPaused && tourPaused.projectId === currentId ? tourPaused.step : 0;
  openTour(step);
});
$('#project-dialog').addEventListener('close', () => {
  if (!tourAfterCreate) return;
  tourAfterCreate = false;
  if (current && activeView === 'brief' && tourCanNavigate()) openTour(1);
  else if (user && !projects.length && activeView === 'overview') openTour();
});
$('#welcome-create').addEventListener('click', () => $('#project-dialog').showModal());
$('#welcome-join-form').addEventListener('submit', (event) => { event.preventDefault(); handle(async () => {
  const input = $('#welcome-invite');
  const raw = input.value.trim();
  let code = raw;
  try { const url = new URL(raw); code = url.searchParams.get('invite') || ''; } catch (_) { /* A short invite code was entered. */ }
  if (!code || !/^[\w-]{4,128}$/.test(code)) { input.setCustomValidity('Paste a valid Threadline invitation link or code.'); input.reportValidity(); return; }
  input.setCustomValidity('');
  const joined = await api(`/join/${encodeURIComponent(code)}`, {method:'POST'});
  input.value = '';
  await loadProjects(joined.project_id);
  navigate('people');
  toast('You joined the project.');
}); });
$('#welcome-invite').addEventListener('input', () => $('#welcome-invite').setCustomValidity(''));
$('#assistant-toggle').addEventListener('click', () => { $('.sidebar').classList.remove('open'); $('#menu-toggle').setAttribute('aria-expanded','false'); const panel = $('#assistant-panel'); panel.hidden = !panel.hidden; $('#assistant-toggle').setAttribute('aria-expanded', String(!panel.hidden)); if (!panel.hidden && current) $('#assistant-question').focus(); });
$('#assistant-close').addEventListener('click', () => { $('#assistant-panel').hidden = true; $('#assistant-toggle').setAttribute('aria-expanded', 'false'); $('#assistant-toggle').focus(); });
$('#assistant-form').addEventListener('submit', (event) => { event.preventDefault(); askAssistant($('#assistant-question').value); });
$('#assistant-suggestions').addEventListener('click', (event) => { const button = event.target.closest('[data-assistant-question]'); if (button && !button.disabled) askAssistant(button.dataset.assistantQuestion); });
$('#assistant-messages').addEventListener('click', (event) => { const link = event.target.closest('[data-assistant-ref-type]'); if (link) openAssistantReference(link.dataset.assistantRefType, Number(link.dataset.assistantRefId)); });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !$('#assistant-panel').hidden) { $('#assistant-panel').hidden = true; $('#assistant-toggle').setAttribute('aria-expanded', 'false'); $('#assistant-toggle').focus(); } });
$('#menu-toggle').addEventListener('click', () => { const expanded = $('.sidebar').classList.toggle('open'); $('#menu-toggle').setAttribute('aria-expanded',String(expanded)); if (expanded) $('.sidebar .nav-item[aria-current=page]:not([hidden])')?.focus(); });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && $('.sidebar').classList.contains('open') && !document.querySelector('dialog[open]')) { $('.sidebar').classList.remove('open'); $('#menu-toggle').setAttribute('aria-expanded','false'); $('#menu-toggle').focus(); } });
document.addEventListener('pointerdown', (event) => { if ($('.sidebar').classList.contains('open') && !event.target.closest('.sidebar,#menu-toggle')) { $('.sidebar').classList.remove('open'); $('#menu-toggle').setAttribute('aria-expanded','false'); } });
$('#new-project-button').addEventListener('click', () => $('#project-dialog').showModal());
$('#project-library-create').addEventListener('click', () => $('#project-dialog').showModal());
$('#project-people-invite').addEventListener('click', openPeopleInvite);
document.querySelectorAll('[data-people-filter]').forEach((button) => button.addEventListener('click', () => {
  peopleFilter = button.dataset.peopleFilter;
  renderProjectPeople();
}));
$('#people-teacher-sharing').addEventListener('click', () => $('#open-teacher-share').click());
$('#people-copy-link').addEventListener('click', async () => {
  const input = $('#people-invite-url'), status = $('#people-invite-status');
  if (!input.value) return;
  try { await navigator.clipboard.writeText(input.value); status.textContent = 'Link copied.'; }
  catch { input.focus(); input.select(); status.textContent = 'Link selected. Copy it from the field.'; }
});
function activePeopleInvite() {
  const dialog = $('#people-invite-dialog');
  return dialog.open && Number(dialog.dataset.project) === currentId && canEdit();
}
$('#people-reset-link').addEventListener('click', () => handle(async () => {
  if (!activePeopleInvite() || current.role !== 'owner' || !confirm('Reset this link? The old invitation will stop working.')) return;
  const button = $('#people-reset-link'), id = currentId;
  button.disabled = true;
  try {
    const result = await api('/projects/' + id + '/rotate-invite',{method:'POST'});
    if (id === currentId && activePeopleInvite()) {
      $('#people-invite-url').value = projectInviteUrl(result.invite_code);
      $('#people-invite-status').textContent = 'New link ready. The old link no longer works.';
    }
    if (id === currentId) await loadCurrent();
  } finally { button.disabled = false; }
}));
$('#people-teacher-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!activePeopleInvite() || current.role !== 'owner') return;
  const form = event.currentTarget, id = currentId;
  const submit = form.querySelector('[type="submit"]'), status = $('#people-invite-status');
  submit.disabled = true;
  status.textContent = '';
  void (async () => {
    try {
      await api('/projects/' + id + '/teacher-invite',{method:'POST',body:json({email:form.elements.email.value.trim()})});
      if (id !== currentId) return;
      form.reset();
      status.textContent = 'Teacher added. Use Teacher sharing to publish progress.';
      peopleFilter = 'teacher';
      await loadCurrent();
      renderProjectPeople();
    } catch (error) {
      if (id === currentId) status.textContent = error.message;
    } finally { submit.disabled = false; }
  })();
});
$('#workspace-empty').addEventListener('click', () => $('#project-dialog').showModal());
$('#workspace-create').addEventListener('click', () => $('#project-dialog').showModal());
$('#hero-open').addEventListener('click', () => $('#project-dialog').showModal());
function openTaskForm(requirementId) {
  if (!canEdit() || !requireProject()) return;
  const form = $('#task-form');
  if ($('#save-task-form').disabled) return;
  form.reset();
  const requirement = (current?.requirements || []).find(r => r.id === requirementId && r.active && r.confirmed && !r.submission_logistics);
  if (requirementId && !requirement) return;
  const quick = Boolean(requirement);
  form.dataset.quick = quick ? '1' : '0';
  $('#task-dialog-title').textContent = quick ? 'Assign task' : 'Add task';
  $('#quick-assignment-title').textContent = quick ? requirement.text : '';
  $('#quick-assignment-title').hidden = !quick;
  $('#save-task-form').textContent = quick ? 'Assign task' : 'Add task';
  $('#task-form-error').hidden = true;
  form.querySelectorAll('[data-task-full]').forEach(group => { group.hidden = quick; });
  if (requirement) {
    form.elements.title.value = requirement.text.slice(0, 200);
    const input = form.querySelector(`input[name="requirement_ids"][value="${requirement.id}"]`);
    if (input) input.checked = true;
  }
  if ((current?.members || []).filter(m => m.role !== 'teacher').length === 1) $('#task-owner').value = String(user.id);
  refreshScheduleFields(form);
  $('#task-dialog').showModal();
}
$('#new-task-button').addEventListener('click', () => openTaskForm());
function installProjectColour(select, index) {
  const label = select.parentElement;
  const picker = document.createElement('div');
  picker.className = 'project-colour-picker';
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'project-colour-trigger';
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-controls', 'project-colours-' + index);
  trigger.innerHTML = '<i class="project-colour-chip" aria-hidden="true"></i><span></span><i class="project-colour-chevron" aria-hidden="true"></i>';
  const list = document.createElement('div');
  list.id = 'project-colours-' + index;
  list.className = 'project-colour-options';
  list.setAttribute('role','listbox');
  list.setAttribute('aria-label','Project colour');
  list.hidden = true;
  const options = [...select.options].map(option => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'option');
    button.tabIndex = -1;
    button.dataset.projectColour = option.value;
    button.innerHTML = '<i class="project-colour-chip" aria-hidden="true"></i><span></span><i class="project-colour-tick" aria-hidden="true">&#10003;</i>';
    button.querySelector('span').textContent = option.text;
    button.addEventListener('click', () => {
      select.value = option.value;
      select.dispatchEvent(new Event('change',{bubbles:true}));
      close(true);
    });
    list.append(button);
    return button;
  });
  function refresh() {
    const label = select.selectedOptions[0]?.text || 'Automatic';
    trigger.dataset.projectColour = select.value;
    trigger.querySelector('span').textContent = label;
    trigger.setAttribute('aria-label', 'Project colour: ' + label);
    options.forEach(button => button.setAttribute('aria-selected', String(button.dataset.projectColour === select.value)));
  }
  function close(focus = false) {
    list.hidden = true;
    trigger.setAttribute('aria-expanded','false');
    if (focus) trigger.focus();
  }
  function open() {
    refresh();
    list.hidden = false;
    trigger.setAttribute('aria-expanded','true');
    (options[select.selectedIndex] || options[0]).focus();
  }
  trigger.addEventListener('click', () => list.hidden ? open() : close());
  trigger.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); open(); }
  });
  picker.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !list.hidden) { event.preventDefault(); event.stopPropagation(); close(true); }
    if (list.hidden) return;
    const selected = options.indexOf(document.activeElement);
    const next = ({ArrowDown: (selected+1)%options.length, ArrowUp: (selected+options.length-1)%options.length,
      Home: 0, End: options.length-1})[event.key];
    if (next !== undefined) { event.preventDefault(); options[next].focus(); }
  });
  picker.addEventListener('focusout', event => { if (event.relatedTarget && !picker.contains(event.relatedTarget)) close(); });
  document.addEventListener('pointerdown', event => { if (!picker.contains(event.target)) close(); });
  select.addEventListener('change', refresh);
  select.form.addEventListener('reset', () => queueMicrotask(refresh));
  select.closest('dialog').addEventListener('close', () => close());
  picker.append(trigger,list);
  label.insertAdjacentElement('afterend',picker);
  label.insertAdjacentElement('beforebegin',select);
  select.hidden = true;
  label.classList.add('project-colour-caption');
  refresh();
}
document.querySelectorAll('[data-colour-select]').forEach(installProjectColour);
$('#project-form').elements.timezone.value = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
let projectCreateBusy = false;
$('#project-dialog').addEventListener('cancel', event => { if (projectCreateBusy) event.preventDefault(); });
$('#project-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (projectCreateBusy) return;
  const form = event.currentTarget;
  if (!checkTrimmedField(form.elements.name, 'Project name', 2, 120) ||
      !checkTrimmedField(form.elements.course, 'Course', 0, 100) || !checkScheduleField(form.elements.deadline)) return;
  const data = new FormData(form);
  const button = form.querySelector('[type="submit"]'), status = $('#project-create-status');
  const closeButtons = [...form.querySelectorAll('[data-close]')];
  projectCreateBusy = true;
  button.disabled = true;
  closeButtons.forEach(control => control.disabled = true);
  button.textContent = 'Creating…';
  status.hidden = false;
  status.textContent = 'Saving your project…';
  let result;
  try {
    result = await api('/projects',{method:'POST',body:json({name:data.get('name').trim(),course:data.get('course').trim(),deadline:data.get('deadline'),timezone:data.get('timezone'),color:data.get('color')})});
    status.textContent = 'Project saved. Opening it…';
    const [nextProjects, nextProject] = await Promise.all([api('/projects'), api('/projects/' + result.id)]);
    projects = nextProjects;
    current = nextProject;
    currentId = result.id;
    lastProjectRead = Date.now();
    localStorage.setItem('threadline-project-' + user.id, String(currentId));
    renderAll();
    navigate('brief');
    toast('Project created. Add the assignment brief, then invite your team.');
  } catch(error) {
    if (result) {
      navigate('projects');
      toast('Project created. Reload Projects to open it; no need to create it again.');
    } else {
      status.textContent = error.message;
    }
  } finally {
    if (result) {
      $('#project-dialog').close();
      form.reset();
      form.elements.timezone.value = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      status.hidden = true;
    }
    projectCreateBusy = false;
    button.disabled = false;
    closeButtons.forEach(control => control.disabled = false);
    button.textContent = 'Create project';
  }
});
$('#task-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!canEdit() || !currentId || $('#save-task-form').disabled) return;
  if (!checkScheduleField(event.currentTarget.elements.due)) return;
  const form = event.currentTarget, data = new FormData(form), projectId = currentId;
  const quick = form.dataset.quick === '1', submit = $('#save-task-form'), notice = $('#task-form-error');
  const reqs = data.getAll('requirement_ids').map(Number);
  if (!quick && (!checkTrimmedField(form.elements.title, 'Task title', 2, 200) ||
      !checkTrimmedField(form.elements.blocker_note, 'Blocker note', 0, 1000))) return;
  if (reqs.length > 30 || data.getAll('participant_ids').length > 20) {
    notice.textContent = 'Choose up to 30 requirements and 20 participants.'; notice.hidden = false; return;
  }
  if (quick && (!reqs.length || !data.get('owner_id'))) {
    notice.textContent = 'Choose a task owner.'; notice.hidden = false; return;
  }
  if (!quick && current?.requirements?.some(r => r.active && r.confirmed) && !reqs.length &&
      !confirm('This task is not linked to a brief requirement. Add it anyway?')) return;
  const controls = [...form.querySelectorAll('[data-close]')];
  controls.forEach(button => { button.disabled = true; });
  submit.disabled = true;
  notice.hidden = true;
  try {
    await api(`/projects/${projectId}/tasks`,{method:'POST',body:json({title:data.get('title').trim(),owner_id:data.get('owner_id') ? Number(data.get('owner_id')) : null,participant_ids:data.getAll('participant_ids').map(Number),requirement_ids:reqs,due:data.get('due'),blocker_note:data.get('blocker_note') || '',teacher_visible:data.has('teacher_visible')})});
    if (projectId !== currentId) return;
    $('#task-dialog').close();
    form.reset();
    toast('Task saved to Team progress.');
    await loadCurrent().catch(() => {});
  } catch(error) {
    if (projectId !== currentId || !$('#task-dialog').open) return;
    notice.textContent = error.message; notice.hidden = false;
  } finally { submit.disabled = false; controls.forEach(button => { button.disabled = false; }); }
});
$('#task-dialog').addEventListener('cancel', event => { if ($('#save-task-form').disabled) event.preventDefault(); });
$('#save-brief').addEventListener('click', () => handle(() => saveSource('brief')));
$('#save-announcement').addEventListener('click', () => handle(() => saveSource('announcement')));
$('#save-report').addEventListener('click', () => handle(() => saveSource('report')));
async function suggestBriefRequirements(projectId, sourceId) {
  const result = await api(`/projects/${projectId}/requirements/suggest?source_id=${encodeURIComponent(sourceId)}`,{method:'POST'});
  const logistics = result.skipped_logistics ? ' Submission dates belong in Manage project, not the report checklist.' : '';
  const needsReview = Number(result.needs_review) || 0;
  const saved = Number(result.added) + needsReview;
  return saved ? [needsReview ? needsReview + (needsReview === 1 ? ' item needs' : ' items need') + ' a manual source check.' : '', logistics.trim()].filter(Boolean).join(' ') :
    'No new suggestions. Review the checklist or add an item.' + logistics;
}
$('#jump-to-brief-preview').addEventListener('click', () => {
  navigate('brief');
  setBriefPane('original');
  const preview = $('#brief-preview');
  preview.focus({preventScroll:true});
  preview.scrollIntoView({block:'start',behavior:'smooth'});
});
$('#extract-requirements').addEventListener('click', () => {
  const sourceId = $('#extract-source').value;
  if (!requireProject() || !sourceId || !canEdit()) return;
  runAIAction('extract', (projectId) => suggestBriefRequirements(projectId, sourceId));
});
document.addEventListener('submit', (event) => {
  const form = event.target.closest('.requirement-inline-edit');
  if (!form) return;
  event.preventDefault();
  const projectId = currentId, id = Number(form.dataset.requirementId);
  const field = form.querySelector('textarea'), button = form.querySelector('[type="submit"]');
  const cancel = form.querySelector('[data-cancel-requirement-edit]');
  if (!canEdit() || button.disabled || !checkTrimmedField(field, 'Requirement', 2, 1000)) return;
  const value = field.value.trim();
  button.disabled = cancel.disabled = true;
  handle(async () => {
    try {
      await api(`/projects/${projectId}/requirements/${id}`,{method:'PATCH',body:json({text:value})});
      if (projectId === currentId) await loadCurrent();
    } finally { button.disabled = cancel.disabled = false; }
  });
});
function closeRequirementRow(restoreFocus = false) {
  const row = $('#requirement-add-row');
  row.hidden = true;
  row.reset();
  $('#requirement-add-error').textContent = '';
  $('#open-requirement-row').setAttribute('aria-expanded','false');
  if (restoreFocus) $('#open-requirement-row').focus();
}
$('#open-requirement-row').addEventListener('click', () => {
  if (!canEdit()) return;
  const row = $('#requirement-add-row');
  if (row.hidden) {
    renderBrief();
    row.hidden = false;
    $('#open-requirement-row').setAttribute('aria-expanded','true');
  }
  $('#new-requirement').focus();
});
$('#cancel-requirement-row').addEventListener('click', () => closeRequirementRow(true));
$('#requirement-add-row').addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('#add-requirement').disabled) { event.stopPropagation(); closeRequirementRow(true); }
});
$('#requirement-add-row').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = $('#new-requirement'), save = $('#add-requirement'), cancel = $('#cancel-requirement-row'), error = $('#requirement-add-error');
  if (!canEdit() || save.disabled) return;
  const value = input.value.trim();
  if (!value) { error.textContent = 'Enter a requirement first.'; input.focus(); return; }
  const projectId = currentId;
  save.disabled = cancel.disabled = true;
  error.textContent = '';
  try {
    await api(`/projects/${projectId}/requirements`,{method:'POST',body:json({text:value})});
    if (projectId !== currentId) return;
    closeRequirementRow(activeView === 'brief');
    await loadCurrent();
  } catch (failure) {
    if (projectId === currentId) {
      if ($('#requirement-add-row').hidden) toast(failure.message);
      else error.textContent = failure.message;
    }
  } finally { save.disabled = cancel.disabled = false; }
});
$('#run-check').addEventListener('click', () => {
  if (!requireProject() || !canEdit()) return;
  if (pendingRequirementSaves.size) return toast('Wait for the checklist changes to finish saving.');
  if (readDraft('report') || $('#report-file').files.length) return toast('Save the current report draft or file before checking.');
  const report = latestSource('report'), inputHash = current.final_input_hash;
  if (!report || !inputHash) return toast('Save a readable report and confirm the requirements before checking.');
  runAIAction('final', async (projectId) => {
    const body = new FormData(); body.append('kind','final'); body.append('expected_source_id',String(report.id)); body.append('expected_input_hash',inputHash);
    await api(`/projects/${projectId}/checks`,{method:'POST',body});
    return `Check finished for report #${report.id}. Review its evidence and materials.`;
  });
});
async function markSubmission(status) { if (!requireProject()) return; if (status === 'Ready' && (readDraft('report') || $('#report-file').files.length)) return toast('Save the current report first.'); if (status === 'Submitted') { refreshHandInMax(); if (!$('#submission-when').reportValidity()) return; } await api(`/projects/${currentId}/submission`,{method:'POST',body:json({status,submitted_by:$('#submission-by').value.trim(),submitted_where:$('#submission-where').value.trim(),receipt_ref:$('#submission-receipt').value.trim(),submitted_at:$('#submission-when').value ? new Date($('#submission-when').value).toISOString() : '',edition_id:Number($('#submission-edition').value) || null})}); if (status === 'Submitted') { $('#submission-by').value = ''; $('#submission-where').value = ''; $('#submission-receipt').value = ''; $('#submission-when').value = ''; $('#submission-edition').value = ''; } await loadCurrent(); toast(status === 'Submitted' ? 'Actual hand-in recorded with its report version.' : 'Project marked ready for submission.'); }
$('#mark-ready').addEventListener('click', () => handle(() => markSubmission('Ready')));
$('#mark-submitted').addEventListener('click', () => handle(() => markSubmission('Submitted')));
['#submission-by','#submission-where'].forEach((selector) => $(selector).addEventListener('input', () => renderSubmission(current?.checks?.find((check) => check.kind === 'final'), latestSource('report'))));
$('#download-source').addEventListener('click', () => handle(async () => { const id = Number($('#download-source').dataset.sourceId), source = current?.sources?.find((item) => item.id === id); if (!source?.has_original) return; const response = await fetch(`/api/projects/${currentId}/sources/${id}/file`, {credentials:'same-origin'}); if (!response.ok) throw new Error('Could not download the original file.'); const url = URL.createObjectURL(await response.blob()); const link = document.createElement('a'); link.href = url; link.download = source.filename || `source-${id}`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }));
$('#copy-invite').addEventListener('click', () => handle(async () => { if (!requireProject()) return; const url = `${location.origin}${location.pathname}?invite=${encodeURIComponent(current.invite_code)}`; await navigator.clipboard.writeText(url); toast('Invitation link copied.'); }));
for (const [selector,audience] of [['#export-backup','team'],['#export-shared','shared']]) {
  $(selector).addEventListener('click', () => handle(async () => {
    if (!requireProject() || current.role === 'teacher') return;
    const response = await fetch(`/api/projects/${currentId}/export?audience=${audience}`, {credentials:'same-origin'});
    if (!response.ok) throw new Error('This export is not available.');
    const url = URL.createObjectURL(await response.blob()); const a = document.createElement('a'); a.href=url; a.download=`threadline-${currentId}-${audience}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url),1000);
  }));
}
$('#archive-project').addEventListener('click', () => handle(async () => {
  if (current?.role !== 'owner') return;
  const enabled = !current.archived_at;
  if (enabled && !confirm('Archive this project? Team edits will be disabled and reminders will pause.')) return;
  await api(`/projects/${currentId}/archive`,{method:'POST',body:json({enabled})});
  await loadCurrent(); toast(enabled ? 'Project archived.' : 'Project reopened.');
}));
$('#lock-edition').addEventListener('click', () => handle(async () => {
  const report = latestSource('report'), button = $('#lock-edition');
  if (!report || !canEdit() || readDraft('report') || $('#report-file').files.length) return;
  button.disabled = true;
  try {
    const edition = await api(`/projects/${currentId}/editions`,{method:'POST',body:json({expected_source_id:report.id})});
    await loadCurrent(); toast(`Package #${edition.id} locked. Download it from the list.`);
  } finally { renderCheck(); }
}));
$('#invite-teacher').addEventListener('click', () => {
  if (current?.role !== 'owner') return;
  openPeopleInvite();
  if ($('#people-invite-dialog').open) $('#people-teacher-email').focus();
});
function renderManageMembers() { $('#manage-members').innerHTML = (current?.members || []).map((m) => `<div class="resource-item"><span>${escapeHtml(m.name)} · ${escapeHtml(m.role)}</span>${m.role !== 'owner' ? `<button type="button" class="subtle-button" data-remove-member="${m.id}">Remove</button>` : ''}</div>`).join(''); $('#transfer-owner').innerHTML = '<option value="">Choose team member</option>' + (current?.members || []).filter((m) => m.role === 'member').map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join(''); }
$('#manage-project').addEventListener('click', () => { if (current?.role !== 'owner') return; const form = $('#manage-form'); form.elements.name.value = current.name; form.elements.course.value = current.course || ''; form.elements.deadline.value = current.deadline || ''; form.elements.color.value = current.color || 'auto'; form.elements.color.dispatchEvent(new Event('change')); form.elements.timezone.value = current.timezone || 'UTC'; form.elements.deadline.dataset.original = current.deadline || ''; refreshScheduleFields(form); renderManageMembers(); form.querySelector('[type="submit"]').disabled = !!current.archived_at; $('#manage-dialog').showModal(); });
$('#manage-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget, projectId = currentId, save = form.querySelector('[type="submit"]');
  if (save.disabled || !checkTrimmedField(form.elements.name, 'Project name', 2, 120) ||
      !checkTrimmedField(form.elements.course, 'Course', 0, 100) ||
      !checkScheduleField(form.elements.deadline, form.elements.deadline.dataset.original)) return;
  const data = new FormData(form);
  save.disabled = true;
  handle(async () => {
    try {
      await api(`/projects/${projectId}`,{method:'PATCH',body:json({name:data.get('name').trim(),course:data.get('course').trim(),deadline:data.get('deadline'),timezone:data.get('timezone'),color:data.get('color')})});
      if (projectId === currentId) { await loadProjects(projectId); $('#manage-dialog').close(); toast('Project details saved.'); }
    } finally { save.disabled = false; }
  });
});
$('#rotate-invite').addEventListener('click', () => handle(async () => { if (!confirm('Reset the invite link? The old link will stop working.')) return; await api(`/projects/${currentId}/rotate-invite`,{method:'POST'}); await loadCurrent(); toast('Invite link reset. Copy the new link from the overview.'); }));
$('#transfer-owner-button').addEventListener('click', () => handle(async () => { const id = Number($('#transfer-owner').value); if (!id) return toast('Choose a team member first.'); const name = current.members.find((m) => m.id === id)?.name; if (!confirm(`Transfer project ownership to ${name}?`)) return; await api(`/projects/${currentId}/owner`,{method:'POST',body:json({user_id:id})}); $('#manage-dialog').close(); await loadCurrent(); toast(`Ownership transferred to ${name}.`); }));
$('#leave-project').addEventListener('click', () => handle(async () => { if (!requireProject()) return; if (current.role === 'owner') return toast('Transfer ownership to a team member before leaving.'); if (!confirm(`Leave ${current.name}? Your assigned tasks will become unassigned.`)) return; await api(`/projects/${currentId}/leave`,{method:'POST'}); await loadProjects(); navigate('overview'); toast('You left the project.'); }));
$('#task-search').addEventListener('input', renderTasks);
$('#workspace-task-project').addEventListener('change', renderWorkspaceTasks);
async function start() {
  void (async () => { try { const health = await api('/health'); googleAvailable = !!health.google_login_configured; microsoftAvailable = !!health.microsoft_login_configured; ilmuAvailable = !!health.ilmu_configured; $('#microsoft-login').hidden = !microsoftAvailable; $('#google-login').setAttribute('aria-disabled', String(!googleAvailable)); $('#google-login-note').hidden = googleAvailable; $('#ai-status').textContent = health.ilmu_configured ? '✦ ILMUcode connected' : '✦ ILMUcode setup needed'; if (user) renderProfile(); } catch { googleAvailable = false; ilmuAvailable = false; } })();
  const params = new URLSearchParams(location.search);
  const authMessage = () => {
    const error = params.get('auth_error');
    if (error === 'microsoft_link_required') return 'Sign in to Threadline first, then connect Microsoft in My profile.';
    if (error === 'microsoft_link_conflict') return 'That Microsoft account cannot be linked here. Check which account you selected.';
    if (error === 'microsoft_failed') return 'Microsoft sign-in could not be verified. Please try again.';
    if (error === 'microsoft_cancelled') return 'Microsoft sign-in did not finish. Your school may require admin approval.';
    return params.get('auth_error') === 'google_link_required' ? 'This email already has a Threadline account. Sign in with its password, then choose Connect Google in your profile.' : params.get('auth_error') === 'google_failed' ? 'Google sign-in could not be verified. Please try again.' : 'Google sign-in was cancelled. Please try again.';
  };
  try { await enterWorkspace(); if (params.has('google_linked') || params.has('microsoft_linked') || params.has('auth_error')) { toast(params.has('auth_error') ? authMessage() : 'Account connected. You can use it to sign in next time.'); history.replaceState(null, '', location.pathname); } }
  catch (error) {
    if (error.status === 401) {
      setStartupMessage('');
      showAuth();
      if (params.has('auth_error')) { $('#auth-error').textContent = authMessage(); params.delete('auth_error'); history.replaceState(null, '', location.pathname + (params.size ? '?' + params : '')); }
    } else setStartupMessage('Could not load your workspace. Try again.', true);
  }
}

async function enterWorkspace(fromLogin = false) {
  setStartupMessage('Loading your projects…');
  $('#app-shell').hidden = true;
  $('#auth-screen').hidden = true;
  activeView = 'overview';
  try {
    const workspace = await api('/projects?workspace=true');
    // When a rolling deploy serves an older backend, its list is still usable.
    user = Array.isArray(workspace) ? await api('/auth/me') : workspace.user;
    const list = Array.isArray(workspace) ? workspace : workspace.projects;
    const params = new URLSearchParams(location.search);
    const savedView = fromLogin ? 'overview' : sessionStorage.getItem('threadline-view-' + user.id);
    const view = params.get('view') === 'api-settings' ? 'api-settings' : params.has('google_linked') || params.has('microsoft_linked') ? 'profile' : savedView;
    const joined = await loadProjects(undefined, {list, deferDetail: !projectViews.includes(view)});
    navigate(joined ? 'people' : current && projectViews.includes(view) ? view : ['overview','projects','profile','api-settings','workspace-tasks','calendar'].includes(view) ? view : 'overview');
    showApp();
    setStartupMessage('');
    if (!params.has('auth_error') && !params.has('google_linked') && !params.has('microsoft_linked')) maybeOpenTour(joined);
  } catch (error) {
    if (fromLogin) {
      if (error.status === 401) { setStartupMessage(''); showAuth(authMode); }
      else setStartupMessage('Could not load your workspace. Try again.', true);
    }
    throw error;
  }
}
$('#startup-retry').addEventListener('click', () => location.reload());

function renderTeacherRows(data, tasksEl, linksEl, empty) {
  tasksEl.innerHTML = (data?.tasks || []).map((entry) => `<div class="resource-item"><span><strong>${escapeHtml(entry.title)}</strong><small>${escapeHtml(entry.status)} · ${escapeHtml(entry.owner_name || 'Unassigned')} · ${escapeHtml(formatDate(entry.due))}</small></span></div>`).join('') || `<p class="field-help">${escapeHtml(empty)}</p>`;
  linksEl.innerHTML = (data?.resources || []).map((entry) => `<div class="resource-item"><a href="${escapeHtml(entry.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(entry.name)}</a></div>`).join('') || '<p class="field-help">No shared links.</p>';
}
function renderTeacherView() {
  $('#teacher-project-title').textContent = current?.role === 'teacher' ? current.name : 'Shared project';
  const stamp = current?.role === 'teacher' ? current.teacher_shared_at : null;
  $('#teacher-project-meta').textContent = stamp ? `Read-only snapshot · ${new Date(stamp * 1000).toLocaleString('en-MY')}` : 'No snapshot is currently shared.';
  renderTeacherRows(current?.role === 'teacher' && stamp ? current : null, $('#teacher-tasks'), $('#teacher-links'), 'No shared progress.');
}
let teacherPreview;
async function prepareTeacherShare() {
  const projectId = currentId;
  const data = await api(`/projects/${projectId}/teacher-share`);
  if (projectId !== currentId || current?.role !== 'owner') return;
  teacherPreview = {projectId,data};
  $('#teacher-share-status').textContent = data.teacher_shared_at ? `Last published ${new Date(data.teacher_shared_at * 1000).toLocaleString('en-MY')}` : 'Not shared.';
  const shell = $('#teacher-share-preview'); shell.innerHTML = '<h3>Progress</h3><div class="preview-tasks"></div><h3>Links</h3><div class="preview-links"></div>';
  renderTeacherRows(data, shell.querySelector('.preview-tasks'), shell.querySelector('.preview-links'), 'No tasks selected.');
  $('#revoke-teacher-share').disabled = !data.teacher_shared_at;
  $('#publish-teacher-share').disabled = !!current.archived_at || !(data.tasks.length || data.resources.length);
  if (!$('#teacher-share-dialog').open) $('#teacher-share-dialog').showModal();
}
$('#open-teacher-share').addEventListener('click', () => handle(prepareTeacherShare));
for (const [id, enabled] of [['#publish-teacher-share', true], ['#revoke-teacher-share', false]]) {
  $(id).addEventListener('click', () => handle(async () => {
    if (currentId !== teacherPreview?.projectId || current?.role !== 'owner') return;
    const preview = teacherPreview, button = $(id);
    button.disabled = true;
    try {
      const fresh = await api(`/projects/${currentId}/teacher-share`);
      if (enabled && JSON.stringify([fresh.tasks,fresh.resources]) !== JSON.stringify([preview.data.tasks,preview.data.resources])) {
        await prepareTeacherShare(); return toast('The team changed the selection. Review the updated preview before publishing.');
      }
      await api(`/projects/${currentId}/teacher-share`, {method:'POST',body:json({enabled,expected_snapshot_hash:preview.data.snapshot_hash})});
      $('#teacher-share-dialog').close(); await loadCurrent();
      toast(enabled ? 'Teacher snapshot published.' : 'Teacher snapshot revoked.');
    } finally { button.disabled = false; }
  }));
}
$('#review-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget, data = new FormData(form);
  handle(async () => {
    if (Number(form.dataset.projectId) !== currentId || !canEdit()) return;
    await api(`/projects/${currentId}/checks/${form.dataset.checkId}/reviews/${form.dataset.requirementId}`, {method:'POST',body:json({decision:data.get('decision'),note:data.get('note').trim()})});
    $('#review-dialog').close(); await loadCurrent(); toast('Human review recorded.');
  });
});
let sourceReadSequence = 0;
async function openSourceHistory(source, {evidencePosition, evidenceEnd} = {}) {
  const dialog = $('#source-history-dialog'), input = $('#source-history-content'), download = $('#download-source');
  const sequence = ++sourceReadSequence, projectId = currentId, account = user;
  $('#source-history-title').textContent = `${source.kind === 'report' ? 'Report' : source.kind === 'announcement' ? 'Teacher update' : 'Brief'} version #${source.id}${source.filename ? ` · ${source.filename}` : ''}`;
  input.value = source.content ?? 'Loading this version…';
  download.hidden = !source.has_original;
  download.dataset.sourceId = source.id;
  if (!dialog.open) dialog.showModal();
  try {
    if (source.content == null) {
      const result = await api(`/projects/${projectId}/sources/${source.id}/content`);
      if (sequence !== sourceReadSequence || user !== account || currentId !== projectId || !dialog.open) return;
      input.value = result.content;
    }
    if (evidencePosition !== undefined) {
      input.focus(); input.setSelectionRange(Number(evidencePosition), Number(evidenceEnd));
    }
  } catch {
    if (sequence === sourceReadSequence && user === account && projectId === currentId && dialog.open) input.value = 'Could not load this version. Close and reopen it to retry.';
  }
}
$('#source-history-dialog').addEventListener('close', () => { ++sourceReadSequence; });
let projectSearchTimer, projectSearchSequence = 0;
function searchCurrentProject() {
  const box = $('#project-search-results');
  const query = $('#project-search-input').value.trim().toLocaleLowerCase();
  const sequence = ++projectSearchSequence;
  clearTimeout(projectSearchTimer);
  if (!query || !current || current.role === 'teacher') { box.innerHTML = '<p class="field-help">Type to search this project only.</p>'; return; }
  const matches = [];
  const add = (title, searchable, where, item, group) => { if (String(searchable).toLocaleLowerCase().includes(query)) matches.push({title,where,item,group}); };
  for (const r of current.requirements || []) add(r.text, [r.text,r.source_quote].join(' '), 'brief', r.id, 'Requirement');
  for (const t of current.tasks || []) {
    const discussion = [current.comments || [], current.issues || []].flat().filter((item) => item.task_id === t.id).map((item) => item.content);
    add(t.title, [t.title,t.evidence,t.owner_name,t.blocker_note,...discussion].join(' '), 'tasks', t.id, 'Task');
  }
  for (const r of current.resources || []) add(r.name, [r.name,r.url].join(' '), 'resources', r.id, 'Resource');
  for (const d of current.deliverables || []) add(d.title, [d.title,d.file_ref,d.owner_name].join(' '), 'deliverables', d.id, 'Deliverable');
  for (const s of current.sources || []) add(s.filename || `${s.kind} version #${s.id}`, [s.filename,s.content].join(' '), 'source', s.id, 'Document');
  const paint = () => { box.innerHTML = matches.length ? matches.slice(0,30).map((hit) => `<button type="button" class="search-result" data-search-view="${hit.where}" data-search-item="${hit.item}"><small>${escapeHtml(hit.group)}</small><strong>${escapeHtml(hit.title)}</strong></button>`).join('') + (matches.length > 30 ? '<p class="field-help">Showing the first 30 results. Refine your search.</p>' : '') : '<p class="field-help">No matching requirements, tasks or documents.</p>'; };
  paint();
  const project = current, account = user;
  if (query.length <= 200 && project.sources?.some(s => s.kind === 'report' && s.content == null)) {
    projectSearchTimer = setTimeout(async () => {
      try {
        const result = await api(`/projects/${project.id}/sources/search?q=${encodeURIComponent(query)}`);
        if (sequence !== projectSearchSequence || user !== account || currentId !== project.id || !$('#project-search-dialog').open) return;
        const already = new Set(matches.filter(m => m.where === 'source').map(m => m.item));
        const byId = new Map(project.sources.map(source => [source.id, source]));
        for (const id of result.ids) {
          const source = byId.get(id);
          if (source && !already.has(id)) matches.push({title:source.filename || `report version #${id}`,where:'source',item:id,group:'Document'});
        }
        paint();
      } catch {
        if (sequence !== projectSearchSequence || user !== account || currentId !== project.id || !$('#project-search-dialog').open) return;
        box.insertAdjacentHTML('beforeend', '<p class="field-help">Older report versions could not be searched. Try again.</p>');
      }
    }, 180);
  }
}
$('#project-search-button')?.addEventListener('click', () => {
  if (!current || current.role === 'teacher') return;
  $('#project-search-input').value = ''; searchCurrentProject(); $('#project-search-dialog').showModal(); $('#project-search-input').focus();
});
$('#project-search-input').addEventListener('input', searchCurrentProject);
$('#global-search-input').addEventListener('input', renderGlobalSearch);
$('#global-search-input').addEventListener('focus', renderGlobalSearch);
$('#global-search-input').addEventListener('keydown', (event) => { if (event.key === 'Escape') { $('#global-search-results').hidden = true; event.currentTarget.setAttribute('aria-expanded','false'); event.currentTarget.blur(); } });
$('#project-search-results').addEventListener('click', (event) => {
  const button = event.target.closest('[data-search-view]');
  if (!button || current?.role === 'teacher') return;
  const {searchView:view, searchItem:id} = button.dataset;
  $('#project-search-dialog').close();
  if (view === 'source') {
    const source = current?.sources?.find((s) => s.id === Number(id));
    if (source) { navigate(source.kind === 'report' ? 'draft' : 'brief'); void openSourceHistory(source); }
    return;
  }
  navigate(view === 'brief' ? 'brief' : 'tasks');
  if (view === 'tasks') { openTeamTask(id); return; }
  if (view === 'brief') revealBriefRequirement(id);
  const node = view === 'brief' ? $(`#requirement-${id}`) : null;
  requestAnimationFrame(() => { if (node) { node.tabIndex = -1; node.focus({preventScroll:true}); node.scrollIntoView({block:'center'}); } });
});

start();
setInterval(async () => {
  if (polling || pendingSwitch || !user || $('#app-shell').hidden || document.visibilityState !== 'visible' || document.querySelector('dialog[open]') || document.activeElement?.matches('input,textarea,select')) return;
  polling = true;
  try { await loadCurrent(); }
  catch (error) {
    if (error.status === 403 || error.status === 404) await loadProjects().catch(() => {});
  } finally { polling = false; }
}, 30000);
