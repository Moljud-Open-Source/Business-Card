// The agent's floating chat. One script for any page, of this site or of an
// origin allowed in /admin/agent/abuse:
//   <script src="https://example.com/_core/widget.js" defer></script>
// Optional attributes: data-lang="en", data-open="true".
// It lives in a shadow root, so the page's CSS does not change it. Answers are
// shown as text (never as HTML).

export const WIDGET_CSS = `:host{all:initial;font:15px/1.45 var(--f-body,system-ui,sans-serif);color:#0A0A0B;--accent:var(--bc-accent,#FD7247)}
*{box-sizing:border-box}
.launcher{position:fixed;right:20px;bottom:20px;z-index:2147483000;border:0;border-radius:999px;background:#0A0A0B;color:#fff;padding:.75rem 1.1rem;font:inherit;font-weight:600;cursor:pointer;box-shadow:0 6px 24px rgba(0,0,0,.25);display:flex;gap:.5rem;align-items:center}
.launcher .dot{width:.6rem;height:.6rem;border-radius:50%;background:var(--accent)}
.panel{position:fixed;right:20px;bottom:20px;z-index:2147483001;width:min(380px,calc(100vw - 24px));height:min(560px,calc(100vh - 40px));background:#fff;border:1px solid #D8D8D4;border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.25);display:flex;flex-direction:column;overflow:hidden}
.panel[hidden],.launcher[hidden]{display:none}
.head{display:flex;justify-content:space-between;align-items:center;padding:.7rem .9rem;border-bottom:1px solid #E8E8E5;font-weight:700}
.close{border:0;background:transparent;font:inherit;font-size:1.3rem;line-height:1;cursor:pointer;color:#47474A;padding:.2rem .4rem}
.log{flex:1;overflow-y:auto;padding:.9rem;display:flex;flex-direction:column;gap:.6rem;background:#FAFAF8}
.msg{max-width:88%;padding:.55rem .75rem;border-radius:12px;white-space:pre-wrap;word-wrap:break-word}
.msg.user{align-self:flex-end;background:#0A0A0B;color:#fff;border-bottom-right-radius:4px}
.msg.agent{align-self:flex-start;background:#fff;border:1px solid #E8E8E5;border-bottom-left-radius:4px}
.msg.note{align-self:center;background:transparent;color:#6B6B6F;font-size:.85rem;text-align:center}
.msg.error{align-self:center;color:#B53A12;font-size:.88rem;text-align:center}
.challenge{display:flex;justify-content:center;padding:.4rem}
.challenge:empty{display:none}
form{display:flex;gap:.5rem;padding:.7rem;border-top:1px solid #E8E8E5;background:#fff}
textarea{flex:1;resize:none;font:inherit;padding:.5rem .6rem;border:1px solid #D8D8D4;border-radius:8px;min-height:2.4rem;max-height:7rem;color:#0A0A0B;background:#fff}
textarea:focus,button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.send{border:0;border-radius:8px;background:var(--accent);color:#0A0A0B;font:inherit;font-weight:700;padding:0 .9rem;cursor:pointer}
.send:disabled{opacity:.5;cursor:not-allowed}
@media (prefers-color-scheme:dark){.panel{background:#1D1D20;border-color:#2F2F33;color:#F3F3F3}.log{background:#151517}.msg.agent{background:#232326;border-color:#2F2F33;color:#F3F3F3}.msg.user{background:#F3F3F3;color:#0A0A0B}form{background:#1D1D20;border-color:#2F2F33}.head{border-color:#2F2F33}textarea{background:#232326;color:#F3F3F3;border-color:#2F2F33}.close{color:#B9B9B6}}
`;

export const WIDGET_JS = `(() => {
  "use strict";
  if (window.__businessCardWidget) return;
  window.__businessCardWidget = true;
  const script = document.currentScript;
  const base = new URL(script && script.src ? script.src : "/_core/widget.js", location.href).origin;
  const lang = (script && script.dataset.lang) || document.documentElement.lang || navigator.language || "";
  const startOpen = script && script.dataset.open === "true";
  const KEY = "bc-agent:" + base;
  let config = null, session = null, busy = false, turnstileWidget = null;
  let history = [];
  try { history = JSON.parse(sessionStorage.getItem(KEY) || "[]").slice(-40); } catch { history = []; }

  const host = document.createElement("div");
  host.setAttribute("data-business-card-widget", "");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = '<link rel="stylesheet" href="' + base + '/_core/widget.css">' +
    '<button class="launcher" type="button" hidden><span class="dot"></span><span class="open-text"></span></button>' +
    '<section class="panel" role="dialog" aria-modal="false" hidden><div class="head"><span class="title"></span><button class="close" type="button">&times;</button></div>' +
    '<div class="log" aria-live="polite"></div><div class="challenge"></div>' +
    '<form><label style="flex:1;display:flex"><span class="sr" hidden></span><textarea rows="1" required></textarea></label><button class="send" type="submit"></button></form></section>';
  const $ = (selector) => root.querySelector(selector);
  const launcher = $(".launcher"), panel = $(".panel"), log = $(".log"), form = $("form"), input = $("textarea"), sendButton = $(".send"), challengeBox = $(".challenge");

  function add(kind, text) {
    const item = document.createElement("div");
    item.className = "msg " + kind;
    item.textContent = text;
    log.appendChild(item);
    log.scrollTop = log.scrollHeight;
    return item;
  }
  function save() { try { sessionStorage.setItem(KEY, JSON.stringify(history.slice(-40))); } catch {} }
  function setBusy(value) { busy = value; sendButton.disabled = value; }
  function open() { launcher.hidden = true; panel.hidden = false; input.focus(); }
  function close() { panel.hidden = true; launcher.hidden = false; }

  async function loadConfig() {
    const response = await fetch(base + "/api/agent/config?lang=" + encodeURIComponent(lang), { credentials: "omit" });
    if (!response.ok) return null;
    return response.json();
  }

  function loadTurnstile() {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    return new Promise((resolve, reject) => {
      const tag = document.createElement("script");
      tag.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      tag.async = true;
      tag.onload = () => resolve(window.turnstile);
      tag.onerror = reject;
      document.head.appendChild(tag);
    });
  }

  async function getSession() {
    if (session && session.expiresAt > Date.now() + 30000) return session.token;
    let answer = "";
    if (config.challenge) {
      const turnstile = await loadTurnstile();
      answer = await new Promise((resolve, reject) => {
        challengeBox.textContent = "";
        const box = document.createElement("div");
        challengeBox.appendChild(box);
        // Turnstile renders into the light DOM: the box is moved out of the shadow root.
        const outer = document.createElement("div");
        outer.style.cssText = "position:fixed;right:24px;bottom:96px;z-index:2147483002";
        document.body.appendChild(outer);
        turnstileWidget = turnstile.render(outer, {
          sitekey: config.siteKey, size: "flexible",
          callback: (token) => { outer.remove(); resolve(token); },
          "error-callback": () => { outer.remove(); reject(new Error("challenge")); },
        });
      });
      challengeBox.textContent = "";
    }
    const response = await fetch(base + "/api/agent/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnstile: answer }), credentials: "omit" });
    if (!response.ok) throw new Error("session");
    session = await response.json();
    return session.token;
  }

  async function ask(text) {
    setBusy(true);
    add("user", text);
    history.push({ role: "user", content: text });
    save();
    const pending = add("note", config.texts.thinking);
    let answer = null, full = "";
    try {
      const token = await getSession();
      const response = await fetch(base + "/api/agent", {
        method: "POST", credentials: "omit",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ messages: history, lang: config.lang }),
      });
      if (!response.ok) {
        let message = config.texts.error;
        try { const data = await response.json(); if (data.error && data.error.message) message = data.error.message; } catch {}
        if (response.status === 401) session = null;
        throw new Error(message);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf("\\n\\n")) >= 0) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const event = (/^event: (.*)$/m.exec(block) || [])[1];
          const raw = (/^data: (.*)$/m.exec(block) || [])[1];
          let data = {};
          try { data = JSON.parse(raw || "{}"); } catch {}
          if (event === "text") {
            pending.remove();
            full += (full ? "\\n\\n" : "") + data.text;
            if (!answer) answer = add("agent", "");
            answer.textContent = full;
            log.scrollTop = log.scrollHeight;
          } else if (event === "tool") {
            pending.textContent = config.texts.thinking;
          } else if (event === "error") {
            throw new Error(data.message || config.texts.error);
          }
        }
      }
      pending.remove();
      if (full) { history.push({ role: "assistant", content: full }); save(); }
    } catch (error) {
      pending.remove();
      add("error", error && error.message && error.message !== "session" && error.message !== "challenge" ? error.message : config.texts.challenge);
    } finally {
      setBusy(false);
      input.focus();
    }
  }

  async function start() {
    try { config = await loadConfig(); } catch { config = null; }
    if (!config || !config.enabled) return;
    $(".open-text").textContent = config.texts.open;
    $(".title").textContent = config.texts.title;
    $(".close").setAttribute("aria-label", config.texts.close);
    input.placeholder = config.texts.placeholder;
    input.setAttribute("aria-label", config.texts.placeholder);
    input.maxLength = config.maxMessageChars;
    sendButton.textContent = config.texts.send;
    for (const item of history) add(item.role === "user" ? "user" : "agent", item.content);
    launcher.hidden = false;
    launcher.addEventListener("click", open);
    $(".close").addEventListener("click", close);
    input.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); form.requestSubmit(); } });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text || busy) return;
      input.value = "";
      ask(text);
    });
    if (startOpen) open();
  }

  document.body.appendChild(host);
  start();
})();
`;
