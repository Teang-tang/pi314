/**
 * 内置聊天页：单文件 HTML/CSS/JS，无构建、无外部依赖。
 * 通过 POST + ReadableStream 消费 SSE，展示文本增量、工具调用与用量。
 */

export const CHAT_UI_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>pi agent</title>
<style>
  :root { color-scheme: dark; --bg:#0f1115; --panel:#161a21; --line:#262c36; --text:#e6e9ef; --muted:#8b93a1; --accent:#5b8cff; --ok:#3ecf8e; --err:#ff6b6b; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font:15px/1.65 ui-sans-serif,system-ui,"Segoe UI","Microsoft YaHei",sans-serif; }
  header { position:sticky; top:0; display:flex; gap:12px; align-items:center; padding:12px 20px; background:rgba(15,17,21,.9); border-bottom:1px solid var(--line); backdrop-filter:blur(8px); }
  header h1 { font-size:15px; margin:0; font-weight:600; letter-spacing:.02em; }
  header .spacer { flex:1; }
  header .pill { font-size:12px; color:var(--muted); border:1px solid var(--line); border-radius:999px; padding:3px 10px; }
  button { background:var(--panel); color:var(--text); border:1px solid var(--line); border-radius:8px; padding:7px 12px; font:inherit; cursor:pointer; }
  button:hover { border-color:#3a4352; }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  main { max-width:860px; margin:0 auto; padding:20px 20px 140px; }
  .msg { margin:0 0 14px; }
  .who { font-size:12px; color:var(--muted); margin-bottom:4px; }
  .bubble { white-space:pre-wrap; word-break:break-word; background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:11px 14px; }
  .msg.user .bubble { background:#1b2436; border-color:#2a3a5c; }
  .msg.meta .bubble, .msg.sys .bubble { background:transparent; border-style:dashed; color:var(--muted); font-size:13px; }
  .tools { display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; }
  .tool { font-size:12px; color:var(--muted); border:1px solid var(--line); border-radius:999px; padding:2px 9px; }
  .tool.err { color:var(--err); border-color:#5a2a2a; }
  footer { position:fixed; left:0; right:0; bottom:0; background:rgba(15,17,21,.94); border-top:1px solid var(--line); padding:12px 20px; }
  footer .inner { max-width:860px; margin:0 auto; display:flex; gap:10px; align-items:flex-end; }
  textarea { flex:1; resize:none; min-height:48px; max-height:180px; background:var(--panel); color:var(--text); border:1px solid var(--line); border-radius:10px; padding:11px 12px; font:inherit; outline:none; }
  textarea:focus { border-color:#3a4a6a; }
  #tokenBar { display:none; gap:8px; align-items:center; margin-bottom:10px; }
  #tokenBar input { flex:1; background:var(--panel); color:var(--text); border:1px solid var(--line); border-radius:8px; padding:7px 10px; font:inherit; }
  .dot { width:8px; height:8px; border-radius:50%; background:var(--muted); display:inline-block; margin-right:6px; }
  .dot.on { background:var(--ok); }
</style>
</head>
<body>
<header>
  <h1>pi agent</h1>
  <span class="pill"><span class="dot" id="dot"></span><span id="status">未连接</span></span>
  <span class="spacer"></span>
  <button id="newBtn">新会话</button>
</header>
<main id="log">
  <div class="msg sys"><div class="bubble">这是通过 HTTP + SSE 连接本机 agent 的演示页。发送一条消息开始。</div></div>
</main>
<footer>
  <div class="inner" style="flex-direction:column;align-items:stretch">
    <div id="tokenBar">
      <input id="tokenInput" placeholder="服务端配置了 PI_SERVER_TOKEN，请粘贴 token" />
      <button id="tokenSave">保存</button>
    </div>
    <div style="display:flex;gap:10px;align-items:flex-end">
      <textarea id="input" placeholder="说点什么…（Enter 发送，Shift+Enter 换行）"></textarea>
      <button class="primary" id="sendBtn">发送</button>
    </div>
  </div>
</footer>
<script>
(function () {
  var state = { session: null, token: localStorage.getItem('pi_token') || '', busy: false };
  var log = document.getElementById('log');
  var input = document.getElementById('input');
  var sendBtn = document.getElementById('sendBtn');
  var status = document.getElementById('status');
  var dot = document.getElementById('dot');
  var tokenBar = document.getElementById('tokenBar');
  var tokenInput = document.getElementById('tokenInput');

  function setStatus(text, on) { status.textContent = text; dot.className = 'dot' + (on ? ' on' : ''); }
  function add(kind, who, text) {
    var wrap = document.createElement('div'); wrap.className = 'msg ' + kind;
    var w = document.createElement('div'); w.className = 'who'; w.textContent = who;
    var b = document.createElement('div'); b.className = 'bubble'; b.textContent = text;
    wrap.appendChild(w); wrap.appendChild(b); log.appendChild(wrap);
    window.scrollTo(0, document.body.scrollHeight);
    return wrap;
  }
  function addTool(wrap, payload) {
    var tools = wrap.querySelector('.tools') || document.createElement('div');
    tools.className = 'tools';
    var chip = document.createElement('span');
    chip.className = 'tool' + (payload.isError ? ' err' : '');
    chip.textContent = payload.phase === 'start' ? payload.name + ' …' : payload.name + (payload.isError ? ' ✕' : ' ✓');
    tools.appendChild(chip); wrap.appendChild(tools);
  }
  function headers() {
    var h = { 'content-type': 'application/json' };
    if (state.token) h.authorization = 'Bearer ' + state.token;
    return h;
  }
  async function api(path, opts) {
    var res = await fetch(path, Object.assign({ headers: headers() }, opts || {}));
    if (res.status === 401) { tokenBar.style.display = 'flex'; throw new Error('需要 token'); }
    return res;
  }
  async function newSession() {
    var res = await api('/v1/sessions', { method: 'POST' });
    if (!res.ok) { add('sys', 'system', '创建会话失败：' + res.status); return; }
    var data = await res.json();
    state.session = data.id;
    setStatus('已连接', true);
    add('sys', 'system', '新会话 ' + data.id.slice(0, 8) + ' · ' + data.model);
  }
  function handle(chunk, wrap) {
    var event = 'message', data = '';
    chunk.split('\\n').forEach(function (line) {
      if (line.indexOf('event: ') === 0) event = line.slice(7);
      else if (line.indexOf('data: ') === 0) data += line.slice(6);
    });
    if (!data) return;
    var payload; try { payload = JSON.parse(data); } catch (e) { return; }
    if (event === 'delta') {
      var target = wrap.querySelector('.bubble');
      if (!target) return;
      target.textContent += payload.text;
    } else if (event === 'tool') { addTool(wrap, payload); }
    else if (event === 'done') { add('meta', 'usage', payload.tokens + ' tokens · $' + Number(payload.cost).toFixed(4)); }
    else if (event === 'error') { add('sys', 'error', payload.message); }
  }
  async function send() {
    if (state.busy) return;
    var text = input.value.trim();
    if (!text || !state.session) return;
    state.busy = true; sendBtn.disabled = true;
    add('user', '你', text); input.value = '';
    var wrap = add('agent', 'agent', '');
    try {
      var res = await api('/v1/sessions/' + state.session + '/messages', { method: 'POST', body: JSON.stringify({ text: text }) });
      if (!res.ok) { add('sys', 'error', '请求失败：' + res.status + ' ' + (await res.text())); return; }
      var reader = res.body.getReader(); var decoder = new TextDecoder(); var buf = '';
      while (true) {
        var step = await reader.read(); if (step.done) break;
        buf += decoder.decode(step.value, { stream: true });
        var idx;
        while ((idx = buf.indexOf('\\n\\n')) >= 0) {
          handle(buf.slice(0, idx), wrap); buf = buf.slice(idx + 2);
          window.scrollTo(0, document.body.scrollHeight);
        }
      }
    } catch (err) {
      add('sys', 'error', String(err && err.message ? err.message : err));
    } finally {
      state.busy = false; sendBtn.disabled = false; input.focus();
    }
  }

  document.getElementById('newBtn').onclick = function () { newSession(); };
  sendBtn.onclick = send;
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  });
  document.getElementById('tokenSave').onclick = function () {
    state.token = tokenInput.value.trim(); localStorage.setItem('pi_token', state.token);
    tokenBar.style.display = 'none'; newSession();
  };
  newSession();
})();
</script>
</body>
</html>`;
