const $ = (selector) => document.querySelector(selector);

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const formatDate = (value) => value ? new Date(`${value}T12:00:00`).toLocaleDateString('en-MY', {day:'numeric',month:'short',year:'numeric'}) : 'No due date';
const formatTimestamp = (seconds) => new Date(seconds * 1000).toLocaleString('en-MY', {day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit',timeZone:current?.timezone || 'UTC',timeZoneName:'short'});
const localToday = () => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`; };
function linkifyText(value) { return String(value ?? '').split(/(https?:\/\/[^\s<>"']+)/gi).map((part) => /^https?:\/\//i.test(part) ? `<a href="${escapeHtml(part)}" target="_blank" rel="noopener noreferrer">${escapeHtml(part)}</a>` : escapeHtml(part)).join(''); }
let user = null, projects = [], current = null, currentId = null, authMode = 'login', activeView = 'overview';
let googleAvailable = false, microsoftAvailable = false;
let lastRenderedDay = '';
let assistantProjectId = undefined, assistantRequest = 0;
let toastTimer;
const draftKinds = ['brief', 'announcement', 'report'];
const savingSources = new Set();
const pendingRequirementSaves = new Set();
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
  el.textContent = conflict ? 'A teammate saved a newer version. Your changes are still here.' : draft ? 'Unsaved draft kept on this device.' : '';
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
  if (!response.ok) { const error = new Error(typeof data.detail === 'string' ? data.detail : `Request failed (${response.status})`); error.status = response.status; throw error; }
  return data;
}
const json = (value) => JSON.stringify(value);
function canEdit() { return current && current.role !== 'teacher' && !current.archived_at; }
function requireProject() { if (!current) { toast('Create or join a project first.'); return false; } return true; }
function showLanding() { $('#landing-page').hidden = false; $('#auth-screen').hidden = true; $('#app-shell').hidden = true; $('#assistant-panel').hidden = true; $('#assistant-toggle').setAttribute('aria-expanded', 'false'); $('#invite-banner').hidden = !new URLSearchParams(location.search).has('invite'); assistantProjectId = undefined; assistantRequest++; scrollTo({top:0}); }
function showAuth(mode = 'login') { setAuthMode(mode); const invite = new URLSearchParams(location.search).get('invite'); $('#microsoft-login').href = '/api/auth/microsoft/start' + (invite ? '?invite=' + encodeURIComponent(invite) : ''); $('#google-login').href = `/api/auth/google/start${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`; $('#landing-page').hidden = true; $('#auth-screen').hidden = false; $('#app-shell').hidden = true; scrollTo({top:0}); }
function showApp() { setSidebarCollapsed(localStorage.getItem('threadline-sidebar-collapsed') === '1'); $('#landing-page').hidden = true; $('#auth-screen').hidden = true; $('#app-shell').hidden = false; $('#sidebar-name').textContent = user.name; $('#sidebar-initial').textContent = user.name[0].toUpperCase(); $('#top-initial').textContent = user.name[0].toUpperCase(); $('#overview-name').textContent = user.name; $('#overview-initial').textContent = user.name[0].toUpperCase(); renderProfile(); $('#topbar-date').textContent = new Date().toLocaleDateString('en-MY', {day:'numeric', month:'long', year:'numeric', weekday:'long'}); }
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
  for (const [id, active] of [['#login-tab', !signup], ['#register-tab', signup]]) {
    $(id).classList.toggle('active', active);
    $(id).setAttribute('aria-pressed', String(active));
  }
  $('#auth-heading').textContent = signup ? 'Create your account' : 'Sign in to Threadline';
  $('#auth-intro').textContent = new URLSearchParams(location.search).has('invite') ? 'Sign in or create an account to join the project you were invited to.' : signup ? 'Start a project or join your classmates.' : 'Open your group projects.';
  $('#auth-name-wrap').hidden = !signup;
  $('#auth-password').autocomplete = signup ? 'new-password' : 'current-password';
  setAuthPasswordVisibility(false);
  $('#auth-submit').textContent = signup ? 'Create account' : 'Sign in';
  $('#auth-error').textContent = '';
}
async function loadProjects(preferredId) {
  projects = await api('/projects');
  const invite = new URLSearchParams(location.search).get('invite');
  if (invite) {
    try { const joined = await api(`/join/${encodeURIComponent(invite)}`, {method:'POST'}); preferredId = joined.project_id; projects = await api('/projects'); history.replaceState(null, '', location.pathname); toast('You joined the project.'); }
    catch (error) { toast(error.message); }
  }
  const remembered = Number(localStorage.getItem(`threadline-project-${user.id}`));
  currentId = preferredId && projects.some((p) => p.id === Number(preferredId)) ? Number(preferredId) : projects.some((p) => p.id === remembered) ? remembered : projects[0]?.id || null;
  await loadCurrent(false);
}
async function loadCurrent(refreshProjects = true) { const requestedId = currentId; const newProjects = refreshProjects ? await api('/projects') : projects; const newCurrent = requestedId ? await api(`/projects/${requestedId}`) : null; if (currentId !== requestedId) return; const changed = JSON.stringify(newProjects) !== JSON.stringify(projects) || JSON.stringify(newCurrent) !== JSON.stringify(current) || lastRenderedDay !== localToday(); projects = newProjects; current = newCurrent; if (user && currentId) localStorage.setItem(`threadline-project-${user.id}`, String(currentId)); if (changed) renderAll(); }
function navigate(view) { if (view !== 'profile' && !current) view = 'overview'; if (current?.role === 'teacher' && !['overview','profile'].includes(view)) view = 'teacher'; if (view === 'teacher' && current?.role !== 'teacher') view = 'overview'; if (activeView === 'check' && view !== 'check' && readDraft('report')) toast('Your unsaved report draft is kept on this device. Save it before checking.'); activeView = view; syncWelcomeScreen(); if (user) sessionStorage.setItem(`threadline-view-${user.id}`, view); document.querySelectorAll('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${view}`)); document.querySelectorAll('.nav-item').forEach((el) => { const selected = el.dataset.view === (['project','teacher'].includes(view) ? 'overview' : view); el.classList.toggle('active',selected); if (selected) el.setAttribute('aria-current','page'); else el.removeAttribute('aria-current'); }); $('#workspace-create').hidden = ['overview','profile'].includes(view); for (const id of ['#profile-open','#top-initial']) { if (view === 'profile') $(id).setAttribute('aria-current','page'); else $(id).removeAttribute('aria-current'); } if (view === 'profile') { $('#assistant-panel').hidden = true; $('#assistant-toggle').setAttribute('aria-expanded','false'); $('#profile-title').focus({preventScroll:true}); } $('.sidebar').classList.remove('open'); $('#menu-toggle').setAttribute('aria-expanded','false'); scrollTo({top:0,behavior:'smooth'}); }
function renderAll() { lastRenderedDay = localToday(); renderOverview(); renderNotifications(); renderProjectOverview(); renderBrief(); renderTasks(); renderCheck(); renderTeacherView(); syncAssistantProject(); document.querySelectorAll('#new-task-button,#save-brief,#save-announcement,#add-requirement,#save-report,#add-resource,#add-deliverable').forEach((el) => { el.disabled = !canEdit() || Array.from(savingSources).some((kind) => el.id === `save-${kind}`); }); for (const kind of draftKinds) { $(`#${kind}-input`).readOnly = !canEdit() || savingSources.has(kind); $(`#${kind}-file`).disabled = !canEdit() || savingSources.has(kind); } }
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
  if (assistantProjectId === currentId) return;
  assistantProjectId = currentId;
  assistantRequest++;
  $('#assistant-question').disabled = !current;
  $('#assistant-send').disabled = !current;
  document.querySelectorAll('[data-assistant-question]').forEach((button) => { button.disabled = !current; });
  $('#assistant-messages').replaceChildren();
  addAssistantMessage(current ? `You're viewing ${current.name}. Ask me about this project's progress, open problems or final check.` : 'Create or select a project to ask about its work.', 'assistant');
}
function addAssistantMessage(content, sender, references = []) {
  const message = document.createElement('div');
  message.className = `assistant-message ${sender}`;
  const body = document.createElement('p');
  body.textContent = content;
  message.append(body);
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
async function askAssistant(question) {
  const projectId = currentId;
  if (!projectId || !question.trim()) return;
  const requestId = ++assistantRequest;
  addAssistantMessage(question.trim(), 'user');
  const pending = addAssistantMessage('Checking this project…', 'assistant');
  $('#assistant-question').value = '';
  $('#assistant-question').disabled = true;
  $('#assistant-send').disabled = true;
  document.querySelectorAll('[data-assistant-question]').forEach((button) => { button.disabled = true; });
  try {
    const result = await api(`/projects/${projectId}/assistant`, {method:'POST', body:json({question:question.trim()})});
    if (requestId !== assistantRequest || projectId !== currentId) return;
    pending.remove();
    addAssistantMessage(result.answer, 'assistant', result.references || []);
  } catch (error) {
    if (requestId !== assistantRequest || projectId !== currentId) return;
    pending.remove();
    const message = error.message.includes('ILMU_API_KEY') ? 'The assistant is not connected to ILMUcode yet.' : error.message === 'Not Found' ? 'The assistant needs the latest server version. Restart the local app or wait for deployment.' : error.message;
    addAssistantMessage(message, 'assistant');
  } finally {
    if (requestId === assistantRequest && projectId === currentId) {
      $('#assistant-question').disabled = false;
      $('#assistant-send').disabled = false;
      document.querySelectorAll('[data-assistant-question]').forEach((button) => { button.disabled = false; });
      $('#assistant-question').focus();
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
    $('#task-search').value = '';
    renderTasks();
    navigate('tasks');
    targetId = `task-${taskId}`;
  } else if (type === 'requirement') {
    navigate('brief');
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
  const show = projects.length === 0 && activeView !== 'profile';
  $('#app-shell').classList.toggle('is-new-workspace', show);
  $('#welcome-screen').hidden = !show;
}
function renderOverview() {
  syncWelcomeScreen();
  $('#welcome-name').textContent = user?.name || '';
  $('#view-overview').classList.toggle('has-project', !!current);
  $('#overview-role').textContent = current?.role === 'teacher' ? 'Invited teacher' : 'Project member';
  $('#project-switcher').innerHTML = projects.map((p) => `<option value="${p.id}" ${p.id === currentId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('') + (projects.length ? '<option value="new">+ New project</option>' : '');
  $('#workspace-empty').hidden = projects.length !== 0;
  $('#workspace-current').hidden = true;
  $('#workspace-current').textContent = projects.length === 1 ? projects[0].name : '';
  $('#project-switcher').hidden = projects.length === 0;
  $('#workspace-create').hidden = ['overview','profile'].includes(activeView);
  const nearest = [...projects].filter((project) => project.role !== 'teacher' && !project.archived_at && project.deadline).sort((a, b) => a.deadline.localeCompare(b.deadline))[0];
  $('#hero-title').textContent = projects.length ? 'Keep every project on track' : 'Start your first project';
  $('#hero-course').textContent = `${projects.length} ${projects.length === 1 ? 'project' : 'projects'}`;
  $('#hero-deadline').textContent = nearest ? `Next due ${formatDate(nearest.deadline)}` : 'No deadline set';
  $('#hero-open').textContent = 'Create project';
  renderAllDeadlines();
  $('#share-strip').hidden = !current || current.role === 'teacher';
  $('#invite-teacher').hidden = current?.role !== 'owner';
  $('#manage-project').hidden = current?.role !== 'owner';
  $('#leave-project').hidden = current?.role !== 'member';
  $('#open-teacher-share').hidden = current?.role !== 'owner';
  $('#export-shared').hidden = current?.role !== 'owner' || !current.teacher_shared_at;
  $('#archive-project').hidden = current?.role !== 'owner';
  $('#archive-project').textContent = current?.archived_at ? 'Reopen project' : 'Archive project';
  document.querySelectorAll('.main-nav [data-view]:not([data-view="overview"])').forEach((button) => { button.hidden = !current || current.role === 'teacher'; });
  $('#assistant-toggle').hidden = !current;
  if (!current) { $('#assistant-panel').hidden = true; $('#assistant-toggle').setAttribute('aria-expanded', 'false'); if (!['overview','profile'].includes(activeView)) navigate('overview'); }
  if (!$('#project-search-dialog').open) $('#project-search-results').replaceChildren();
  $('#stat-requirements').textContent = projects.length;
  $('#stat-progress').textContent = projects.filter((project) => project.task_total > 0 && project.submission_status !== 'Submitted').length;
  $('#stat-completed').textContent = projects.filter((project) => project.submission_status === 'Submitted').length;
  renderOverviewCalendar();
}
function renderProjectOverview() {
  $('#project-overview-title').textContent = current?.name || 'Project';
  $('#project-overview-meta').textContent = current ? [current.course || 'Group project', current.deadline ? `Due ${formatDate(current.deadline)} (${current.timezone || 'UTC'})` : 'No deadline set'].join(' · ') : '';
  if (current?.archived_at) $('#project-overview-meta').textContent += ' · Archived, read-only';
  const tasks = current?.tasks || [];
  $('#project-stat-requirements').textContent = (current?.requirements || []).length;
  $('#project-stat-progress').textContent = tasks.filter((task) => task.status === 'In progress').length;
  $('#project-stat-completed').textContent = tasks.filter((task) => task.status === 'Submitted').length;
  $('#project-submission-status').textContent = current?.readiness_status === 'Ready' ? 'Ready' : 'Draft';
  const openIssues = (current?.issues || []).filter((issue) => !issue.resolved).length;
  const unmerged = tasks.filter((task) => task.status === 'Submitted' && !task.merged_to_report).length;
  $('#project-submission-detail').textContent = current?.submission_status === 'Submitted' ? `Submitted by ${current.submission_by} · ${current.submission_where}` : `${openIssues} open issues · ${unmerged} contributions not yet merged`;
}
function renderAllDeadlines() {
  const list = $('#all-deadlines-list');
  const count = $('#all-deadlines-count');
  const sorted = [...projects].sort((a, b) => (a.deadline || '9999-12-31').localeCompare(b.deadline || '9999-12-31') || a.name.localeCompare(b.name));
  count.textContent = `${projects.length} ${projects.length === 1 ? 'project' : 'projects'} · sorted by deadline`;
  if (!sorted.length) {
    list.innerHTML = '<p class="deadlines-empty">Create a project to start your first folder.</p>';
    return;
  }
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  list.innerHTML = sorted.map((project) => {
    const overdue = project.deadline && project.deadline < today;
    return `<button type="button" class="deadline-row${project.id === currentId ? ' is-current' : ''}" data-open-project="${project.id}" aria-label="Open ${escapeHtml(project.name)}" ${project.id === currentId ? 'aria-current="page"' : ''}><span class="folder-top"><svg class="ui-icon folder-icon" aria-hidden="true"><use href="#icon-folder"/></svg>${project.id === currentId ? '<span class="folder-current">Current</span>' : ''}</span><span class="deadline-main"><strong>${escapeHtml(project.name)}</strong><small>${escapeHtml(project.course || 'Group project')} · ${escapeHtml(project.submission_status || 'Draft')}${project.open_issues ? ` · ${project.open_issues} open issues` : ''}</small></span><span class="deadline-date${overdue ? ' is-overdue' : ''}">${project.deadline ? `${overdue ? 'Past due · ' : 'Due · '}${escapeHtml(formatDate(project.deadline))}` : 'No deadline set'}</span></button>`;
  }).join('');
}
function renderOverviewCalendar() {
  const activeProjects = projects.filter((project) => !project.archived_at && project.role !== 'teacher');
  const tasks = activeProjects.flatMap((project) => (project.upcoming_tasks || []).map((task) => ({...task, project_id: project.id, project_name: project.name})));
  const today = new Date(), year = today.getFullYear(), month = today.getMonth();
  $('#calendar-title').textContent = today.toLocaleDateString('en-MY', {month:'long', year:'numeric'});
  const firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}-`;
  const dueDays = new Set([...activeProjects.filter((project) => project.deadline?.startsWith(monthPrefix)).map((project) => Number(project.deadline.slice(-2))), ...tasks.filter((task) => task.due && task.status !== 'Submitted' && task.due.startsWith(monthPrefix)).map((task) => Number(task.due.slice(-2)))]);
  $('#calendar-days').innerHTML = Array.from({length:firstWeekday}, () => '<span aria-hidden="true"></span>').join('') + Array.from({length:daysInMonth}, (_, index) => { const day = index + 1; const classes = [day === today.getDate() ? 'today' : '', dueDays.has(day) ? 'has-due' : ''].filter(Boolean).join(' '); return `<span class="${classes}" ${dueDays.has(day) ? `title="Deadline on ${day} ${today.toLocaleDateString('en-MY', {month:'long'})}"` : ''}>${day}</span>`; }).join('');
  const upcoming = tasks.filter((task) => task.due && task.status !== 'Submitted' && task.due >= `${year}-${String(month + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`).sort((a,b) => a.due.localeCompare(b.due)).slice(0,3);
  const issueReminders = activeProjects.filter((project) => project.open_issues).map((project) => `<button type="button" class="overview-reminder" data-open-upcoming-project="${project.id}"><span aria-hidden="true">!</span><div><strong>${project.open_issues} open ${project.open_issues === 1 ? 'issue' : 'issues'}</strong><small>${escapeHtml(project.name)}</small></div></button>`).join('');
  $('#overview-reminders-list').innerHTML = issueReminders + (upcoming.length ? upcoming.map((task) => `<button type="button" class="overview-reminder" data-open-upcoming-project="${task.project_id}"><span aria-hidden="true">◷</span><div><strong>${escapeHtml(task.title)}</strong><small>${escapeHtml(task.project_name)} · ${escapeHtml(formatDate(task.due))}</small></div></button>`).join('') : issueReminders ? '' : '<p>No upcoming tasks or open issues.</p>');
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
  button.textContent = state?.busy ? (final ? 'Checking…' : 'Extracting…') : (final ? 'Check saved version with ILMUcode' : 'Extract requirements');
  status.textContent = state?.message || '';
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
    aiStates.set(key, {error:true,message:error.message + ' Your saved files were not changed.'});
    if (currentId === id && error.status === 409) await loadCurrent().catch(() => {});
  } finally {
    if (currentId === id) render();
  }
}

function renderBrief() {
  const brief = current?.sources?.find((s) => s.kind === 'brief');
  $('#view-brief').classList.toggle('has-brief', !!brief || !!current?.requirements?.length);
  renderDraftEditor('brief', brief);
  const preview = $('#brief-preview');
  preview.hidden = !brief;
  if (brief) preview.innerHTML = `<div class="brief-document-heading"><span class="brief-document-icon" aria-hidden="true"><svg class="ui-icon"><use href="#icon-file"></use></svg></span><div><strong>${escapeHtml(brief.filename || 'Pasted assignment instructions')}</strong></div><button type="button" class="subtle-button" data-open-source="${brief.id}">Read full brief →</button></div><p>${escapeHtml((brief.content || '').slice(0,260))}${(brief.content || '').length > 260 ? '…' : ''}</p>`;
  const reading = $('#brief-reading-status');
  if (reading) {
    reading.hidden = !brief;
    if (brief) reading.textContent = `${brief.filename ? `${brief.filename} · ` : ''}${brief.extraction_status === 'unavailable' ? 'Text could not be read. Add readable text below.' : brief.extraction_status === 'partial' ? 'Text partly extracted. Review the original for missing details.' : `${brief.filename ? 'Text read' : 'Text saved'} · ${(brief.content || '').length.toLocaleString('en-MY')} characters. Review against the original.`}`;
  }
  const editor = $('#brief-edit');
  if (editor.dataset.project !== String(currentId)) {
    editor.dataset.project = String(currentId);
    editor.open = !brief || !!readDraft('brief');
  }
  $('#brief-edit-label').textContent = brief ? 'Replace or edit the brief' : 'Add brief text or a file';
  renderDraftEditor('announcement', latestSource('announcement'));
  const sourceLabel = (source) => `${source.kind === 'announcement' ? 'Update' : 'Brief'} #${source.id} · ${formatTimestamp(source.created_at)}${source.filename ? ` · ${source.filename}` : ''}`;
  const sources = (current?.sources || []).filter((source) => ['brief','announcement'].includes(source.kind));
  $('#extract-source-wrap').hidden = sources.filter((source) => source.extraction_status !== 'unavailable').length < 2;
  const selected = Number($('#extract-source').value);
  $('#extract-source').innerHTML = sources.length ? sources.map((source) => `<option value="${source.id}" ${source.extraction_status === 'unavailable' ? 'disabled' : ''}>${escapeHtml(sourceLabel(source))}</option>`).join('') : '<option value="">Save a brief or teacher update first</option>';
  const nextSource = sources.find((source) => source.id === selected && source.extraction_status !== 'unavailable') || sources.find((source) => source.kind === 'brief' && source.extraction_status !== 'unavailable') || sources.find((source) => source.extraction_status !== 'unavailable');
  $('#extract-source').value = nextSource?.id || '';
  renderAIAction('extract', !canEdit() || !nextSource);
  for (const kind of ['brief', 'announcement']) $('#'+kind+'-extraction').textContent = extractionHint(latestSource(kind));
  const history = (kind) => (current?.sources || []).filter((source) => source.kind === kind).map((source) => `<button type="button" class="history-row" data-open-source="${source.id}" data-source-kind="${kind}">${escapeHtml(sourceLabel(source))}</button>`).join('') || '<p class="field-help">None saved yet.</p>';
  $('#brief-history').innerHTML = history('brief');
  $('#announcement-history').innerHTML = history('announcement');
  const requirements = current?.requirements || [];
  const activeRequirements = requirements.filter((r) => r.active && !r.submission_logistics);
  const submissionTiming = requirements.filter((r) => r.active && r.submission_logistics);
  $('#requirements-count').textContent = pendingRequirementSaves.size ? 'Saving requirement choices…' : `${activeRequirements.filter((r) => r.confirmed).length} confirmed · ${activeRequirements.filter((r) => !r.confirmed).length} to review`;
  let timingNote = $('#submission-timing-note');
  if (!timingNote) { timingNote = document.createElement('div'); timingNote.id = 'submission-timing-note'; timingNote.className = 'submission-timing-note'; $('#requirements-list').after(timingNote); }
  timingNote.hidden = !submissionTiming.length;
  if (submissionTiming.length) timingNote.innerHTML = `<strong>Submission timing</strong><p>${submissionTiming.length} saved ${submissionTiming.length === 1 ? 'instruction is' : 'instructions are'} excluded from the report text check. ${current.deadline ? `Project deadline: ${escapeHtml(formatDate(current.deadline))}.` : 'Set the project deadline so the team can track it.'}</p>${current?.role === 'owner' && !current.deadline ? '<button type="button" class="secondary-button" data-set-project-deadline>Set project deadline</button>' : ''}`;
  $('#requirements-list').innerHTML = requirements.length ? requirements.map((r) => `<div class="requirement-item${r.active ? '' : ' superseded'}" id="requirement-${r.id}">${r.submission_logistics ? '<span class="submission-tag">Timing</span>' : `<input type="checkbox" data-confirm="${r.id}" ${r.confirmed ? 'checked' : ''} ${!canEdit() || !r.active ? 'disabled' : ''} aria-label="Confirm requirement"/>`}<div><strong>${escapeHtml(r.text)}</strong><small>${r.active ? (r.supersedes_id ? `Replaces #${r.supersedes_id} · ` : '') : 'Superseded · '}${escapeHtml(r.source_quote ? `Source: “${r.source_quote.slice(0,120)}”` : r.source_id ? '' : 'Added manually')}</small>${r.source_id ? `<button type="button" class="subtle-button" data-open-source="${r.source_id}">View source</button>` : ''}</div>${canEdit() && r.active ? `<button class="icon-button" data-edit-requirement="${r.id}" title="Edit requirement">✎</button><button class="icon-button" data-remove-requirement="${r.id}" title="Remove requirement">×</button>` : ''}</div>`).join('') : `<div class="empty-state"><strong>No requirements yet.</strong><p>${brief ? 'Extract suggestions from the saved brief, then confirm each one.' : 'Save the brief to begin.'}</p></div>`;
  $('#task-requirement').innerHTML = activeRequirements.filter((r) => r.confirmed).map((r) => `<label class="check-label"><input type="checkbox" name="requirement_ids" value="${r.id}"/>${escapeHtml(r.text)}</label>`).join('') || '<p class="field-help">No confirmed report requirements yet.</p>';
  const sourceSelect = $('#requirement-source'), previousSource = sourceSelect.value, sameProject = sourceSelect.dataset.project === String(currentId);
  if (!sameProject) delete sourceSelect.dataset.touched;
  $('#requirement-source').innerHTML = '<option value="">Manual clarification</option>' + (current?.sources || []).filter((source) => ['brief','announcement'].includes(source.kind)).map((source) => `<option value="${source.id}">${escapeHtml(sourceLabel(source))}</option>`).join('');
  sourceSelect.value = sameProject && sourceSelect.dataset.touched === 'true' && [...sourceSelect.options].some((option) => option.value === previousSource) ? previousSource : String(brief?.id || '');
  sourceSelect.dataset.project = String(currentId);
  $('#requirement-supersedes').innerHTML = '<option value="">Does not replace another requirement</option>' + requirements.filter((r) => r.active).map((r) => `<option value="${r.id}">#${r.id} ${escapeHtml(r.text.slice(0,65))}</option>`).join('');
  $('#task-owner').innerHTML = '<option value="">Unassigned</option>' + (current?.members || []).filter((m) => m.role !== 'teacher').map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join('');
  if ((current?.members || []).filter((m) => m.role !== 'teacher').length === 1) $('#task-owner').value = String(user?.id || '');
  $('#task-participants').innerHTML = (current?.members || []).filter((m) => m.role !== 'teacher').map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join('');
}
function renderTaskCharts(tasks) {
  const statusRows = [
    {label:'Not started', key:'not-started'},
    {label:'In progress', key:'in-progress'},
    {label:'Blocked', key:'blocked'},
    {label:'Submitted', key:'submitted'},
  ].map((row) => ({...row, count:tasks.filter((task) => task.status === row.label).length}));
  const submitted = statusRows[3].count;
  const distribution = statusRows.map((row) => `${row.count} ${row.label.toLowerCase()}`).join(', ');
  const statusChart = tasks.length
    ? `<div class="task-status-bar" role="img" aria-label="Task status: ${distribution}">${statusRows.filter((row) => row.count).map((row) => `<span class="task-status-segment is-${row.key}" style="flex:${row.count}"></span>`).join('')}</div><div class="task-status-legend">${statusRows.map((row) => `<span><i class="is-${row.key}" aria-hidden="true"></i>${row.label}<strong>${row.count}</strong></span>`).join('')}</div>`
    : '<p class="task-chart-empty">Add tasks to see the status breakdown.</p>';
  const owners = (current?.members || []).filter((member) => member.role !== 'teacher').map((member) => ({
    name:member.name, tasks:tasks.filter((task) => task.owner_id === member.id),
  })).filter((row) => row.tasks.length);
  const unassigned = tasks.filter((task) => !task.owner_id);
  if (unassigned.length) owners.push({name:'Unassigned', tasks:unassigned});
  const ownerChart = owners.length ? owners.map((row) => {
    const done = row.tasks.filter((task) => task.status === 'Submitted').length;
    return `<div class="task-owner-row"><div class="task-owner-label"><strong>${escapeHtml(row.name)}</strong><span>${done} / ${row.tasks.length} submitted</span></div><div class="task-owner-track" role="progressbar" aria-label="${escapeHtml(row.name)}: submitted tasks" aria-valuemin="0" aria-valuemax="${row.tasks.length}" aria-valuenow="${done}"><span style="width:${(done / row.tasks.length * 100).toFixed(1)}%"></span></div></div>`;
  }).join('') : '<p class="task-chart-empty">Assign an owner to see each person’s progress.</p>';
  $('#task-visuals').innerHTML = `<div class="task-chart"><div class="task-chart-heading"><h2>Task status</h2><p>${submitted} of ${tasks.length} submitted</p></div>${statusChart}</div><div class="task-chart task-owner-chart"><div class="task-chart-heading"><h2>Assigned work</h2><p>Submitted tasks by owner</p></div>${ownerChart}</div>`;
}
function renderTasks() {
  const openTaskIds = new Set([...document.querySelectorAll('#task-list .task-card:has(details[open])')].map((card) => card.id));
  const tasks = current?.tasks || [];
  $('#task-count-all').textContent = tasks.length; $('#task-count-working').textContent = tasks.filter((t) => t.status === 'In progress').length; $('#task-count-blocked').textContent = tasks.filter((t) => t.status === 'Blocked' || !t.owner_name || current?.issues?.some((issue) => issue.task_id === t.id && !issue.resolved)).length;
  renderTaskCharts(tasks);
  const query = $('#task-search').value.trim().toLowerCase();
  const visible = query ? tasks.filter((t) => `${t.title} ${t.evidence || ''} ${t.owner_name || ''}`.toLowerCase().includes(query)) : tasks;
  $('#task-list').innerHTML = visible.length ? visible.map((t) => {
    const attachmentOptions = (t.attachments || []).map((file) => `<option value="${file.id}">${escapeHtml(file.filename)} · #${file.id}</option>`).join('');
    const linkedIds = t.requirement_ids?.length ? t.requirement_ids : t.requirement_id ? [t.requirement_id] : []; const linked = current?.requirements?.filter((r) => linkedIds.includes(r.id)) || []; const comments = (current?.comments || []).filter((c) => c.task_id === t.id); const issues = (current?.issues || []).filter((i) => i.task_id === t.id);
    const taskCheck = current?.checks?.find((c) => c.kind === 'task' && c.task_id === t.id);
    const taskItems = taskCheck && !taskCheck.stale ? JSON.parse(taskCheck.result_json) : [];
    const dueDay = t.due ? new Date(`${t.due}T12:00:00`) : null;
    const daysLeft = dueDay ? Math.round((dueDay - new Date(`${localToday()}T12:00:00`)) / 86400000) : null;
    const dueLabel = t.status !== 'Submitted' && daysLeft !== null && daysLeft < 0 ? 'Overdue' : t.status !== 'Submitted' && daysLeft !== null && daysLeft <= 2 ? 'Due soon' : '';
    return `<article class="task-card" id="task-${t.id}">
      <div class="task-card-top"><div><h3>${escapeHtml(t.title)}</h3><small>${linked.length ? `${linked.map((r) => escapeHtml(r.text)).join(' · ')}` : 'No linked requirements'}</small></div></div>
      <div class="task-card-body">${canEdit() ? `<select data-status="${t.id}" aria-label="Task status">${(t.status === 'Submitted' ? ['Submitted','Not started','In progress','Blocked'] : ['Not started','In progress','Blocked']).map((s) => `<option ${s === t.status ? 'selected' : ''}>${s}</option>`).join('')}</select><select data-task-owner="${t.id}" aria-label="Task owner"><option value="">Unassigned</option>${(current?.members || []).filter((m) => m.role !== 'teacher').map((m) => `<option value="${m.id}" ${m.id === t.owner_id ? 'selected' : ''}>${escapeHtml(m.name)}</option>`).join('')}</select>` : `<span class="status-pill">${escapeHtml(t.status)}</span><span class="owner-pill">${escapeHtml(t.owner_name || 'Unassigned')}</span>`}${t.participants?.length ? `<span class="owner-pill">With ${escapeHtml(t.participants.map((p) => p.name).join(', '))}</span>` : ''}<span class="due-pill">◷ ${formatDate(t.due)}</span>${dueLabel ? `<span class="status-pill ${dueLabel === 'Overdue' ? 'blocked' : 'unowned'}">${dueLabel}</span>` : ''}</div>
      ${current?.role !== 'teacher' ? `<details><summary>Task details</summary>${canEdit() && t.owner_id === user?.id && t.status !== 'Submitted' ? `<div class="task-contribution-action"><button type="button" class="secondary-button" data-submit-task="${t.id}" ${!(t.evidence?.trim() || t.attachments?.length) ? 'disabled' : ''}>Submit contribution</button>${!(t.evidence?.trim() || t.attachments?.length) ? '<small>Save evidence first.</small>' : ''}</div>` : ''}${t.status === 'Submitted' ? `<p class="field-help">Contribution submitted · ${t.merged_to_report ? 'Merged into main report' : 'Not yet merged into main report'}</p>` : ''}${canEdit() && t.status === 'Submitted' ? `<label class="check-label"><input type="checkbox" data-merged="${t.id}" ${t.merged_to_report ? 'checked' : ''}/> Merged into the current main report</label>` : ''}${t.blocker_note ? `<p class="evidence-text">Blocker: ${escapeHtml(t.blocker_note)}</p>` : ''}<p class="evidence-text">${linkifyText(t.evidence || 'No evidence added yet.')}</p>${(t.attachments || []).map((attachment) => `<div class="resource-item"><a href="/api/projects/${currentId}/tasks/${t.id}/attachments/${attachment.id}/file" download>${escapeHtml(attachment.filename)}</a><small>${attachment.extraction_status === 'unavailable' ? 'Text unavailable' : attachment.extraction_status === 'partial' ? 'Text partly readable' : 'Original file'} · #${attachment.id}</small></div>`).join('')}${taskCheck?.stale ? '<p class="field-help">Evidence changed since the last AI check. Run it again.</p>' : taskItems.map((i) => `<div class="task-ai-result"><b>ILMUcode: ${escapeHtml(i.status.replaceAll('_',' '))}</b>${renderEvidenceCitation(i)}<p>${escapeHtml(i.reason)}</p>${i.question ? `<p>Question: ${escapeHtml(i.question)}</p>` : ''}</div>`).join('')}${canEdit() ? `<textarea data-evidence-input="${t.id}" placeholder="Paste an update, evidence, or document link..."></textarea><div class="button-row"><button class="secondary-button" data-save-evidence="${t.id}">Save evidence</button><button class="secondary-button" data-ai-task="${t.id}">Ask ILMUcode to review</button></div><div class="evidence-upload"><input type="file" data-evidence-file="${t.id}" accept=".pdf,.docx,.txt,.png,.jpg,.jpeg,.webp" aria-label="Evidence file"/><button class="secondary-button" data-upload-evidence="${t.id}">Upload evidence</button></div><div class="add-line"><input data-blocker-input="${t.id}" value="${escapeHtml(t.blocker_note || '')}" placeholder="Blocker note (optional)"/><button data-save-blocker="${t.id}" aria-label="Save blocker note">✓</button></div><label class="check-label"><input type="checkbox" data-teacher-visible="${t.id}" ${t.teacher_visible ? 'checked' : ''}/>Include progress in the next teacher snapshot</label>` : ''}<div class="comment-list">${comments.map((c) => `<p><strong>${escapeHtml(c.author)}</strong>${c.attachment_id ? ` <small>${escapeHtml(c.attachment_name)} · #${c.attachment_id}</small>` : ''} ${escapeHtml(c.content)}</p>`).join('')}</div>${canEdit() ? `${attachmentOptions ? `<label class="field-label">Discussion relates to<select data-discussion-attachment="${t.id}"><option value="">Whole task</option>${attachmentOptions}</select></label>` : ''}<div class="add-line"><input data-comment-input="${t.id}" placeholder="Add a comment"/><button data-add-comment="${t.id}" aria-label="Add comment">＋</button></div>` : ''}<div class="comment-list">${issues.map((i) => `<p><strong>${escapeHtml(i.author)} · ${i.resolved ? 'Resolved' : 'Open issue'}</strong>${i.attachment_id ? ` <small>${escapeHtml(i.attachment_name)} · #${i.attachment_id}</small>` : ''} ${escapeHtml(i.content)} ${canEdit() ? `<button class="subtle-button" data-resolve-issue="${i.id}" data-resolved="${i.resolved ? 0 : 1}">${i.resolved ? 'Reopen' : 'Resolve'}</button>` : ''}</p>`).join('')}</div>${canEdit() ? `<div class="add-line"><input data-issue-input="${t.id}" placeholder="Raise a specific issue"/><button data-add-issue="${t.id}" aria-label="Raise issue">＋</button></div>` : ''}</details>` : ''}
    </article>`;
  }).join('') : '<div class="empty-state"><strong>No tasks yet.</strong><p>Add a task and connect it to the original brief.</p></div>';
  openTaskIds.forEach((id) => { const details = document.getElementById(id)?.querySelector('details'); if (details) details.open = true; });
  $('#resource-list').innerHTML = (current?.resources || []).map((r) => `<div class="resource-item"><a href="${escapeHtml(r.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(r.name)}</a></div>`).join('');
  $('#deliverable-owner').innerHTML = '<option value="">Unassigned</option>' + (current?.members || []).filter((member) => member.role !== 'teacher').map((member) => `<option value="${member.id}">${escapeHtml(member.name)}</option>`).join('');
  $('#deliverable-list').innerHTML = (current?.deliverables || []).length ? current.deliverables.map((item) => `<div class="deliverable-row"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.owner_name || 'Unassigned')} · ${escapeHtml(formatDate(item.due))}</small><input data-deliverable-file="${item.id}" value="${escapeHtml(item.file_ref)}" placeholder="Link to the file (Drive, OneDrive, etc.)" aria-label="File link for ${escapeHtml(item.title)}"/><select data-deliverable-status="${item.id}" aria-label="Status for ${escapeHtml(item.title)}">${['Not started','Ready','Submitted'].map((status) => `<option ${status === item.status ? 'selected' : ''}>${status}</option>`).join('')}</select><button type="button" class="secondary-button" data-save-deliverable="${item.id}">Save</button><div class="deliverable-file-actions"><input type="file" data-deliverable-upload="${item.id}" aria-label="Upload file for ${escapeHtml(item.title)}"/><button type="button" class="secondary-button" data-upload-deliverable="${item.id}">Upload file</button>${item.has_original ? `<button type="button" class="subtle-button" data-download-deliverable="${item.id}">Download ${escapeHtml(item.file_name || 'file')}</button>` : ''}</div></div>`).join('') : '<p class="field-help">No additional files required yet.</p>';
  $('#activity-list').innerHTML = (current?.activity || []).slice(0,8).map((a) => `<div class="resource-item"><span>${escapeHtml(a.author)} · ${escapeHtml(a.action.replaceAll('_',' '))} · ${escapeHtml(a.detail)}</span><small>${new Date(a.created_at*1000).toLocaleDateString('en-MY')}</small></div>`).join('') || '<p class="field-help">Updates will appear here.</p>';
}
function renderCheck() {
  const report = latestSource('report');
  renderDraftEditor('report', report);
  $('#report-history').innerHTML = (current?.sources || []).filter((source) => source.kind === 'report').map((source) => `<button type="button" class="history-row" data-open-source="${source.id}" data-source-kind="report">Version #${source.id} · ${escapeHtml(formatTimestamp(source.created_at))}${source.filename ? ` · ${escapeHtml(source.filename)}` : ''}</button>`).join('') || '<p class="field-help">No saved version yet.</p>';
  $('#check-time').textContent = report ? `Latest saved report: version #${report.id} · ${formatTimestamp(report.created_at)}${report.filename ? ` · ${report.filename}` : ''}` : 'No report version saved yet.';
  $('#report-extraction').textContent = extractionHint(report);
  renderAIAction('final', !canEdit() || pendingRequirementSaves.size > 0 || !current?.final_input_hash || !!readDraft('report') || !!$('#report-file').files.length);
  $('#report-check-hint').textContent = pendingRequirementSaves.size ? 'Saving requirement choices…' : !report ? 'First save a report version to enable the check.' : readDraft('report') || $('#report-file').files.length ? 'Save these changes before checking the latest version.' : !current?.final_input_hash ? 'Confirm at least one report content requirement and save readable report text.' : 'The check will use the latest saved version.';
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
      ? '<strong>Version #' + savedReport.id + ' has not been checked</strong><p>Run the check to compare it with the confirmed requirements.</p>'
      : '<strong>No report version saved</strong><p>Save a report version to start the check.</p>';
    return;
  }
  container.className = '';
  const snapshot = check?.requirements_snapshot ? JSON.parse(check.requirements_snapshot) : current.requirements;
  const coverage = check?.coverage;
  const coverageText = coverage?.status === 'partial' ? 'Some material was missing or only partly readable. Review the listed materials before relying on the check.' : coverage?.status === 'unreadable' ? 'No readable material was verified.' : 'AI cannot confirm visual details, submission or grades.';
  const materialStatus = {full:'Read',partial:'Partly read',unreadable:'Could not read',external:'External link, not read',missing:'Missing file'};
  const materials = (coverage?.materials || []).map((m) => `<li><strong>${escapeHtml(m.title)}</strong><span>${escapeHtml(materialStatus[m.status] || 'Not checked')}${m.reason ? ` · ${escapeHtml(m.reason)}` : ''}</span></li>`).join('');
  container.innerHTML = `<p class="check-model">Checked report version #${check?.source_id || 'unknown'} against requirements version ${escapeHtml((check?.requirements_hash || 'unknown').slice(0,8))} · ${check?.created_at ? formatTimestamp(check.created_at) : 'just now'}. ${escapeHtml(coverageText)}</p>${materials ? `<details class="check-materials" ${coverage.status === 'full' ? '' : 'open'}><summary>Materials checked (${coverage.materials.length})</summary><ul>${materials}</ul></details>` : ''}` + items.map((item) => { const r = snapshot.find((x) => x.id === item.requirement_id); const found = item.status === 'evidence_found' && !item.question; const status = item.status === 'evidence_found' && item.question ? 'needs review' : item.status.replaceAll('_',' '); const review = current?.check_reviews?.find((entry) => entry.check_id === check?.id && entry.requirement_id === item.requirement_id); return `<div class="result-item"><strong>${escapeHtml(r?.text || 'Requirement')}</strong><span class="result-pill ${found ? 'found' : ''}">${escapeHtml(status)}</span>${renderEvidenceCitation(item)}${item.evidence_parts?.length ? `<ol class="evidence-parts">${item.evidence_parts.map((part) => `<li><strong>${escapeHtml(part.text)}</strong>${renderEvidenceCitation(part) || '<p>No verified quote for this part.</p>'}</li>`).join('')}</ol>` : ''}<p>${escapeHtml(item.reason)}</p>${item.question ? `<p><b>Question:</b> ${escapeHtml(item.question)}</p>` : ''}${review ? `<p>Human review: ${escapeHtml(review.decision)} by ${escapeHtml(review.reviewer)}${review.created_at ? ` · ${escapeHtml(formatTimestamp(review.created_at))}` : ''}${review.note ? ` · ${escapeHtml(review.note)}` : ''}</p>` : ''}${canEdit() && check?.id ? `<button type="button" class="secondary-button" data-review-item="${item.requirement_id}" data-check-id="${check.id}">Record human review</button>` : ''}</div>`; }).join('');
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
  $('#submission-history').innerHTML = history.map((item) => `<div class="resource-item"><span>${escapeHtml(item.submitted_by)} · ${escapeHtml(item.submitted_where)}${item.report_id ? ` · Report #${item.report_id}` : ''}${item.receipt_ref ? ` · Receipt: ${escapeHtml(item.receipt_ref)}` : ''}</span><small>${escapeHtml(new Date(item.submitted_at || item.recorded_at * 1000).toLocaleString('en-MY'))}</small></div>`).join('');
  $('#mark-ready').disabled = !canEdit() || current?.role !== 'owner' || blockers.length > 0;
  $('#mark-submitted').disabled = !canEdit() || !['owner','member'].includes(current?.role) || !$('#submission-by').value.trim() || !$('#submission-where').value.trim();
}
async function saveSource(kind) {
  if (!requireProject()) return;
  if (savingSources.has(kind)) return;
  const editor = $(`#${kind}-input`), fileInput = $(`#${kind}-file`), saveButton = $(`#save-${kind}`);
  const text = editor.value.trim();
  const file = fileInput.files[0];
  if (!text && !file) return toast('Choose a file or paste the instructions first.');
  const body = new FormData(); body.append('kind',kind); body.append('expected_source_id',String(file ? fileInput.dataset.baseId ?? latestSource(kind)?.id ?? 0 : readDraft(kind)?.baseId ?? latestSource(kind)?.id ?? 0)); if (file) body.append('file',file); else body.append('text',text);
  savingSources.add(kind); editor.readOnly = true; fileInput.disabled = true; saveButton.disabled = true;
  const label = saveButton.textContent; saveButton.textContent = 'Saving…';
  try {
    const result = await api(`/projects/${currentId}/sources`, {method:'POST',body});
    fileInput.value = ''; delete fileInput.dataset.baseId;
    if ($(`#${fileInput.id}-name`)) $(`#${fileInput.id}-name`).textContent = kind === 'brief' ? '' : fileHint;
    if (kind === 'brief') $('#brief-dropzone').classList.remove('has-file');
    clearDraft(kind);
    await loadCurrent();
    if (kind === 'brief') $('#brief-edit').open = false;
    toast(result.extraction_status === 'unavailable' ? `Original saved as version #${result.id}. Paste readable text to continue.` : `${kind === 'brief' ? 'Brief' : kind === 'report' ? 'Report' : 'Teacher update'} saved as version #${result.id}.`);
  } catch (error) {
    if (error.status === 409) { await loadCurrent(); draftStatus(kind, latestSource(kind)); }
    throw error;
  } finally {
    savingSources.delete(kind); editor.readOnly = !canEdit(); fileInput.disabled = !canEdit(); saveButton.disabled = !canEdit(); saveButton.textContent = label;
  }
}
async function handle(action) { try { await action(); } catch (error) { toast(error.message); } }
document.addEventListener('click', (event) => {
  if (event.target.closest('#notification-toggle')) { const panel = $('#notification-panel'); panel.hidden = !panel.hidden; $('#notification-toggle').setAttribute('aria-expanded', String(!panel.hidden)); return; }
  const notification = event.target.closest('[data-notification-project]');
  if (notification) { closeNotifications(); handle(async () => { const id = Number(notification.dataset.notificationProject); if (!projects.some((project) => project.id === id) || (id !== currentId && !allowProjectSwitch())) return; currentId = id; await loadCurrent(); navigate(notification.dataset.notificationKind === 'issue' || notification.dataset.notificationKind === 'task' ? 'tasks' : 'project'); }); return; }
  if (!event.target.closest('#notification-panel')) closeNotifications();
  if (event.target.closest('[data-set-project-deadline]')) { $('#manage-project').click(); return; }
  if (event.target.closest('[data-open-requirement]')) { const details = $('.requirement-add'); details.open = true; $('#new-requirement').focus(); return; }
  const draftAction = event.target.closest('[data-draft-action]');
  if (draftAction && canEdit()) { const {draftAction:action,draftKind:kind} = draftAction.dataset; const source = latestSource(kind); if (!source) return; if (action === 'compare') { document.querySelector(`[data-open-source="${source.id}"]`)?.click(); return; } const draft = readDraft(kind); if (draft) writeDraft(kind,draft.value,source.id); const file = $(`#${kind}-file`); if (file.files.length) file.dataset.baseId = String(source.id); draftStatus(kind,source); toast('Draft kept. Save to create a new version; the previous team version remains in history.'); return; }
  const filePicker = event.target.closest('[data-pick-file]'); if (filePicker && canEdit()) { document.getElementById(filePicker.dataset.pickFile)?.click(); return; }
  const authButton = event.target.closest('[data-auth]'); if (authButton) { showAuth(authButton.dataset.auth); return; }
  const sourceButton = event.target.closest('[data-open-source]'); if (sourceButton) { const source = current?.sources?.find((item) => item.id === Number(sourceButton.dataset.openSource)); if (source) { $('#source-history-title').textContent = `${source.kind === 'report' ? 'Report' : source.kind === 'announcement' ? 'Teacher update' : 'Brief'} version #${source.id}${source.filename ? ` · ${source.filename}` : ''}`; $('#source-history-content').value = source.content; $('#download-source').hidden = !source.has_original; $('#download-source').dataset.sourceId = source.id; $('#source-history-dialog').showModal(); if (sourceButton.dataset.evidencePosition !== undefined) { const input = $('#source-history-content'); const start = Number(sourceButton.dataset.evidencePosition), end = Number(sourceButton.dataset.evidenceEnd); input.focus(); input.setSelectionRange(start,end); } } return; }
  const reviewButton = event.target.closest('[data-review-item]'); if (reviewButton) { const form = $('#review-form'); form.reset(); form.elements.decision.value = ''; form.dataset.projectId = String(currentId); form.dataset.checkId = reviewButton.dataset.checkId; form.dataset.requirementId = reviewButton.dataset.reviewItem; $('#review-dialog').showModal(); return; }
  const saveDeliverable = event.target.closest('[data-save-deliverable]'); if (saveDeliverable) handle(async () => { const id = Number(saveDeliverable.dataset.saveDeliverable), item = current.deliverables.find((entry) => entry.id === id); await api(`/projects/${currentId}/deliverables/${id}`, {method:'PATCH',body:json({title:item.title,owner_id:item.owner_id,due:item.due,file_ref:item.has_original ? item.file_ref : document.querySelector(`[data-deliverable-file="${id}"]`).value.trim(),status:document.querySelector(`[data-deliverable-status="${id}"]`).value})}); await loadCurrent(); toast('Deliverable updated.'); });
  const uploadDeliverable = event.target.closest('[data-upload-deliverable]'); if (uploadDeliverable) handle(async () => { const id = Number(uploadDeliverable.dataset.uploadDeliverable), file = document.querySelector(`[data-deliverable-upload="${id}"]`).files[0]; if (!file) return toast('Choose a file first.'); const body = new FormData(); body.append('file', file); await api(`/projects/${currentId}/deliverables/${id}/file`, {method:'POST',body}); await loadCurrent(); toast('Deliverable file uploaded. Mark it ready when checked.'); });
  const downloadDeliverable = event.target.closest('[data-download-deliverable]'); if (downloadDeliverable) handle(async () => { const id = Number(downloadDeliverable.dataset.downloadDeliverable), item = current.deliverables.find((entry) => entry.id === id); const response = await fetch(`/api/projects/${currentId}/deliverables/${id}/file`, {credentials:'same-origin'}); if (!response.ok) throw new Error('Could not download the deliverable file.'); const url = URL.createObjectURL(await response.blob()); const link = document.createElement('a'); link.href = url; link.download = item.file_name || `deliverable-${id}`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); });
  const nav = event.target.closest('[data-view],[data-go]'); if (nav) navigate(nav.dataset.view || nav.dataset.go);
  const projectLink = event.target.closest('[data-open-project],[data-open-upcoming-project]'); if (projectLink) handle(async () => { const id = Number(projectLink.dataset.openProject || projectLink.dataset.openUpcomingProject); if (!projects.some((project) => project.id === id) || (id !== currentId && !allowProjectSwitch())) return; currentId = id; await loadCurrent(); navigate(projectLink.dataset.openUpcomingProject ? 'tasks' : 'project'); });
  const close = event.target.closest('[data-close]'); if (close) { document.getElementById(close.dataset.close).close(); return; }
  const remove = event.target.closest('[data-remove-requirement]'); if (remove) handle(async () => { await api(`/projects/${currentId}/requirements/${remove.dataset.removeRequirement}`,{method:'DELETE'}); await loadCurrent(); });
  const edit = event.target.closest('[data-edit-requirement]'); if (edit) handle(async () => { const r = current.requirements.find((x) => x.id === Number(edit.dataset.editRequirement)); const changed = prompt('Edit requirement',r.text); if (changed?.trim()) { await api(`/projects/${currentId}/requirements/${r.id}`,{method:'PATCH',body:json({text:changed.trim(),confirmed:!!r.confirmed})}); await loadCurrent(); } });
  const submitTask = event.target.closest('[data-submit-task]'); if (submitTask) handle(async () => { const task = current.tasks.find((t) => t.id === Number(submitTask.dataset.submitTask)); if (!task) return; submitTask.disabled = true; try { await api(`/projects/${currentId}/tasks/${task.id}`,{method:'PATCH',body:json({status:'Submitted',expected_updated_at:task.updated_at})}); await loadCurrent(); toast('Contribution submitted. The report is not submitted.'); } finally { submitTask.disabled = false; } });
  const evidence = event.target.closest('[data-save-evidence]'); if (evidence) handle(async () => { const id = Number(evidence.dataset.saveEvidence); const value = document.querySelector(`[data-evidence-input="${id}"]`).value.trim(); if (!value) return toast('Add evidence first.'); const task = current.tasks.find((t) => t.id === id); const combined = [task?.evidence?.trim(),value].filter(Boolean).join('\n\n'); await api(`/projects/${currentId}/tasks/${id}`,{method:'PATCH',body:json({evidence:combined,expected_updated_at:task.updated_at})}); await loadCurrent(); toast('Evidence shared with your team.'); });
  const upload = event.target.closest('[data-upload-evidence]'); if (upload) handle(async () => { const id = Number(upload.dataset.uploadEvidence); const file = document.querySelector(`[data-evidence-file="${id}"]`).files[0]; if (!file) return toast('Choose an evidence file first.'); upload.disabled = true; try { const body = new FormData(); body.append('file',file); const attachment = await api(`/projects/${currentId}/tasks/${id}/evidence-file`,{method:'POST',body}); await loadCurrent(); toast(attachment.extraction_status === 'unavailable' ? 'Original saved. Paste readable evidence if you want AI to review it.' : attachment.extraction_status === 'partial' ? 'Evidence saved. Review the unreadable parts manually.' : 'Evidence file added to the task.'); } finally { upload.disabled = false; } });
  const comment = event.target.closest('[data-add-comment]'); if (comment) handle(async () => { const id = Number(comment.dataset.addComment); const value = document.querySelector(`[data-comment-input="${id}"]`).value.trim(); if (!value) return; await api(`/projects/${currentId}/tasks/${id}/comments`,{method:'POST',body:json({content:value,attachment_id:Number($(`[data-discussion-attachment="${id}"]`)?.value) || null})}); await loadCurrent(); });
  const issue = event.target.closest('[data-add-issue]'); if (issue) handle(async () => { const id = Number(issue.dataset.addIssue); const value = document.querySelector(`[data-issue-input="${id}"]`).value.trim(); if (!value) return; await api(`/projects/${currentId}/tasks/${id}/issues`,{method:'POST',body:json({content:value,attachment_id:Number($(`[data-discussion-attachment="${id}"]`)?.value) || null})}); await loadCurrent(); toast('Issue shared with the team.'); });
  const resolve = event.target.closest('[data-resolve-issue]'); if (resolve) handle(async () => { await api(`/projects/${currentId}/issues/${resolve.dataset.resolveIssue}`,{method:'PATCH',body:json({resolved:resolve.dataset.resolved === '1'})}); await loadCurrent(); });
  const blocker = event.target.closest('[data-save-blocker]'); if (blocker) handle(async () => { const id = Number(blocker.dataset.saveBlocker); const value = document.querySelector(`[data-blocker-input="${id}"]`).value.trim(); const task = current.tasks.find((entry) => entry.id === id); await api(`/projects/${currentId}/tasks/${id}`,{method:'PATCH',body:json({blocker_note:value,expected_updated_at:task.updated_at})}); await loadCurrent(); toast('Blocker note saved.'); });
  const aiTask = event.target.closest('[data-ai-task]'); if (aiTask) handle(async () => { aiTask.disabled = true; try { const form = new FormData(); form.append('kind','task'); form.append('task_id',aiTask.dataset.aiTask); const result = await api(`/projects/${currentId}/checks`,{method:'POST',body:form}); const lines = result.items.map((i) => `${i.status.replaceAll('_',' ')}: ${i.reason}${i.question ? ` Question: ${i.question}` : ''}`).join('\n\n'); alert(lines || 'No results returned.'); await loadCurrent(); } finally { aiTask.disabled = false; } });
  const removeMember = event.target.closest('[data-remove-member]'); if (removeMember) handle(async () => { const id = Number(removeMember.dataset.removeMember); const member = current.members.find((m) => m.id === id); if (!member || !confirm(`Remove ${member.name} from this project? Their assigned tasks will become unassigned.`)) return; await api(`/projects/${currentId}/members/${id}`,{method:'DELETE'}); await loadCurrent(); renderManageMembers(); toast('Member removed.'); });
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !$('#notification-panel').hidden) { closeNotifications(); $('#notification-toggle').focus(); } });
document.addEventListener('change', (event) => {
  if (event.target.id === 'requirement-source') event.target.dataset.touched = 'true';
  if (event.target.id === 'project-switcher') handle(async () => { if (event.target.value === 'new') { event.target.value = String(currentId); if (allowProjectSwitch()) $('#project-dialog').showModal(); return; } if (!allowProjectSwitch()) { event.target.value = String(currentId); return; } currentId = Number(event.target.value); await loadCurrent(); navigate('project'); });
  if (event.target.dataset.confirm) handle(async () => { const r = current.requirements.find((x) => x.id === Number(event.target.dataset.confirm)); const checkbox = event.target; pendingRequirementSaves.add(r.id); checkbox.disabled = true; $('#requirements-count').textContent = 'Saving requirement choices…'; try { await api(`/projects/${currentId}/requirements/${r.id}`,{method:'PATCH',body:json({text:r.text,confirmed:checkbox.checked})}); await loadCurrent(); } finally { pendingRequirementSaves.delete(r.id); checkbox.disabled = false; renderAll(); } });
  if (event.target.dataset.status) handle(async () => { const id = Number(event.target.dataset.status), task = current.tasks.find((entry) => entry.id === id); await api(`/projects/${currentId}/tasks/${id}`,{method:'PATCH',body:json({status:event.target.value,expected_updated_at:task.updated_at})}); await loadCurrent(); });
  if (event.target.dataset.merged) handle(async () => { const id = Number(event.target.dataset.merged), task = current.tasks.find((entry) => entry.id === id); await api(`/projects/${currentId}/tasks/${id}`,{method:'PATCH',body:json({merged_to_report:event.target.checked,expected_updated_at:task.updated_at})}); await loadCurrent(); toast(event.target.checked ? 'Marked as merged into the main report.' : 'Marked as not yet merged.'); });
  if (event.target.dataset.taskOwner) handle(async () => { const id = Number(event.target.dataset.taskOwner), task = current.tasks.find((entry) => entry.id === id); await api(`/projects/${currentId}/tasks/${id}`,{method:'PATCH',body:json({owner_id:event.target.value ? Number(event.target.value) : null,expected_updated_at:task.updated_at})}); await loadCurrent(); toast('Task owner updated.'); });
  if (event.target.dataset.teacherVisible) handle(async () => { const id = Number(event.target.dataset.teacherVisible), task = current.tasks.find((entry) => entry.id === id); await api(`/projects/${currentId}/tasks/${id}`,{method:'PATCH',body:json({teacher_visible:event.target.checked,expected_updated_at:task.updated_at})}); await loadCurrent(); });
  const fileKind = draftKinds.find((kind) => event.target.id === `${kind}-file`);
  if (fileKind) { const selected = event.target.files[0]; event.target.dataset.baseId = String(latestSource(fileKind)?.id || 0); const label = $(`#${event.target.id}-name`); if (label) label.textContent = selected?.name ? `Selected: ${selected.name} · Text recognition runs after saving.` : fileKind === 'brief' ? '' : fileHint; if (fileKind === 'brief') $('#brief-dropzone').classList.toggle('has-file', !!selected); draftStatus(fileKind,latestSource(fileKind)); if (fileKind === 'report') renderCheck(); }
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
    if (file.files.length) {
      file.value = '';
      if ($(`#${kind}-file-name`)) $(`#${kind}-file-name`).textContent = kind === 'brief' ? '' : fileHint;
      if (kind === 'brief') $('#brief-dropzone').classList.remove('has-file');
    }
    const input = $(`#${kind}-input`), source = latestSource(kind), existing = readDraft(kind);
    if (kind !== 'announcement' && input.value === (source?.content || '')) clearDraft(kind);
    else if (kind === 'announcement' && !input.value) clearDraft(kind);
    else writeDraft(kind, input.value, existing?.baseId ?? source?.id ?? 0);
    draftStatus(kind, source);
    if (kind === 'report') renderCheck();
  });
});
window.addEventListener('beforeunload', (event) => { if (draftKinds.some((kind) => $(`#${kind}-file`).files.length)) { event.preventDefault(); event.returnValue = ''; } });
$('#login-tab').addEventListener('click', () => setAuthMode('login'));
$('#register-tab').addEventListener('click', () => setAuthMode('register'));
$('#auth-back').addEventListener('click', showLanding);
$('#auth-password-toggle').addEventListener('click', () => setAuthPasswordVisibility($('#auth-password').type === 'password'));
$('#auth-form').addEventListener('submit', (event) => { event.preventDefault(); handle(async () => { const data = new FormData(event.currentTarget); $('#auth-error').textContent = ''; try { await api(`/auth/${authMode}`,{method:'POST',body:json({name:data.get('name') || '',email:data.get('email'),password:data.get('password')})}); user = await api('/auth/me'); showApp(); await loadProjects(); navigate('overview'); } catch (error) { $('#auth-error').textContent = error.message; } }); });
$('#google-login').addEventListener('click', (event) => { if (!googleAvailable) { event.preventDefault(); $('#auth-error').textContent = 'Google login is not configured yet. Use your email and password for now.'; } });
const signOut = () => handle(async () => { await api('/auth/logout',{method:'POST'}); user = null; projects = []; current = null; showLanding(); });
$('#logout-button').addEventListener('click', signOut);
$('#sidebar-collapse').addEventListener('click', () => setSidebarCollapsed(!$('#app-shell').classList.contains('sidebar-collapsed')));
$('#welcome-signout').addEventListener('click', signOut);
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
  navigate('project');
  toast('You joined the project.');
}); });
$('#welcome-invite').addEventListener('input', () => $('#welcome-invite').setCustomValidity(''));
$('#assistant-toggle').addEventListener('click', () => { $('.sidebar').classList.remove('open'); $('#menu-toggle').setAttribute('aria-expanded','false'); const panel = $('#assistant-panel'); panel.hidden = !panel.hidden; $('#assistant-toggle').setAttribute('aria-expanded', String(!panel.hidden)); if (!panel.hidden && current) $('#assistant-question').focus(); });
$('#assistant-close').addEventListener('click', () => { $('#assistant-panel').hidden = true; $('#assistant-toggle').setAttribute('aria-expanded', 'false'); (window.matchMedia('(max-width: 780px)').matches ? $('#menu-toggle') : $('#assistant-toggle')).focus(); });
$('#assistant-form').addEventListener('submit', (event) => { event.preventDefault(); askAssistant($('#assistant-question').value); });
$('#assistant-suggestions').addEventListener('click', (event) => { const button = event.target.closest('[data-assistant-question]'); if (button && !button.disabled) askAssistant(button.dataset.assistantQuestion); });
$('#assistant-messages').addEventListener('click', (event) => { const link = event.target.closest('[data-assistant-ref-type]'); if (link) openAssistantReference(link.dataset.assistantRefType, Number(link.dataset.assistantRefId)); });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !$('#assistant-panel').hidden) { $('#assistant-panel').hidden = true; $('#assistant-toggle').setAttribute('aria-expanded', 'false'); (window.matchMedia('(max-width: 780px)').matches ? $('#menu-toggle') : $('#assistant-toggle')).focus(); } });
$('#menu-toggle').addEventListener('click', () => { const expanded = $('.sidebar').classList.toggle('open'); $('#menu-toggle').setAttribute('aria-expanded',String(expanded)); if (expanded) $('.sidebar .nav-item[aria-current=page]:not([hidden])')?.focus(); });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && $('.sidebar').classList.contains('open') && !document.querySelector('dialog[open]')) { $('.sidebar').classList.remove('open'); $('#menu-toggle').setAttribute('aria-expanded','false'); $('#menu-toggle').focus(); } });
document.addEventListener('pointerdown', (event) => { if ($('.sidebar').classList.contains('open') && !event.target.closest('.sidebar,#menu-toggle')) { $('.sidebar').classList.remove('open'); $('#menu-toggle').setAttribute('aria-expanded','false'); } });
$('#new-project-button').addEventListener('click', () => $('#project-dialog').showModal());
$('#workspace-empty').addEventListener('click', () => $('#project-dialog').showModal());
$('#workspace-create').addEventListener('click', () => $('#project-dialog').showModal());
$('#hero-open').addEventListener('click', () => $('#project-dialog').showModal());
$('#new-task-button').addEventListener('click', () => { if (requireProject()) { if ((current?.members || []).filter((m) => m.role !== 'teacher').length === 1) $('#task-owner').value = String(user.id); $('#task-dialog').showModal(); } });
$('#project-form').elements.timezone.value = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
$('#project-form').addEventListener('submit', (event) => { event.preventDefault(); handle(async () => { const form = event.currentTarget, data = new FormData(form); const result = await api('/projects',{method:'POST',body:json({name:data.get('name'),course:data.get('course'),deadline:data.get('deadline'),timezone:data.get('timezone')})}); $('#project-dialog').close(); form.reset(); form.elements.timezone.value = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; await loadProjects(result.id); navigate('brief'); toast('Project created. Add the assignment brief, then invite your team.'); }); });
$('#task-form').addEventListener('submit', (event) => { event.preventDefault(); handle(async () => { const form = event.currentTarget, data = new FormData(form); if (current?.requirements?.some((r) => r.active && r.confirmed) && !data.getAll('requirement_ids').length && !confirm('This task is not linked to a brief requirement. Add it anyway?')) return; await api(`/projects/${currentId}/tasks`,{method:'POST',body:json({title:data.get('title'),owner_id:data.get('owner_id') ? Number(data.get('owner_id')) : null,participant_ids:data.getAll('participant_ids').map(Number),requirement_ids:data.getAll('requirement_ids').map(Number),due:data.get('due'),blocker_note:data.get('blocker_note') || '',teacher_visible:data.has('teacher_visible')})}); $('#task-dialog').close(); form.reset(); await loadCurrent(); toast('Task added for your team.'); }); });
$('#save-brief').addEventListener('click', () => handle(() => saveSource('brief')));
$('#save-announcement').addEventListener('click', () => handle(() => saveSource('announcement')));
$('#save-report').addEventListener('click', () => handle(() => saveSource('report')));
$('#extract-requirements').addEventListener('click', () => {
  const sourceId = $('#extract-source').value;
  if (!requireProject() || !sourceId || !canEdit()) return;
  runAIAction('extract', async (projectId) => {
    const result = await api(`/projects/${projectId}/requirements/suggest?source_id=${encodeURIComponent(sourceId)}`,{method:'POST'});
    const logistics = result.skipped_logistics ? ' Submission dates belong in Manage project, not the report checklist.' : '';
    return result.added ? `${result.added} new suggestions${result.partial ? ' from the readable portion' : ''}. Confirm them against the original.${logistics}` : `No new supported suggestions. Review the checklist or add a requirement manually.${logistics}`;
  });
});
async function addRequirementFromInput() { if (!requireProject()) return; const input = $('#new-requirement'); if (!input.value.trim()) return; await api(`/projects/${currentId}/requirements`,{method:'POST',body:json({text:input.value.trim(),source_id:$('#requirement-source').value ? Number($('#requirement-source').value) : null,supersedes_id:$('#requirement-supersedes').value ? Number($('#requirement-supersedes').value) : null})}); input.value = ''; await loadCurrent(); }
$('#add-requirement').addEventListener('click', () => handle(addRequirementFromInput));
$('#new-requirement').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); handle(addRequirementFromInput); } });
$('#add-deliverable').addEventListener('click', () => handle(async () => { if (!requireProject()) return; const title = $('#deliverable-title').value.trim(); if (!title) return toast('Name the deliverable first.'); await api(`/projects/${currentId}/deliverables`,{method:'POST',body:json({title,owner_id:$('#deliverable-owner').value ? Number($('#deliverable-owner').value) : null,due:$('#deliverable-due').value})}); $('#deliverable-title').value = ''; $('#deliverable-due').value = ''; await loadCurrent(); toast('Deliverable added.'); }));
$('#add-resource').addEventListener('click', () => handle(async () => { if (!requireProject()) return; const name = $('#resource-name').value.trim(), url = $('#resource-url').value.trim(); if (!name || !/^https?:\/\//i.test(url)) return toast('Enter a name and an http(s) link.'); await api(`/projects/${currentId}/resources`,{method:'POST',body:json({name,url,teacher_visible:$('#resource-teacher-visible').checked})}); $('#resource-name').value = ''; $('#resource-url').value = ''; $('#resource-teacher-visible').checked = false; await loadCurrent(); toast('Document link shared with your team.'); }));
$('#run-check').addEventListener('click', () => {
  if (!requireProject() || !canEdit()) return;
  if (readDraft('report') || $('#report-file').files.length) return toast('Save the current report draft or file before checking.');
  const report = latestSource('report'), inputHash = current.final_input_hash;
  if (!report || !inputHash) return toast('Save a readable report and confirm the requirements before checking.');
  runAIAction('final', async (projectId) => {
    const body = new FormData(); body.append('kind','final'); body.append('expected_source_id',String(report.id)); body.append('expected_input_hash',inputHash);
    await api(`/projects/${projectId}/checks`,{method:'POST',body});
    return `Check finished for report #${report.id}. Review its evidence and materials.`;
  });
});
$('#submission-where').closest('label').insertAdjacentHTML('afterend', '<label>When was it submitted? <span class="field-help">Optional</span><input id="submission-at" type="datetime-local"/></label>');
async function markSubmission(status) { if (!requireProject()) return; if (status === 'Ready' && (readDraft('report') || $('#report-file').files.length)) return toast('Save the current report first.'); const submittedAt = $('#submission-at').value ? new Date($('#submission-at').value).toISOString() : ''; await api(`/projects/${currentId}/submission`,{method:'POST',body:json({status,submitted_by:$('#submission-by').value.trim(),submitted_where:$('#submission-where').value.trim(),submitted_at:submittedAt,receipt_ref:$('#submission-receipt').value.trim(),submitted_at:$('#submission-when').value ? new Date($('#submission-when').value).toISOString() : '',edition_id:Number($('#submission-edition').value) || null})}); if (status === 'Submitted') { $('#submission-by').value = ''; $('#submission-where').value = ''; $('#submission-at').value = ''; $('#submission-receipt').value = ''; $('#submission-when').value = ''; $('#submission-edition').value = ''; } await loadCurrent(); toast(status === 'Submitted' ? 'Actual hand-in recorded with its report version.' : 'Project marked ready for submission.'); }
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
$('#invite-teacher').addEventListener('click', () => handle(async () => { if (current?.role !== 'owner') return; const email = prompt('Teacher email (they must create an account first)'); if (!email?.trim()) return; await api(`/projects/${currentId}/teacher-invite`,{method:'POST',body:json({email:email.trim()})}); await loadCurrent(); toast('Teacher added to this project.'); }));
function renderManageMembers() { $('#manage-members').innerHTML = (current?.members || []).map((m) => `<div class="resource-item"><span>${escapeHtml(m.name)} · ${escapeHtml(m.role)}</span>${m.role !== 'owner' ? `<button type="button" class="subtle-button" data-remove-member="${m.id}">Remove</button>` : ''}</div>`).join(''); $('#transfer-owner').innerHTML = '<option value="">Choose team member</option>' + (current?.members || []).filter((m) => m.role === 'member').map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join(''); }
$('#manage-project').addEventListener('click', () => { if (current?.role !== 'owner') return; const form = $('#manage-form'); form.elements.name.value = current.name; form.elements.course.value = current.course || ''; form.elements.deadline.value = current.deadline || ''; form.elements.timezone.value = current.timezone || 'UTC'; renderManageMembers(); form.querySelector('[type="submit"]').disabled = !!current.archived_at; $('#manage-dialog').showModal(); });
$('#manage-form').addEventListener('submit', (event) => { event.preventDefault(); handle(async () => { const form = event.currentTarget, data = new FormData(form); await api(`/projects/${currentId}`,{method:'PATCH',body:json({name:data.get('name'),course:data.get('course'),deadline:data.get('deadline'),timezone:data.get('timezone')})}); await loadProjects(currentId); $('#manage-dialog').close(); toast('Project details saved.'); }); });
$('#rotate-invite').addEventListener('click', () => handle(async () => { if (!confirm('Reset the invite link? The old link will stop working.')) return; await api(`/projects/${currentId}/rotate-invite`,{method:'POST'}); await loadCurrent(); toast('Invite link reset. Copy the new link from the overview.'); }));
$('#transfer-owner-button').addEventListener('click', () => handle(async () => { const id = Number($('#transfer-owner').value); if (!id) return toast('Choose a team member first.'); const name = current.members.find((m) => m.id === id)?.name; if (!confirm(`Transfer project ownership to ${name}?`)) return; await api(`/projects/${currentId}/owner`,{method:'POST',body:json({user_id:id})}); $('#manage-dialog').close(); await loadCurrent(); toast(`Ownership transferred to ${name}.`); }));
$('#leave-project').addEventListener('click', () => handle(async () => { if (!requireProject()) return; if (current.role === 'owner') return toast('Transfer ownership to a team member before leaving.'); if (!confirm(`Leave ${current.name}? Your assigned tasks will become unassigned.`)) return; await api(`/projects/${currentId}/leave`,{method:'POST'}); await loadProjects(); navigate('overview'); toast('You left the project.'); }));
$('#task-search').addEventListener('input', renderTasks);
$('#export-calendar').addEventListener('click', () => { if (!requireProject()) return; const esc = (s) => String(s || '').replaceAll('\\','\\\\').replaceAll('\n','\\n').replaceAll(',','\\,').replaceAll(';','\\;'); const events = current.tasks.filter((t) => /^\d{4}-\d{2}-\d{2}$/.test(t.due)).map((t) => { const start = t.due.replaceAll('-',''); const end = new Date(`${t.due}T12:00:00`); end.setDate(end.getDate()+1); const finish = `${end.getFullYear()}${String(end.getMonth()+1).padStart(2,'0')}${String(end.getDate()).padStart(2,'0')}`; return `BEGIN:VEVENT\r\nUID:threadline-task-${t.id}@local\r\nDTSTART;VALUE=DATE:${start}\r\nDTEND;VALUE=DATE:${finish}\r\nSUMMARY:${esc(t.title)}\r\nEND:VEVENT`; }).join('\r\n'); const content = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Threadline//Group Project//EN\r\n${events}\r\nEND:VCALENDAR\r\n`; const url = URL.createObjectURL(new Blob([content],{type:'text/calendar'})); const a = document.createElement('a'); a.href = url; a.download = `threadline-${currentId}.ics`; a.click(); setTimeout(() => URL.revokeObjectURL(url),1000); });
async function start() {
  try { const health = await api('/health'); googleAvailable = !!health.google_login_configured; microsoftAvailable = !!health.microsoft_login_configured; $('#microsoft-login').hidden = !microsoftAvailable; $('#google-login').setAttribute('aria-disabled', String(!googleAvailable)); $('#google-login-note').hidden = googleAvailable; $('#ai-status').textContent = health.ilmu_configured ? '✦ ILMUcode connected' : '✦ ILMUcode setup needed'; } catch { googleAvailable = false; }
  const params = new URLSearchParams(location.search);
  const authMessage = () => {
    const error = params.get('auth_error');
    if (error === 'microsoft_link_required') return 'Sign in to Threadline first, then connect Microsoft in My profile.';
    if (error === 'microsoft_link_conflict') return 'That Microsoft account cannot be linked here. Check which account you selected.';
    if (error === 'microsoft_failed') return 'Microsoft sign-in could not be verified. Please try again.';
    if (error === 'microsoft_cancelled') return 'Microsoft sign-in did not finish. Your school may require admin approval.';
    return params.get('auth_error') === 'google_link_required' ? 'This email already has a Threadline account. Sign in with its password, then choose Connect Google in your profile.' : params.get('auth_error') === 'google_failed' ? 'Google sign-in could not be verified. Please try again.' : 'Google sign-in was cancelled. Please try again.';
  };
  try { user = await api('/auth/me'); showApp(); await loadProjects(); const savedView = sessionStorage.getItem(`threadline-view-${user.id}`); if ((params.has('google_linked') || params.has('microsoft_linked')) || savedView === 'profile') navigate('profile'); else if (current && ['project','brief','tasks','check','teacher'].includes(savedView)) navigate(savedView); if ((params.has('google_linked') || params.has('microsoft_linked')) || params.has('auth_error')) { toast((params.has('google_linked') || params.has('microsoft_linked')) ? 'Account connected. You can use it to sign in next time.' : authMessage()); history.replaceState(null, '', location.pathname); } }
  catch { showLanding(); if (params.has('auth_error')) { showAuth(); $('#auth-error').textContent = authMessage(); params.delete('auth_error'); history.replaceState(null, '', location.pathname + (params.size ? `?${params}` : '')); } }
}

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
function searchCurrentProject() {
  const box = $('#project-search-results');
  const query = $('#project-search-input').value.trim().toLocaleLowerCase();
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
  box.innerHTML = matches.length ? matches.slice(0,30).map((hit) => `<button type="button" class="search-result" data-search-view="${hit.where}" data-search-item="${hit.item}"><small>${escapeHtml(hit.group)}</small><strong>${escapeHtml(hit.title)}</strong></button>`).join('') + (matches.length > 30 ? '<p class="field-help">Showing the first 30 results. Refine your search.</p>' : '') : '<p class="field-help">No matching requirements, tasks or documents.</p>';
}
$('#project-search-button')?.addEventListener('click', () => {
  if (!current || current.role === 'teacher') return;
  $('#project-search-input').value = ''; searchCurrentProject(); $('#project-search-dialog').showModal(); $('#project-search-input').focus();
});
$('#project-search-input').addEventListener('input', searchCurrentProject);
$('#project-search-results').addEventListener('click', (event) => {
  const button = event.target.closest('[data-search-view]');
  if (!button || current?.role === 'teacher') return;
  const {searchView:view, searchItem:id} = button.dataset;
  $('#project-search-dialog').close();
  if (view === 'source') {
    const source = current?.sources?.find((s) => s.id === Number(id));
    if (source) { navigate(source.kind === 'report' ? 'check' : 'brief'); document.querySelector(`[data-open-source="${id}"]`)?.click(); }
    return;
  }
  navigate(view === 'brief' ? 'brief' : 'tasks');
  if (view === 'tasks') { $('#task-search').value = ''; renderTasks(); }
  const node = view === 'brief' ? $(`#requirement-${id}`) : view === 'tasks' ? $(`#task-${id}`) : view === 'resources' ? $('#resource-list') : $('#deliverable-list');
  requestAnimationFrame(() => { if (node) { node.tabIndex = -1; node.focus({preventScroll:true}); node.scrollIntoView({block:'center'}); } });
});

start();
setInterval(() => { if (!user || document.visibilityState !== 'visible' || document.querySelector('dialog[open]') || (document.activeElement?.closest('#app-shell') && document.activeElement?.matches('input,textarea,select'))) return; loadCurrent().catch(() => loadProjects().then(() => navigate('overview')).catch(() => {})); }, 15000);
