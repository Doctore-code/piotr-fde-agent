// Web chat. Served as a real file so the page needs no inline script
// (Content-Security-Policy: script-src 'self').
//
// The access key is never stored here. It is sent once to POST /api/session,
// which answers with an HttpOnly cookie that this script cannot read.
// Model output is always inserted as text nodes, never as HTML.
(() => {
  "use strict";

  const STORAGE_KEY = "piotr-agent-conversation";
  const MAX_HISTORY = 6;
  const TYPICAL_ANSWER_NEURONS = 250;
  const WORST_CASE_QUESTION_NEURONS = 1000;
  const SESSION_CHECK_FAILED = "Nie udało się sprawdzić dostępu. Odśwież stronę albo spróbuj ponownie za chwilę.";
  const KEY_IN_QUERY_HINT = "Kod podany w adresie po znaku zapytania nie jest przyjmowany. Wklej kod poniżej.";
  const GREETING =
    "Cześć! Jestem agentem rekrutacyjnym Piotra. Zapytaj o jego doświadczenie, projekty, mocne i słabe strony, " +
    "motywację albo warunki współpracy. Możesz pisać po polsku lub po angielsku.";

  const $ = (id) => document.getElementById(id);
  const views = { loading: $("view-loading"), login: $("view-login"), chat: $("view-chat") };
  const el = {
    actions: $("session-actions"),
    quota: $("quota"),
    newChat: $("new-chat"),
    logout: $("logout"),
    loginForm: $("login-form"),
    accessCode: $("access-code"),
    loginSubmit: $("login-submit"),
    loginError: $("login-error"),
    messages: $("messages"),
    suggestions: $("suggestions"),
    composer: $("composer"),
    question: $("question"),
    send: $("send"),
    counter: $("counter"),
  };

  let conversation = [];
  let busy = false;
  // A question that could not be sent because the session had ended. It is put
  // back into the box after signing in again.
  let pendingQuestion = "";

  // ---------- helpers ----------

  function show(name) {
    for (const [key, node] of Object.entries(views)) node.hidden = key !== name;
    el.actions.hidden = name !== "chat";
  }

  async function api(path, options = {}) {
    const init = { method: options.method || "GET", credentials: "same-origin", headers: { Accept: "application/json" } };
    if (options.body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }
    let response;
    try {
      response = await fetch(path, init);
    } catch {
      return { status: 0, payload: { success: false, error: "Brak połączenia z serwerem. Sprawdź internet i spróbuj ponownie." } };
    }
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = { success: false, error: "Serwer zwrócił nieoczekiwaną odpowiedź." };
    }
    return { status: response.status, payload };
  }

  function saveConversation() {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(conversation));
    } catch {
      // Private mode or full storage: the chat still works, it just will not survive a reload.
    }
  }

  function loadConversation() {
    try {
      const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "[]");
      return Array.isArray(stored)
        ? stored.filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
        : [];
    } catch {
      return [];
    }
  }

  // The cost budget is counted in neurons (the unit Workers AI bills in), so
  // the number of answers it still covers is an estimate: a question is
  // admitted while its worst-case cost still fits, and then costs far less.
  function answersLeftInBudget(usage) {
    if (typeof usage.neuron_daily_budget !== "number" || typeof usage.neurons_used_today !== "number") return Infinity;
    const left = usage.neuron_daily_budget - usage.neurons_used_today;
    if (left < WORST_CASE_QUESTION_NEURONS) return 0;
    return Math.floor((left - WORST_CASE_QUESTION_NEURONS) / TYPICAL_ANSWER_NEURONS) + 1;
  }

  function setQuota(usage) {
    if (!usage || typeof usage.key_daily_limit !== "number") {
      el.quota.textContent = "";
      return;
    }
    const keyLeft = usage.key_daily_limit - usage.key_requests_used_today;
    const globalLeft = usage.daily_limit - usage.requests_used_today;
    const left = Math.max(0, Math.min(keyLeft, globalLeft, answersLeftInBudget(usage)));
    // "dziś" is dropped on a phone, where the label shares a row with two buttons.
    const today = document.createElement("span");
    today.className = "quota-extra";
    today.textContent = " dziś";
    el.quota.replaceChildren("Pozostało pytań", today, `: ${left}`);
  }

  // ---------- rendering ----------

  // Splits a line into plain, **bold**, *italic* and `code` runs. An asterisk
  // with a space next to it ("2 * 3") is left alone. Pure, so it is tested
  // without a browser.
  function inlineTokens(text) {
    const tokens = [];
    const pattern = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|\*([^*\s](?:[^*\n]*[^*\s])?)\*/g;
    let last = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      if (match.index > last) tokens.push({ type: "text", text: text.slice(last, match.index) });
      if (match[1] !== undefined) tokens.push({ type: "strong", text: match[1] });
      else if (match[2] !== undefined) tokens.push({ type: "code", text: match[2] });
      else tokens.push({ type: "em", text: match[3] });
      last = pattern.lastIndex;
    }
    if (last < text.length) tokens.push({ type: "text", text: text.slice(last) });
    return tokens;
  }

  // Formatting is built from DOM nodes only; the text of every run goes in as text.
  function appendInline(parent, text) {
    for (const token of inlineTokens(text)) {
      if (token.type === "text") {
        parent.appendChild(document.createTextNode(token.text));
      } else {
        const node = document.createElement(token.type);
        node.textContent = token.text;
        parent.appendChild(node);
      }
    }
  }

  // Minimal formatting for model answers: paragraphs, bullet lists, numbered lists, bold.
  function renderRichText(container, text) {
    let list = null;
    let listType = null;
    let paragraph = null;

    for (const rawLine of text.replace(/\r/g, "").split("\n")) {
      const line = rawLine.trim();
      const bullet = line.match(/^[-*•]\s+(.*)$/);
      const numbered = line.match(/^\d{1,2}[.)]\s+(.*)$/);

      if (bullet || numbered) {
        const type = bullet ? "ul" : "ol";
        if (!list || listType !== type) {
          list = document.createElement(type);
          listType = type;
          container.appendChild(list);
        }
        const item = document.createElement("li");
        appendInline(item, (bullet || numbered)[1]);
        list.appendChild(item);
        paragraph = null;
        continue;
      }

      list = null;
      listType = null;
      if (!line) {
        paragraph = null;
        continue;
      }
      if (!paragraph) {
        paragraph = document.createElement("p");
        container.appendChild(paragraph);
      } else {
        paragraph.appendChild(document.createElement("br"));
      }
      appendInline(paragraph, line.replace(/^#{1,6}\s+/, ""));
    }
  }

  function addMessage(kind, text) {
    const node = document.createElement("div");
    node.className = `message ${kind}`;
    if (kind === "error") {
      node.setAttribute("role", "alert");
      node.textContent = text;
    } else {
      const label = document.createElement("span");
      label.className = "label";
      label.textContent = kind === "user" ? "Ty" : "Agent Piotra";
      node.appendChild(label);
      if (kind === "agent") {
        const body = document.createElement("div");
        renderRichText(body, text);
        node.appendChild(body);
      } else {
        node.appendChild(document.createTextNode(text));
      }
    }
    el.messages.appendChild(node);
    el.messages.scrollTop = el.messages.scrollHeight;
    return node;
  }

  function addTyping() {
    const node = document.createElement("div");
    node.className = "message agent";
    node.setAttribute("role", "status");
    const spoken = document.createElement("span");
    spoken.className = "visually-hidden";
    spoken.textContent = "Agent pisze odpowiedź…";
    const dots = document.createElement("span");
    dots.className = "typing";
    dots.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 3; i++) dots.appendChild(document.createElement("span"));
    node.append(spoken, dots);
    el.messages.appendChild(node);
    el.messages.scrollTop = el.messages.scrollHeight;
    return node;
  }

  function renderConversation() {
    el.messages.replaceChildren();
    addMessage("agent", GREETING);
    for (const message of conversation) addMessage(message.role === "user" ? "user" : "agent", message.content);
    el.suggestions.hidden = conversation.length > 0;
  }

  function setBusy(value) {
    busy = value;
    el.send.disabled = value;
    el.question.disabled = value;
    for (const chip of el.suggestions.querySelectorAll("button")) chip.disabled = value;
    el.send.textContent = value ? "Czekaj…" : "Wyślij";
  }

  function resizeQuestion() {
    el.question.style.height = "auto";
    el.question.style.height = `${Math.min(el.question.scrollHeight, 160)}px`;
    el.counter.textContent = `${el.question.value.length} / 2000`;
  }

  // Puts a question that was not answered back into the box, unless the user
  // has already started typing something else.
  function restoreQuestion(text) {
    if (el.question.value.trim()) return;
    el.question.value = text;
    resizeQuestion();
  }

  // ---------- actions ----------

  function openChat(usage) {
    conversation = loadConversation();
    renderConversation();
    setQuota(usage);
    show("chat");
    if (pendingQuestion) {
      restoreQuestion(pendingQuestion);
      pendingQuestion = "";
    }
    el.question.focus();
  }

  function openLogin(message) {
    show("login");
    el.loginError.hidden = !message;
    el.loginError.textContent = message || "";
    el.accessCode.focus();
  }

  async function login(key) {
    el.loginSubmit.disabled = true;
    const { status, payload } = await api("/api/session", { method: "POST", body: { key } });
    el.loginSubmit.disabled = false;
    el.accessCode.value = "";
    if (status === 200 && payload.success) {
      const session = await api("/api/session");
      openChat(session.payload && session.payload.data ? session.payload.data.usage : null);
      return;
    }
    openLogin(payload.error || "Nie udało się zalogować.");
  }

  async function ask(text) {
    const question = text.trim();
    if (!question || busy) return;

    el.suggestions.hidden = true;
    const asked = addMessage("user", question);
    el.question.value = "";
    resizeQuestion();
    setBusy(true);
    const typing = addTyping();

    const { status, payload } = await api("/api/chat", {
      method: "POST",
      body: { message: question, history: conversation.slice(-MAX_HISTORY) },
    });

    typing.remove();
    setBusy(false);

    if (status === 200 && payload.success) {
      const reply = payload.data.reply;
      addMessage("agent", reply);
      // A refused injection attempt is shown but not kept in the history sent with later questions.
      if (!payload.data.flagged) {
        conversation = [...conversation, { role: "user", content: question }, { role: "assistant", content: reply }];
        saveConversation();
      }
      setQuota(payload.meta);
    } else if (status === 401) {
      pendingQuestion = question;
      openLogin("Sesja wygasła. Zaloguj się ponownie linkiem lub kodem z wiadomości e-mail. Twoje pytanie wróci do pola po zalogowaniu.");
      return;
    } else {
      // Nothing was answered: the question leaves the transcript and returns
      // to the box, so it can be corrected or sent again.
      asked.remove();
      restoreQuestion(question);
      el.suggestions.hidden = conversation.length > 0;
      addMessage("error", payload.error || "Coś poszło nie tak. Spróbuj ponownie.");
      if (payload.meta) setQuota(payload.meta);
    }
    el.question.focus();
  }

  // Reads "key" from the part of the address after "#". Not URLSearchParams:
  // that reads "+" as a space and would change a key that contains one.
  // Returns "" when the link carries no key.
  function keyFromHash(hash) {
    const match = /(?:^|[#&])key=([^&]*)/.exec(String(hash || ""));
    if (!match) return "";
    try {
      return decodeURIComponent(match[1]).trim();
    } catch {
      return match[1].trim();
    }
  }

  // The personal link carries the key after "#", which browsers never send to
  // any server. A key after "?" is not accepted: it would already have been
  // sent to the server as part of the address. Either way it is removed from
  // the address bar and history before anything else happens.
  function takeKeyFromUrl() {
    const url = new URL(window.location.href);
    const key = keyFromHash(url.hash);
    const keyInQuery = url.searchParams.has("key");
    if (key || keyInQuery) {
      url.searchParams.delete("key");
      window.history.replaceState(null, "", url.pathname + url.search);
    }
    return { key, keyInQuery };
  }

  // ---------- wiring ----------

  el.loginForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const key = el.accessCode.value.trim();
    if (!key) {
      openLogin("Wpisz kod dostępu z wiadomości e-mail.");
      return;
    }
    login(key);
  });

  el.composer.addEventListener("submit", (event) => {
    event.preventDefault();
    ask(el.question.value);
  });

  el.question.addEventListener("input", resizeQuestion);
  el.question.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      ask(el.question.value);
    }
  });

  el.suggestions.addEventListener("click", (event) => {
    const chip = event.target.closest("button");
    if (chip) ask(chip.textContent);
  });

  el.newChat.addEventListener("click", () => {
    if (busy) return;
    conversation = [];
    saveConversation();
    renderConversation();
    el.question.focus();
  });

  el.logout.addEventListener("click", async () => {
    await api("/api/session", { method: "DELETE" });
    conversation = [];
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // Nothing to clean up if storage is unavailable.
    }
    openLogin("");
  });

  // A personal link pasted into a tab that already shows this page changes
  // only the part after "#", and that does not reload the page. The key is
  // taken (and removed from the address bar) here too; someone who is
  // already signed in simply stays signed in.
  window.addEventListener("hashchange", () => {
    const { key } = takeKeyFromUrl();
    if (key && views.chat.hidden) login(key);
  });

  (async function start() {
    const { key, keyInQuery } = takeKeyFromUrl();
    if (key) {
      await login(key);
      return;
    }
    const { status, payload } = await api("/api/session");
    if (payload && payload.success && payload.data && payload.data.authenticated) {
      openChat(payload.data.usage);
    } else if (status === 0 || status >= 500) {
      // The check itself failed, so say that instead of showing a login form without a word.
      openLogin(status === 0 ? payload.error : SESSION_CHECK_FAILED);
    } else {
      openLogin(keyInQuery ? KEY_IN_QUERY_HINT : "");
    }
  })();
})();
