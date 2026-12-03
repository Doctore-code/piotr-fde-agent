export const CHAT_HTML = `<!DOCTYPE html>
<html lang="pl">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Piotr Potajallo &mdash; Agent Rekrutacyjny (FDE)</title>
<style>
  :root { color-scheme: light dark; }
  body {
    font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    max-width: 720px;
    margin: 0 auto;
    padding: 24px 16px 80px;
    background: #0f1115;
    color: #e8e8e8;
  }
  h1 { font-size: 1.3rem; margin-bottom: 4px; }
  .sub { color: #9aa0a6; font-size: 0.9rem; margin-bottom: 20px; }
  .key-row { display: flex; gap: 8px; margin-bottom: 16px; }
  .key-row input {
    flex: 1; padding: 8px 10px; border-radius: 6px; border: 1px solid #333;
    background: #1b1e24; color: #e8e8e8;
  }
  .key-row button, .send-row button {
    padding: 8px 14px; border-radius: 6px; border: none; background: #4f8cff;
    color: white; cursor: pointer; font-weight: 600;
  }
  .key-row button:hover, .send-row button:hover { background: #3b74e0; }
  #status { font-size: 0.8rem; color: #9aa0a6; margin-bottom: 12px; min-height: 1.2em; }
  #messages { display: flex; flex-direction: column; gap: 10px; margin-bottom: 16px; }
  .msg { padding: 10px 12px; border-radius: 10px; max-width: 90%; white-space: pre-wrap; line-height: 1.4; }
  .msg.user { align-self: flex-end; background: #4f8cff; color: white; }
  .msg.bot { align-self: flex-start; background: #1b1e24; border: 1px solid #2a2d34; }
  .msg.bot.flagged { border-color: #b5651d; }
  .send-row { display: flex; gap: 8px; position: fixed; bottom: 0; left: 0; right: 0;
    max-width: 720px; margin: 0 auto; padding: 12px 16px; background: #0f1115; border-top: 1px solid #222; }
  .send-row textarea {
    flex: 1; padding: 10px; border-radius: 6px; border: 1px solid #333;
    background: #1b1e24; color: #e8e8e8; resize: none; height: 44px; font-family: inherit;
  }
  footer { font-size: 0.75rem; color: #777; margin-top: 24px; }
</style>
</head>
<body>
  <h1>Agent rekrutacyjny &mdash; Piotr Potajallo</h1>
  <div class="sub">
    Zadaj pytanie o CV, doświadczenie, projekty i kompetencje Piotra (kandydat na Forward Deployed Engineer).
    Agent odpowiada wyłącznie na podstawie dostarczonego CV i wprost mówi, gdy czegoś nie wie.
  </div>

  <div class="key-row">
    <input id="apiKey" type="password" placeholder="Wklej swój klucz dostępu (Authorization: Bearer ...)" />
    <button id="saveKey">Zapisz</button>
  </div>
  <div id="status"></div>

  <div id="messages"></div>

  <div class="send-row">
    <textarea id="input" placeholder="Napisz pytanie o CV Piotra..."></textarea>
    <button id="send">Wyślij</button>
  </div>

  <footer>
    Klucz API jest przechowywany tylko lokalnie w Twojej przeglądarce (sessionStorage) i wysyłany jako
    nagłówek Authorization do backendu. Backend nie udostępnia żadnego klucza dostawcy modelu AI.
  </footer>

<script>
  const statusEl = document.getElementById('status');
  const messagesEl = document.getElementById('messages');
  const inputEl = document.getElementById('input');
  const sendBtn = document.getElementById('send');
  const apiKeyEl = document.getElementById('apiKey');
  const saveKeyBtn = document.getElementById('saveKey');

  let history = [];

  const savedKey = sessionStorage.getItem('piotr_agent_api_key');
  if (savedKey) {
    apiKeyEl.value = savedKey;
    statusEl.textContent = 'Klucz wczytany z tej sesji przeglądarki.';
  }

  saveKeyBtn.addEventListener('click', () => {
    sessionStorage.setItem('piotr_agent_api_key', apiKeyEl.value.trim());
    statusEl.textContent = 'Klucz zapisany w tej sesji przeglądarki.';
  });

  function addMessage(role, text, flagged) {
    const div = document.createElement('div');
    div.className = 'msg ' + (role === 'user' ? 'user' : 'bot') + (flagged ? ' flagged' : '');
    div.textContent = text;
    messagesEl.appendChild(div);
    window.scrollTo(0, document.body.scrollHeight);
  }

  async function sendMessage() {
    const text = inputEl.value.trim();
    const key = apiKeyEl.value.trim();
    if (!text) return;
    if (!key) {
      statusEl.textContent = 'Wklej najpierw klucz dostępu powyżej.';
      return;
    }
    addMessage('user', text, false);
    inputEl.value = '';
    statusEl.textContent = 'Agent pisze...';
    sendBtn.disabled = true;

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + key,
        },
        body: JSON.stringify({ message: text, history }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        statusEl.textContent = '';
        addMessage('bot', 'Błąd: ' + (data.error || res.statusText), true);
        return;
      }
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
      addMessage('bot', 'Błąd połączenia z serwerem.', true);
    } finally {
      sendBtn.disabled = false;
    }
  }

  sendBtn.addEventListener('click', sendMessage);
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });
</script>
</body>
</html>
`;
