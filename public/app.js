(() => {
  const API = (window.NAZARK_CONFIG?.API_BASE || '').replace(/\/$/, '');
  const $ = (id) => document.getElementById(id);
  const state = { token: localStorage.getItem('nazark_token') || '', user: null, chats: [], activeChat: null, model: 'qwen2.5:1.5b', busy: false };
  const authView = $('auth-view'), chatView = $('chat-view'), composerWrap = $('composer-wrap'), adminView = $('admin-view');
  function show(el, yes = true) { el.classList.toggle('hidden', !yes); }
  function msg(el, text, good = false) { el.textContent = text || ''; el.style.color = good ? 'var(--green)' : 'var(--red)'; }
  async function api(path, options = {}) {
    const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}), ...(options.headers || {}) };
    let response;
    try { response = await fetch(API + path, { ...options, headers }); }
    catch { throw new Error('Не вдалося з’єднатися з API-сервером. Перевір адресу сервера та його доступність.'); }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Помилка сервера (${response.status})`);
    return data;
  }
  function setAuthMode(mode) {
    if (mode === 'register') resetRegistration();
    document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === mode));
    show($('login-form'), mode === 'login'); show($('register-form'), mode === 'register'); msg($('auth-message'), '');
  }
  document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => setAuthMode(b.dataset.tab)));
  $('login-form').addEventListener('submit', async e => {
    e.preventDefault(); const f = new FormData(e.currentTarget); const button = e.currentTarget.querySelector('button'); button.disabled = true; msg($('auth-message'), 'Входимо…', true);
    try { const data = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ login: f.get('login'), password: f.get('password') }) }); state.token = data.token; localStorage.setItem('nazark_token', state.token); await loadApp(); }
    catch (err) { msg($('auth-message'), err.message); } finally { button.disabled = false; }
  });
  let verifiedInviteCode = '';
  function resetRegistration() {
    verifiedInviteCode = '';
    $('register-form').reset();
    show($('invite-step'), true); show($('details-step'), false);
  }
  $('verify-invite').addEventListener('click', async () => {
    const code = $('register-form').elements.code.value.trim();
    if (!code) { msg($('auth-message'), 'Спочатку введи код запрошення.'); return; }
    const button = $('verify-invite'); button.disabled = true; msg($('auth-message'), 'Перевіряємо код…', true);
    try {
      await api('/api/auth/check-invite', { method: 'POST', body: JSON.stringify({ code }) });
      verifiedInviteCode = code; show($('invite-step'), false); show($('details-step'), true);
      $('register-form').elements.username.required = true;
      $('register-form').elements.email.required = true;
      $('register-form').elements.password.required = true;
      msg($('auth-message'), 'Код правильний. Заповни дані акаунта.', true);
    } catch (err) { msg($('auth-message'), err.message); }
    finally { button.disabled = false; }
  });
  $('back-to-code').addEventListener('click', () => { resetRegistration(); msg($('auth-message'), 'Введи код запрошення.'); });
  $('register-form').addEventListener('submit', async e => {
    e.preventDefault(); if (!verifiedInviteCode) { msg($('auth-message'), 'Спочатку підтверди код запрошення.'); return; }
    const f = new FormData(e.currentTarget); const button = e.currentTarget.querySelector('#details-step button[type="submit"]'); button.disabled = true; msg($('auth-message'), 'Створюємо акаунт…', true);
    try {
      await api('/api/auth/register', { method: 'POST', body: JSON.stringify({ code: verifiedInviteCode, username: f.get('username'), email: f.get('email'), password: f.get('password') }) });
      resetRegistration(); setAuthMode('login'); msg($('auth-message'), 'Акаунт створено. Тепер увійди.', true);
    } catch (err) { msg($('auth-message'), err.message); } finally { button.disabled = false; }
  });
  async function checkHealth() {
    try { const h = await api('/api/health'); $('top-status').textContent = h.ollama ? '● Сервер та Ollama онлайн' : '● API онлайн · Ollama недоступна'; $('top-status').style.color = h.ollama ? 'var(--green)' : '#e8b86a'; $('side-account').innerHTML = `<span class="status-dot"></span><span>${h.ollama ? 'Сервер AI онлайн' : 'Ollama недоступна'}</span>`; }
    catch { $('top-status').textContent = '● API-сервер недоступний'; $('top-status').style.color = 'var(--red)'; $('side-account').textContent = 'Сервер недоступний'; }
  }
  async function loadApp() {
    try { const data = await api('/api/auth/me'); state.user = data.user; }
    catch { state.token = ''; localStorage.removeItem('nazark_token'); state.user = null; }
    const logged = !!state.user; show(authView, !logged); show(chatView, logged); show(composerWrap, logged); show($('logout'), logged); show($('profile-button'), logged);
    $('side-user').textContent = logged ? `${state.user.username}${state.user.role === 'admin' ? ' · адміністратор' : ''}` : 'Гість';
    if (!logged) { show(adminView, false); return; }
    await Promise.all([loadChats(), loadModels()]);
    if (state.user.role === 'admin') { show(adminView, true); await loadUsers(); } else show(adminView, false);
  }
  async function loadModels() {
    try { const d = await api('/api/models'); const sel = $('model-select'); sel.innerHTML = ''; (d.models || []).forEach(m => { const o = document.createElement('option'); o.value = m.name; o.textContent = m.name; sel.append(o); }); if (!d.models?.length) throw new Error('Немає моделей'); if (![...sel.options].some(o => o.value === state.model)) state.model = d.models[0].name; sel.value = state.model; sel.disabled = false; }
    catch { $('model-select').innerHTML = '<option>Ollama недоступна</option>'; $('model-select').disabled = true; }
  }
  $('model-select').addEventListener('change', e => state.model = e.target.value);
  async function loadChats() {
    try { const d = await api('/api/chats'); state.chats = d.chats || []; renderChats(); if (state.activeChat && state.chats.some(c => c.id === state.activeChat)) await loadMessages(state.activeChat); else if (state.chats.length) await openChat(state.chats[0].id); else clearConversation(); }
    catch (e) { msg($('chat-error'), e.message); }
  }
  function renderChats() {
    const list = $('chat-list'); list.replaceChildren(); state.chats.forEach(c => { const el = document.createElement('div'); el.className = 'chat-item' + (c.id === state.activeChat ? ' active' : ''); el.textContent = c.title; el.title = c.title; el.addEventListener('click', () => openChat(c.id)); list.append(el); });
  }
  function clearConversation() { state.activeChat = null; $('messages').replaceChildren(); show($('welcome'), true); renderChats(); }
  async function createChat() {
    const d = await api('/api/chats', { method: 'POST', body: '{}' }); state.chats.unshift(d.chat); state.activeChat = d.chat.id; $('messages').replaceChildren(); show($('welcome'), true); renderChats(); $('prompt').focus();
  }
  async function openChat(id) { state.activeChat = id; renderChats(); await loadMessages(id); }
  async function loadMessages(id) {
    const d = await api(`/api/chats/${id}/messages`); const box = $('messages'); box.replaceChildren(); (d.messages || []).forEach(m => addMessage(m.role, m.content)); show($('welcome'), !(d.messages || []).length); box.scrollTop = box.scrollHeight;
  }
  function addMessage(role, content) {
    const box = $('messages'); const wrap = document.createElement('article'); wrap.className = `msg ${role === 'user' ? 'user' : 'assistant'}`;
    const inner = document.createElement('div'); const who = document.createElement('div'); who.className = 'who'; who.textContent = role === 'user' ? state.user.username : 'Nazark AI';
    const bubble = document.createElement('div'); bubble.className = 'bubble'; bubble.textContent = content;
    inner.append(who, bubble); wrap.append(inner); box.append(wrap); show($('welcome'), false); box.scrollTop = box.scrollHeight; return bubble;
  }
  $('new-chat').addEventListener('click', async () => { if (!state.user) return; try { await createChat(); } catch (e) { msg($('chat-error'), e.message); } });
  document.querySelectorAll('.suggestion').forEach(b => b.addEventListener('click', () => { $('prompt').value = b.textContent; $('prompt').focus(); }));
  $('composer').addEventListener('submit', async e => {
    e.preventDefault(); if (state.busy) return; const content = $('prompt').value.trim(); if (!content) return;
    state.busy = true; $('send').disabled = true; msg($('chat-error'), '');
    try {
      if (!state.activeChat) await createChat();
      addMessage('user', content); $('prompt').value = '';
      const pending = addMessage('assistant', 'Думаю…');
      const data = await api(`/api/chats/${state.activeChat}/messages`, { method: 'POST', body: JSON.stringify({ content, model: state.model }) });
      pending.textContent = data.message.content; await loadChats(); $('messages').scrollTop = $('messages').scrollHeight;
    } catch (err) { msg($('chat-error'), err.message); const pending = $('messages').lastElementChild; if (pending?.classList.contains('assistant')) pending.remove(); }
    finally { state.busy = false; $('send').disabled = false; $('prompt').focus(); }
  });
  $('prompt').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('composer').requestSubmit(); } });
  $('logout').addEventListener('click', async () => { try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); } catch {} state.token = ''; localStorage.removeItem('nazark_token'); state.user = null; state.activeChat = null; await loadApp(); });
  $('profile-button').addEventListener('click', () => { if (state.user?.role === 'admin') { show(adminView, !adminView.classList.contains('hidden')); adminView.scrollIntoView({ behavior: 'smooth' }); } else alert(`Акаунт: ${state.user?.username}\nПошта: ${state.user?.email}`); });
  $('create-invite').addEventListener('click', async () => {
    const b = $('create-invite'); b.disabled = true; show($('invite-result'), false);
    try { const d = await api('/api/admin/invites', { method: 'POST', body: '{}' }); const box = $('invite-result'); box.replaceChildren(); const p = document.createElement('p'); p.textContent = 'Передай цей код запрошеній людині. Він діє 7 днів і може бути використаний один раз.'; const code = document.createElement('div'); code.className = 'invite-code'; code.textContent = d.code; const copy = document.createElement('button'); copy.className = 'copy-btn'; copy.textContent = 'Копіювати код'; copy.addEventListener('click', async () => { await navigator.clipboard.writeText(d.code); copy.textContent = 'Скопійовано'; }); box.append(p, code, copy); show(box, true); }
    catch (e) { const box = $('invite-result'); box.textContent = e.message; show(box, true); }
    finally { b.disabled = false; }
  });
  async function loadUsers() {
    try { const d = await api('/api/admin/users'); const box = $('users-list'); box.replaceChildren(); d.users.forEach(u => { const row = document.createElement('div'); row.className = 'user-row'; const info = document.createElement('div'); const name = document.createElement('strong'); name.textContent = `${u.username}${u.role === 'admin' ? ' · admin' : ''}`; const email = document.createElement('small'); email.textContent = `${u.email}${u.disabled ? ' · вимкнений' : ''}`; info.append(name, email); row.append(info); if (u.role !== 'admin') { const btn = document.createElement('button'); btn.textContent = u.disabled ? 'Увімкнути' : 'Вимкнути'; btn.addEventListener('click', async () => { try { await api(`/api/admin/users/${u.id}/disable`, { method: 'POST', body: '{}' }); await loadUsers(); } catch (e) { alert(e.message); } }); row.append(btn); } box.append(row); }); }
    catch (e) { $('users-list').textContent = e.message; }
  }
  checkHealth(); loadApp(); setInterval(checkHealth, 30000);
})();
