export const CHAT_HTML = `<!DOCTYPE html>
<html lang="pl">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Piotr Potajallo &mdash; Agent Rekrutacyjny (FDE)</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    max-width: 720px;
    margin: 0 auto;
    padding: 24px 16px 96px;
    background: #0f1115;
    color: #e8e8e8;
  }
  .intro {
    background: #1b1e24; border: 1px solid #2a2d34; border-radius: 12px;
    padding: 16px 18px; margin-bottom: 18px;
  }
  .intro h1 { font-size: 1.25rem; margin: 0 0 2px; }
  .intro .role { color: #9aa0a6; font-size: 0.9rem; margin-bottom: 10px; }
  .intro p { margin: 0 0 10px; font-size: 0.92rem; line-height: 1.5; color: #d6d8db; }
  .badges { display: flex; flex-wrap: wrap; gap: 6px; }
  .badge {
    font-size: 0.75rem; padding: 3px 9px; border-radius: 999px;
    background: #22262e; border: 1px solid #333842; color: #b7bcc4;
  }
  #status { font-size: 0.8rem; color: #9aa0a6; margin-bottom: 10px; min-height: 1.2em; }
  .examples { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; }
  .example-chip {
    font-size: 0.82rem; padding: 7px 12px; border-radius: 999px; border: 1px solid #333842;
    background: #1b1e24; color: #cfd3d8; cursor: pointer;
  }
  .example-chip:hover { background: #22262e; border-color: #4f8cff; }
  #messages { display: flex; flex-direction: column; gap: 10px; margin-bottom: 16px; }
  .msg { padding: 10px 12px; border-radius: 10px; max-width: 90%; white-space: pre-wrap; line-height: 1.45; }
  .msg.user { align-self: flex-end; background: #4f8cff; color: white; }
  .msg.bot { align-self: flex-start; background: #1b1e24; border: 1px solid #2a2d34; }
  .msg.bot.flagged { border-color: #b5651d; }
  .send-row { display: flex; gap: 8px; position: fixed; bottom: 0; left: 0; right: 0;
    max-width: 720px; margin: 0 auto; padding: 12px 16px; background: #0f1115; border-top: 1px solid #222; }
  .send-row textarea {
    flex: 1; padding: 10px; border-radius: 6px; border: 1px solid #333;
    background: #1b1e24; color: #e8e8e8; resize: none; height: 44px; font-family: inherit; font-size: 0.95rem;
  }
  .send-row button {
    padding: 8px 16px; border-radius: 6px; border: none; background: #4f8cff;
    color: white; cursor: pointer; font-weight: 600;
  }
  .send-row button:hover:not(:disabled) { background: #3b74e0; }
  .send-row button:disabled { opacity: 0.5; cursor: default; }
  footer { font-size: 0.75rem; color: #777; margin-top: 24px; }
  @media (max-width: 420px) {
    .msg { max-width: 96%; }
  }
</style>
</head>
<body>
  <div class="intro">
    <h1>Piotr Potajallo</h1>
    <div class="role">Kandydat &middot; Forward Deployed Engineer @ MKM Labs</div>
    <p>
      Zadaj pytanie o CV, doświadczenie, projekty i kompetencje Piotra. Agent odpowiada
      wyłącznie na podstawie dostarczonego CV i wprost mówi, gdy czegoś nie wie - bez zmyślania.
    </p>
    <div class="badges">
      <span class="badge">7+ lat QA, fintech/payments</span>
      <span class="badge">4 samodzielne produkcyjne aplikacje (AI-assisted dev)</span>
      <span class="badge">REST &middot; MCP &middot; A2A</span>
    </div>
  </div>

  <div id="status">Łączenie...</div>

  <div class="examples" id="examples"></div>

  <div id="messages"></div>

  <div class="send-row">
    <textarea id="input" placeholder="Napisz pytanie o CV Piotra..." disabled></textarea>
    <button id="send" disabled>Wyślij</button>
  </div>

  <footer>
    Dostęp jest nadawany automatycznie tej przeglądarce (bez wklejania kluczy) i obowiązuje limit
    dziennych zapytań. Backend nie udostępnia żadnego klucza dostawcy modelu AI.
  </footer>

<script>
  const statusEl = document.getElementById('status');
  const messagesEl = document.getElementById('messages');
  const inputEl = document.getElementById('input');
  const sendBtn = document.getElementById('send');
  const examplesEl = document.getElementById('examples');

  const EXAMPLE_QUESTIONS = [
    'Jakie ma doświadczenie w QA?',
    'Jakie projekty zbudował samodzielnie?',
    'Czy ma doświadczenie jako software engineer?',
    'Jakie ma kompetencje techniczne?',
  ];

  let history = [];
  // A link carrying ?key=... (sent directly to a specific evaluator) uses
  // that key outright and never touches the shared public-access pool in
  // /api/access, so a stray visitor loading the page with no ?key can never
  // compete with that evaluator for the same daily budget.
  const urlKey = new URLSearchParams(window.location.search).get('key');
  let apiKey = urlKey || sessionStorage.getItem('piotr_agent_api_key');
  let usedUrlKey = Boolean(urlKey);
  if (urlKey) {
    sessionStorage.setItem('piotr_agent_api_key', urlKey);
    // Hide the key from the address bar and browser history (not from logs
    // of the already-sent request). Use window.history explicitly: a local
    // variable named history (the chat log) is declared further below.
    window.history.replaceState(null, '', window.location.pathname);
  }

  function enableChat() {
    inputEl.disabled = false;
    sendBtn.disabled = false;
    statusEl.textContent = '';
  }

  async function ensureAccess() {
    if (apiKey) { enableChat(); return; }
    statusEl.textContent = 'Łączenie...';
    try {
      const res = await fetch('/api/access', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.success) {
        statusEl.textContent = 'Błąd: ' + (data.error || res.statusText);
        return;
      }
      apiKey = data.data.api_key;
      sessionStorage.setItem('piotr_agent_api_key', apiKey);
      enableChat();
    } catch (err) {
      statusEl.textContent = 'Błąd połączenia z serwerem. Odśwież stronę.';
    }
  }

  function addMessage(role, text, flagged) {
    const div = document.createElement('div');
    div.className = 'msg ' + (role === 'user' ? 'user' : 'bot') + (flagged ? ' flagged' : '');
    div.textContent = text;
    messagesEl.appendChild(div);
    window.scrollTo(0, document.body.scrollHeight);
  }

  async function requestChatReply(text) {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + apiKey,
      },
      body: JSON.stringify({ message: text, history }),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      if (res.status === 401 && usedUrlKey) {
        // The evaluator link's key was invalid/expired - fall back to the
        // shared public pool instead of leaving the chat permanently stuck.
        usedUrlKey = false;
        apiKey = null;
        sessionStorage.removeItem('piotr_agent_api_key');
        await ensureAccess();
        return requestChatReply(text);
      }
      throw new Error(data.error || res.statusText);
    }
    return data;
  }

  async function sendMessage(text) {
    text = (text || inputEl.value).trim();
    if (!text || !apiKey) return;
    addMessage('user', text, false);
    inputEl.value = '';
    examplesEl.style.display = 'none';
    statusEl.textContent = 'Agent pisze...';
    sendBtn.disabled = true;

    try {
      const data = await requestChatReply(text);
      statusEl.textContent = data.meta
        ? 'Zapytania wykorzystane dziś: ' + data.meta.requests_used_today + '/' + data.meta.daily_limit
        : '';
      addMessage('bot', data.data.reply, data.data.flagged);
      if (!data.data.flagged) {
        history.push({ role: 'user', content: text });
        history.push({ role: 'assistant', content: data.data.reply });
      }
    } catch (err) {
      statusEl.textContent = '';
      addMessage('bot', err instanceof TypeError ? 'Błąd połączenia z serwerem.' : 'Błąd: ' + err.message, true);
    } finally {
      sendBtn.disabled = false;
    }
  }

  EXAMPLE_QUESTIONS.forEach((q) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'example-chip';
    chip.textContent = q;
    chip.addEventListener('click', () => sendMessage(q));
    examplesEl.appendChild(chip);
  });

  sendBtn.addEventListener('click', () => sendMessage());
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });

  ensureAccess();
</script>
</body>
</html>
`;
