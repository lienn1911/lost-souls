const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const formatDate = (value) => value ? new Date(`${value}T12:00:00`).toLocaleDateString('en-MY', {day:'numeric',month:'short',year:'numeric'}) : 'No due date';
let user = null, projects = [], current = null, currentId = null, authMode = 'login', activeView = 'overview';
let toastTimer;
function toast(message) { const el = $('#toast'); el.textContent = message; el.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 3600); }
async function api(path, options = {}) {
  const init = { credentials: 'same-origin', ...options };
  if (init.body && !(init.body instanceof FormData)) init.headers = { 'Content-Type': 'application/json', ...(init.headers || {}) };
  const response = await fetch(`/api${path}`, init);
  let data; try { data = await response.json(); } catch { data = {}; }
  if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `Request failed (${response.status})`);
  return data;
}
const json = (value) => JSON.stringify(value);
function canEdit() { return current && current.role !== 'teacher'; }
function requireProject() { if (!current) { toast('Create or join a project first.'); return false; } return true; }
function showLanding() { $('#landing-page').hidden = false; $('#auth-screen').hidden = true; $('#app-shell').hidden = true; scrollTo({top:0}); }
function showAuth(mode = 'login') { setAuthMode(mode); $('#landing-page').hidden = true; $('#auth-screen').hidden = false; $('#app-shell').hidden = true; scrollTo({top:0}); }
function showApp() { $('#landing-page').hidden = true; $('#auth-screen').hidden = true; $('#app-shell').hidden = false; $('#sidebar-name').textContent = user.name; $('#sidebar-initial').textContent = user.name[0].toUpperCase(); $('#top-initial').textContent = user.name[0].toUpperCase(); }
function setAuthMode(mode) { authMode = mode; $('#login-tab').classList.toggle('active', mode === 'login'); $('#register-tab').classList.toggle('active', mode === 'register'); $('#auth-name-wrap').hidden = mode !== 'register'; $('#auth-submit').textContent = mode === 'login' ? 'Sign in' : 'Create account'; $('#auth-error').textContent = ''; }
async function loadProjects(preferredId) {
  projects = await api('/projects');
  const invite = new URLSearchParams(location.search).get('invite');
  if (invite) {
    try { const joined = await api(`/join/${encodeURIComponent(invite)}`, {method:'POST'}); preferredId = joined.project_id; projects = await api('/projects'); history.replaceState(null, '', location.pathname); toast('You joined the project.'); }
    catch (error) { toast(error.message); }
  }
  currentId = preferredId && projects.some((p) => p.id === Number(preferredId)) ? Number(preferredId) : projects[0]?.id || null;
  await loadCurrent();
}
async function loadCurrent() { current = currentId ? await api(`/projects/${currentId}`) : null; renderAll(); }
function navigate(view) { activeView = view; document.querySelectorAll('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${view}`)); document.querySelectorAll('.nav-item').forEach((el) => el.classList.toggle('active', el.dataset.view === view)); $('.sidebar').classList.remove('open'); scrollTo({top:0,behavior:'smooth'}); }
function renderAll() { renderOverview(); renderBrief(); renderTasks(); renderCheck(); $('#sidebar-role').textContent = current?.role === 'teacher' ? 'Invited teacher' : 'Project member'; document.querySelectorAll('#new-task-button,#save-brief,#extract-requirements,#add-requirement,#save-report,#run-check,#add-resource').forEach((el) => { el.disabled = !canEdit(); }); }
function renderOverview() {
  $('#view-overview').classList.toggle('has-project', !!current);
  $('#project-switcher').innerHTML = projects.map((p) => `<option value="${p.id}" ${p.id === currentId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('') || '<option value="">No projects yet</option>';
  $('#breadcrumb-project').textContent = current?.name || 'Your projects'; $('#hero-title').textContent = current?.name || 'Start your first project'; $('#hero-course').textContent = current?.course || 'Group project'; $('#hero-deadline').textContent = current?.deadline ? `Due ${formatDate(current.deadline)}` : 'No deadline set';
  $('#hero-open').textContent = current ? 'Open project' : 'Create project';
  $('#share-strip').hidden = !current || current.role === 'teacher';
  $('#invite-teacher').hidden = current?.role !== 'owner';
  $('#manage-project').hidden = current?.role !== 'owner';
  const tasks = current?.tasks || [], requirements = current?.requirements || [];
  $('#stat-requirements').textContent = requirements.length; $('#stat-progress').textContent = tasks.filter((t) => t.status === 'In progress').length; $('#stat-attention').textContent = tasks.filter((t) => !t.owner_id && !t.owner_name || t.status === 'Blocked').length; $('#stat-completed').textContent = tasks.filter((t) => t.status === 'Submitted').length;
  const today = new Date();
  const urgency = (t) => { if (t.status === 'Submitted') return null; if (t.status === 'Blocked') return 'Blocked'; if (!t.owner_name) return 'Unowned'; if (t.due) { const days = Math.ceil((new Date(`${t.due}T12:00:00`) - today) / 86400000); if (days < 0) return 'Overdue'; if (days <= 2) return 'Due soon'; } return t.status === 'In progress' ? 'In progress' : null; };
  const next = tasks.filter((t) => urgency(t)).sort((a,b) => (a.due || '9999').localeCompare(b.due || '9999')).slice(0,4);
  $('#up-next-list').innerHTML = next.length ? next.map((t) => { const label = urgency(t); return `<div class="next-item"><span>☷</span><div><strong>${escapeHtml(t.title)}</strong><small>${escapeHtml(t.owner_name || 'Unassigned')} · ${formatDate(t.due)}</small></div><span class="status-pill ${['Blocked','Overdue'].includes(label) ? 'blocked' : ['Unowned','Due soon'].includes(label) ? 'unowned' : ''}">${escapeHtml(label)}</span></div>`; }).join('') : '<div class="empty-state"><strong>Nothing needs attention yet.</strong><p>Create a task to get started.</p></div>';
}
function renderBrief() {
  const brief = current?.sources?.find((s) => s.kind === 'brief');
  $('#brief-input').value = brief?.content || '';
  const requirements = current?.requirements || [];
  $('#requirements-count').textContent = `${requirements.length} items`;
  $('#requirements-list').innerHTML = requirements.length ? requirements.map((r) => `<div class="requirement-item"><input type="checkbox" data-confirm="${r.id}" ${r.confirmed ? 'checked' : ''} ${!canEdit() ? 'disabled' : ''} aria-label="Confirm requirement"/><div><strong>${escapeHtml(r.text)}</strong><small>${escapeHtml(r.source_quote ? `Source: “${r.source_quote.slice(0,120)}”` : 'Added manually')}</small></div>${canEdit() ? `<button class="icon-button" data-edit-requirement="${r.id}" title="Edit requirement">✎</button><button class="icon-button" data-remove-requirement="${r.id}" title="Remove requirement">×</button>` : ''}</div>`).join('') : '<div class="empty-state"><span>▤</span><strong>No requirements yet.</strong><p>Add the original brief, then ask ILMUcode to extract them.</p></div>';
  $('#task-requirement').innerHTML = '<option value="">No requirement selected</option>' + requirements.filter((r) => r.confirmed).map((r) => `<option value="${r.id}">${escapeHtml(r.text.slice(0,75))}</option>`).join('');
  $('#task-owner').innerHTML = '<option value="">Unassigned</option>' + (current?.members || []).filter((m) => m.role !== 'teacher').map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join('');
  $('#task-participants').innerHTML = (current?.members || []).filter((m) => m.role !== 'teacher').map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join('');
}
function renderTasks() {
  const tasks = current?.tasks || [];
  $('#task-count-all').textContent = tasks.length; $('#task-count-working').textContent = tasks.filter((t) => t.status === 'In progress').length; $('#task-count-blocked').textContent = tasks.filter((t) => t.status === 'Blocked' || !t.owner_name).length;
  const query = $('#task-search').value.trim().toLowerCase();
  const visible = query ? tasks.filter((t) => `${t.title} ${t.evidence || ''} ${t.owner_name || ''}`.toLowerCase().includes(query)) : tasks;
  $('#task-list').innerHTML = visible.length ? visible.map((t) => {
    const linked = current?.requirements?.find((r) => r.id === t.requirement_id); const comments = (current?.comments || []).filter((c) => c.task_id === t.id); const issues = (current?.issues || []).filter((i) => i.task_id === t.id);
    const taskCheck = current?.checks?.find((c) => c.kind === 'task' && c.task_id === t.id);
    const taskItems = taskCheck && !taskCheck.stale ? JSON.parse(taskCheck.result_json) : [];
    const dueDay = t.due ? new Date(`${t.due}T12:00:00`) : null;
    const daysLeft = dueDay ? Math.ceil((dueDay - new Date()) / 86400000) : null;
    const dueLabel = t.status !== 'Submitted' && daysLeft !== null && daysLeft < 0 ? 'Overdue' : t.status !== 'Submitted' && daysLeft !== null && daysLeft <= 2 ? 'Due soon' : '';
    return `<article class="task-card">
      <div class="task-card-top"><div><h3>${escapeHtml(t.title)}</h3><small>${linked ? `Linked to: ${escapeHtml(linked.text)}` : 'No linked requirement'}</small></div></div>
      <div class="task-card-body">${canEdit() ? `<select data-status="${t.id}" aria-label="Task status">${['Not started','In progress','Blocked','Submitted'].map((s) => `<option ${s === t.status ? 'selected' : ''}>${s}</option>`).join('')}</select><select data-task-owner="${t.id}" aria-label="Task owner"><option value="">Unassigned</option>${(current?.members || []).filter((m) => m.role !== 'teacher').map((m) => `<option value="${m.id}" ${m.id === t.owner_id ? 'selected' : ''}>${escapeHtml(m.name)}</option>`).join('')}</select>` : `<span class="status-pill">${escapeHtml(t.status)}</span><span class="owner-pill">${escapeHtml(t.owner_name || 'Unassigned')}</span>`}${t.participants?.length ? `<span class="owner-pill">With ${escapeHtml(t.participants.map((p) => p.name).join(', '))}</span>` : ''}<span class="due-pill">◷ ${formatDate(t.due)}</span>${dueLabel ? `<span class="status-pill ${dueLabel === 'Overdue' ? 'blocked' : 'unowned'}">${dueLabel}</span>` : ''}</div>
      ${t.blocker_note ? `<p class="evidence-text">Blocker: ${escapeHtml(t.blocker_note)}</p>` : ''}
      ${canEdit() ? `<details><summary>Evidence & discussion (${comments.length + issues.filter((i) => !i.resolved).length})</summary><p class="evidence-text">${escapeHtml(t.evidence || 'No evidence added yet.')}</p>${taskCheck?.stale ? '<p class="field-help">Evidence changed since the last AI check. Run it again.</p>' : taskItems.map((i) => `<div class="task-ai-result"><b>ILMUcode: ${escapeHtml(i.status.replaceAll('_',' '))}</b><p>${escapeHtml(i.reason)}</p>${i.question ? `<p>Question: ${escapeHtml(i.question)}</p>` : ''}</div>`).join('')}<textarea data-evidence-input="${t.id}" placeholder="Paste an update, evidence, or document link..."></textarea><div class="button-row"><button class="secondary-button" data-save-evidence="${t.id}">Save evidence</button><button class="secondary-button" data-ai-task="${t.id}">Ask ILMUcode to review</button></div><div class="evidence-upload"><input type="file" data-evidence-file="${t.id}" accept=".pdf,.docx,.txt,.png,.jpg,.jpeg,.webp" aria-label="Evidence file"/><button class="secondary-button" data-upload-evidence="${t.id}">Upload evidence</button></div><div class="add-line"><input data-blocker-input="${t.id}" value="${escapeHtml(t.blocker_note || '')}" placeholder="Blocker note (optional)"/><button data-save-blocker="${t.id}" aria-label="Save blocker note">✓</button></div><label class="check-label"><input type="checkbox" data-teacher-visible="${t.id}" ${t.teacher_visible ? 'checked' : ''}/>Show progress to invited teacher</label><div class="comment-list">${comments.map((c) => `<p><strong>${escapeHtml(c.author)}</strong> ${escapeHtml(c.content)}</p>`).join('')}</div><div class="add-line"><input data-comment-input="${t.id}" placeholder="Add a comment"/><button data-add-comment="${t.id}" aria-label="Add comment">＋</button></div><div class="comment-list">${issues.map((i) => `<p><strong>${escapeHtml(i.author)} · ${i.resolved ? 'Resolved' : 'Open issue'}</strong> ${escapeHtml(i.content)} <button class="subtle-button" data-resolve-issue="${i.id}" data-resolved="${i.resolved ? 0 : 1}">${i.resolved ? 'Reopen' : 'Resolve'}</button></p>`).join('')}</div><div class="add-line"><input data-issue-input="${t.id}" placeholder="Raise a specific issue"/><button data-add-issue="${t.id}" aria-label="Raise issue">＋</button></div></details>` : ''}
    </article>`;
  }).join('') : '<div class="empty-state"><strong>No tasks yet.</strong><p>Add a task and connect it to the original brief.</p></div>';
  $('#resource-list').innerHTML = (current?.resources || []).map((r) => `<div class="resource-item"><a href="${escapeHtml(r.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(r.name)}</a></div>`).join('');
  $('#activity-list').innerHTML = (current?.activity || []).slice(0,8).map((a) => `<div class="resource-item"><span>${escapeHtml(a.author)} · ${escapeHtml(a.action.replaceAll('_',' '))} · ${escapeHtml(a.detail)}</span><small>${new Date(a.created_at*1000).toLocaleDateString('en-MY')}</small></div>`).join('') || '<p class="field-help">Updates will appear here.</p>';
}
function renderCheck() {
  const report = current?.sources?.find((s) => s.kind === 'report');
  $('#report-input').value = report?.content || '';
  $('#check-time').textContent = report ? `Latest saved version: ${new Date(report.created_at*1000).toLocaleString('en-MY')}${report.filename ? ` · ${report.filename}` : ''}` : 'No report version saved yet.';
  const check = current?.checks?.find((c) => c.kind === 'final');
  if (check?.stale || (check && report && check.source_id !== report.id)) {
    $('#check-results').className = 'empty-state';
    $('#check-results').innerHTML = '<strong>Inputs changed since this check.</strong><p>Run the final check again for the current report and requirements.</p>';
  } else {
    showCheck(check ? JSON.parse(check.result_json) : null, check?.model, check?.created_at);
  }
}
function showCheck(items, model, checkedAt) {
  const container = $('#check-results');
  if (!items) { container.className = 'empty-state'; container.innerHTML = '<span>✳</span><strong>Ready when your draft is.</strong><p>Save a report version and run an ILMUcode check.</p>'; return; }
  container.className = '';
  container.innerHTML = `<p class="check-model">Checked ${checkedAt ? new Date(checkedAt * 1000).toLocaleString('en-MY') : 'just now'} with ${escapeHtml(model || 'ILMUcode')}. Review the source evidence yourself.</p>` + items.map((item) => { const r = current.requirements.find((x) => x.id === item.requirement_id); const found = item.status === 'evidence_found'; return `<div class="result-item"><strong>${escapeHtml(r?.text || 'Requirement')}</strong><span class="result-pill ${found ? 'found' : ''}">${escapeHtml(item.status.replaceAll('_',' '))}</span>${item.evidence_quote ? `<p>Report evidence: “${escapeHtml(item.evidence_quote)}”</p>` : ''}<p>${escapeHtml(item.reason)}</p>${item.question ? `<p><b>Question:</b> ${escapeHtml(item.question)}</p>` : ''}</div>`; }).join('');
}
async function saveSource(kind) {
  if (!requireProject()) return;
  const text = $(`#${kind === 'brief' ? 'brief' : 'report'}-input`).value.trim();
  const file = $(`#${kind === 'brief' ? 'brief' : 'report'}-file`).files[0];
  if (!text && !file) return toast('Paste text or choose a file first.');
  const body = new FormData(); body.append('kind',kind); if (file) body.append('file',file); else body.append('text',text);
  const result = await api(`/projects/${currentId}/sources`, {method:'POST',body});
  const fileInput = $(`#${kind === 'brief' ? 'brief' : 'report'}-file`);
  fileInput.value = '';
  $(`#${fileInput.id}-name`).textContent = 'Maximum file size: 10 MB.';
  await loadCurrent(); toast(`${kind === 'brief' ? 'Brief' : 'Report'} saved. ${result.filename ? `Read ${result.filename}.` : ''}`);
}
async function handle(action) { try { await action(); } catch (error) { toast(error.message); } }
document.addEventListener('click', (event) => {
  const authButton = event.target.closest('[data-auth]'); if (authButton) { showAuth(authButton.dataset.auth); return; }
  const nav = event.target.closest('[data-view],[data-go]'); if (nav) navigate(nav.dataset.view || nav.dataset.go);
  const close = event.target.closest('[data-close]'); if (close) { document.getElementById(close.dataset.close).close(); return; }
  const remove = event.target.closest('[data-remove-requirement]'); if (remove) handle(async () => { await api(`/projects/${currentId}/requirements/${remove.dataset.removeRequirement}`,{method:'DELETE'}); await loadCurrent(); });
  const edit = event.target.closest('[data-edit-requirement]'); if (edit) handle(async () => { const r = current.requirements.find((x) => x.id === Number(edit.dataset.editRequirement)); const changed = prompt('Edit requirement',r.text); if (changed?.trim()) { await api(`/projects/${currentId}/requirements/${r.id}`,{method:'PATCH',body:json({text:changed.trim(),confirmed:!!r.confirmed})}); await loadCurrent(); } });
  const evidence = event.target.closest('[data-save-evidence]'); if (evidence) handle(async () => { const id = Number(evidence.dataset.saveEvidence); const value = document.querySelector(`[data-evidence-input="${id}"]`).value.trim(); if (!value) return toast('Add evidence first.'); const task = current.tasks.find((t) => t.id === id); const combined = [task?.evidence?.trim(),value].filter(Boolean).join('\n\n'); await api(`/projects/${currentId}/tasks/${id}`,{method:'PATCH',body:json({evidence:combined})}); await loadCurrent(); toast('Evidence shared with your team.'); });
  const upload = event.target.closest('[data-upload-evidence]'); if (upload) handle(async () => { const id = Number(upload.dataset.uploadEvidence); const file = document.querySelector(`[data-evidence-file="${id}"]`).files[0]; if (!file) return toast('Choose an evidence file first.'); upload.disabled = true; try { const body = new FormData(); body.append('file',file); await api(`/projects/${currentId}/tasks/${id}/evidence-file`,{method:'POST',body}); await loadCurrent(); toast('Evidence file added to the task.'); } finally { upload.disabled = false; } });
  const comment = event.target.closest('[data-add-comment]'); if (comment) handle(async () => { const id = Number(comment.dataset.addComment); const value = document.querySelector(`[data-comment-input="${id}"]`).value.trim(); if (!value) return; await api(`/projects/${currentId}/tasks/${id}/comments`,{method:'POST',body:json({content:value})}); await loadCurrent(); });
  const issue = event.target.closest('[data-add-issue]'); if (issue) handle(async () => { const id = Number(issue.dataset.addIssue); const value = document.querySelector(`[data-issue-input="${id}"]`).value.trim(); if (!value) return; await api(`/projects/${currentId}/tasks/${id}/issues`,{method:'POST',body:json({content:value})}); await loadCurrent(); toast('Issue shared with the team.'); });
  const resolve = event.target.closest('[data-resolve-issue]'); if (resolve) handle(async () => { await api(`/projects/${currentId}/issues/${resolve.dataset.resolveIssue}`,{method:'PATCH',body:json({resolved:resolve.dataset.resolved === '1'})}); await loadCurrent(); });
  const blocker = event.target.closest('[data-save-blocker]'); if (blocker) handle(async () => { const id = Number(blocker.dataset.saveBlocker); const value = document.querySelector(`[data-blocker-input="${id}"]`).value.trim(); await api(`/projects/${currentId}/tasks/${id}`,{method:'PATCH',body:json({blocker_note:value})}); await loadCurrent(); toast('Blocker note saved.'); });
  const aiTask = event.target.closest('[data-ai-task]'); if (aiTask) handle(async () => { aiTask.disabled = true; try { const form = new FormData(); form.append('kind','task'); form.append('task_id',aiTask.dataset.aiTask); const result = await api(`/projects/${currentId}/checks`,{method:'POST',body:form}); const lines = result.items.map((i) => `${i.status.replaceAll('_',' ')}: ${i.reason}${i.question ? ` Question: ${i.question}` : ''}`).join('\n\n'); alert(lines || 'No results returned.'); await loadCurrent(); } finally { aiTask.disabled = false; } });
  const removeMember = event.target.closest('[data-remove-member]'); if (removeMember) handle(async () => { const id = Number(removeMember.dataset.removeMember); const member = current.members.find((m) => m.id === id); if (!member || !confirm(`Remove ${member.name} from this project? Their assigned tasks will become unassigned.`)) return; await api(`/projects/${currentId}/members/${id}`,{method:'DELETE'}); await loadCurrent(); renderManageMembers(); toast('Member removed.'); });
});
document.addEventListener('change', (event) => {
  if (event.target.id === 'project-switcher') handle(async () => { currentId = Number(event.target.value); await loadCurrent(); navigate('overview'); });
  if (event.target.dataset.confirm) handle(async () => { const r = current.requirements.find((x) => x.id === Number(event.target.dataset.confirm)); await api(`/projects/${currentId}/requirements/${r.id}`,{method:'PATCH',body:json({text:r.text,confirmed:event.target.checked})}); await loadCurrent(); });
  if (event.target.dataset.status) handle(async () => { await api(`/projects/${currentId}/tasks/${event.target.dataset.status}`,{method:'PATCH',body:json({status:event.target.value})}); await loadCurrent(); });
  if (event.target.dataset.taskOwner) handle(async () => { await api(`/projects/${currentId}/tasks/${event.target.dataset.taskOwner}`,{method:'PATCH',body:json({owner_id:event.target.value ? Number(event.target.value) : null})}); await loadCurrent(); toast('Task owner updated.'); });
  if (event.target.dataset.teacherVisible) handle(async () => { await api(`/projects/${currentId}/tasks/${event.target.dataset.teacherVisible}`,{method:'PATCH',body:json({teacher_visible:event.target.checked})}); await loadCurrent(); });
  if (event.target.id === 'brief-file' || event.target.id === 'report-file') { $(`#${event.target.id}-name`).textContent = event.target.files[0]?.name || 'Maximum file size: 10 MB.'; }
});
['brief','report'].forEach((kind) => {
  $(`#${kind}-input`).addEventListener('input', () => {
    const file = $(`#${kind}-file`);
    if (file.files.length) {
      file.value = '';
      $(`#${kind}-file-name`).textContent = 'Maximum file size: 10 MB.';
    }
  });
});
$('#login-tab').addEventListener('click', () => setAuthMode('login'));
$('#register-tab').addEventListener('click', () => setAuthMode('register'));
$('#auth-back').addEventListener('click', showLanding);
$('#auth-form').addEventListener('submit', (event) => { event.preventDefault(); handle(async () => { const data = new FormData(event.currentTarget); $('#auth-error').textContent = ''; try { user = await api(`/auth/${authMode}`,{method:'POST',body:json({name:data.get('name') || '',email:data.get('email'),password:data.get('password')})}); showApp(); await loadProjects(); } catch (error) { $('#auth-error').textContent = error.message; } }); });
$('#logout-button').addEventListener('click', () => handle(async () => { await api('/auth/logout',{method:'POST'}); user = null; projects = []; current = null; showLanding(); }));
$('#menu-toggle').addEventListener('click', () => $('.sidebar').classList.toggle('open'));
$('#new-project-button').addEventListener('click', () => $('#project-dialog').showModal());
$('#hero-open').addEventListener('click', () => current ? navigate('brief') : $('#project-dialog').showModal());
$('#new-task-button').addEventListener('click', () => { if (requireProject()) $('#task-dialog').showModal(); });
$('#project-form').addEventListener('submit', (event) => { event.preventDefault(); handle(async () => { const form = event.currentTarget, data = new FormData(form); const result = await api('/projects',{method:'POST',body:json({name:data.get('name'),course:data.get('course'),deadline:data.get('deadline')})}); $('#project-dialog').close(); form.reset(); await loadProjects(result.id); navigate('brief'); toast('Project created. Invite your team from the overview.'); }); });
$('#task-form').addEventListener('submit', (event) => { event.preventDefault(); handle(async () => { const form = event.currentTarget, data = new FormData(form); await api(`/projects/${currentId}/tasks`,{method:'POST',body:json({title:data.get('title'),owner_id:data.get('owner_id') ? Number(data.get('owner_id')) : null,participant_ids:data.getAll('participant_ids').map(Number),requirement_id:data.get('requirement') ? Number(data.get('requirement')) : null,due:data.get('due'),blocker_note:data.get('blocker_note') || '',teacher_visible:data.has('teacher_visible')})}); $('#task-dialog').close(); form.reset(); await loadCurrent(); toast('Task added for your team.'); }); });
$('#save-brief').addEventListener('click', () => handle(() => saveSource('brief')));
$('#save-report').addEventListener('click', () => handle(() => saveSource('report')));
$('#extract-requirements').addEventListener('click', () => handle(async () => { if (!requireProject()) return; const button = $('#extract-requirements'); button.disabled = true; try { const result = await api(`/projects/${currentId}/requirements/suggest`,{method:'POST'}); await loadCurrent(); toast(`ILMUcode suggested ${result.added} source-linked requirements. Please review them.`); } finally { button.disabled = false; } }));
$('#add-requirement').addEventListener('click', () => handle(async () => { if (!requireProject()) return; const input = $('#new-requirement'); if (!input.value.trim()) return; await api(`/projects/${currentId}/requirements`,{method:'POST',body:json({text:input.value.trim()})}); input.value = ''; await loadCurrent(); }));
$('#add-resource').addEventListener('click', () => handle(async () => { if (!requireProject()) return; const name = $('#resource-name').value.trim(), url = $('#resource-url').value.trim(); if (!name || !/^https?:\/\//i.test(url)) return toast('Enter a name and an http(s) link.'); await api(`/projects/${currentId}/resources`,{method:'POST',body:json({name,url,teacher_visible:$('#resource-teacher-visible').checked})}); $('#resource-name').value = ''; $('#resource-url').value = ''; $('#resource-teacher-visible').checked = false; await loadCurrent(); toast('Document link shared with your team.'); }));
$('#run-check').addEventListener('click', () => handle(async () => { if (!requireProject()) return; const button = $('#run-check'); button.disabled = true; try { const body = new FormData(); body.append('kind','final'); const result = await api(`/projects/${currentId}/checks`,{method:'POST',body}); await loadCurrent(); showCheck(result.items,result.model); toast('ILMUcode check complete. Review its evidence.'); } finally { button.disabled = false; } }));
$('#copy-invite').addEventListener('click', () => handle(async () => { if (!requireProject()) return; const url = `${location.origin}${location.pathname}?invite=${encodeURIComponent(current.invite_code)}`; await navigator.clipboard.writeText(url); toast('Invitation link copied.'); }));
$('#export-backup').addEventListener('click', () => { if (!requireProject()) return; const data = {...current,exported_at:new Date().toISOString()}; delete data.invite_code; const url = URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'})); const a = document.createElement('a'); a.href = url; a.download = `threadline-project-${currentId}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url),1000); });
$('#invite-teacher').addEventListener('click', () => handle(async () => { if (current?.role !== 'owner') return; const email = prompt('Teacher email (they must create an account first)'); if (!email?.trim()) return; await api(`/projects/${currentId}/teacher-invite`,{method:'POST',body:json({email:email.trim()})}); await loadCurrent(); toast('Teacher added to this project.'); }));
function renderManageMembers() { $('#manage-members').innerHTML = (current?.members || []).map((m) => `<div class="resource-item"><span>${escapeHtml(m.name)} · ${escapeHtml(m.role)}</span>${m.role !== 'owner' ? `<button type="button" class="subtle-button" data-remove-member="${m.id}">Remove</button>` : ''}</div>`).join(''); }
$('#manage-project').addEventListener('click', () => { if (current?.role !== 'owner') return; const form = $('#manage-form'); form.elements.name.value = current.name; form.elements.course.value = current.course || ''; form.elements.deadline.value = current.deadline || ''; renderManageMembers(); $('#manage-dialog').showModal(); });
$('#manage-form').addEventListener('submit', (event) => { event.preventDefault(); handle(async () => { const form = event.currentTarget, data = new FormData(form); await api(`/projects/${currentId}`,{method:'PATCH',body:json({name:data.get('name'),course:data.get('course'),deadline:data.get('deadline')})}); await loadProjects(currentId); $('#manage-dialog').close(); toast('Project details saved.'); }); });
$('#rotate-invite').addEventListener('click', () => handle(async () => { if (!confirm('Reset the invite link? The old link will stop working.')) return; await api(`/projects/${currentId}/rotate-invite`,{method:'POST'}); await loadCurrent(); toast('Invite link reset. Copy the new link from the overview.'); }));
$('#task-search').addEventListener('input', renderTasks);
$('#export-calendar').addEventListener('click', () => { if (!requireProject()) return; const esc = (s) => String(s || '').replaceAll('\\','\\\\').replaceAll('\n','\\n').replaceAll(',','\\,').replaceAll(';','\\;'); const events = current.tasks.filter((t) => /^\d{4}-\d{2}-\d{2}$/.test(t.due)).map((t) => { const start = t.due.replaceAll('-',''); const end = new Date(`${t.due}T12:00:00`); end.setDate(end.getDate()+1); const finish = `${end.getFullYear()}${String(end.getMonth()+1).padStart(2,'0')}${String(end.getDate()).padStart(2,'0')}`; return `BEGIN:VEVENT\r\nUID:threadline-task-${t.id}@local\r\nDTSTART;VALUE=DATE:${start}\r\nDTEND;VALUE=DATE:${finish}\r\nSUMMARY:${esc(t.title)}\r\nEND:VEVENT`; }).join('\r\n'); const content = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Threadline//Group Project//EN\r\n${events}\r\nEND:VCALENDAR\r\n`; const url = URL.createObjectURL(new Blob([content],{type:'text/calendar'})); const a = document.createElement('a'); a.href = url; a.download = `threadline-${currentId}.ics`; a.click(); setTimeout(() => URL.revokeObjectURL(url),1000); });
async function start() { try { user = await api('/auth/me'); showApp(); await loadProjects(); const health = await api('/health'); $('#ai-status').textContent = health.ilmu_configured ? '✦ ILMUcode connected' : '✦ ILMUcode setup needed'; } catch { showLanding(); } }
start();
