(() => {
  const $ = id => document.getElementById(id);
  const STORE = "duoTrainer.v2";
  const LEGACY_STORE = "duoTrainer.v1";
  let app = { materials: [], selectedId: null, mode: "auto", delay: 5, sessions: {} };
  let timer = null, countdownTimer = null, speechToken = 0, paused = false;

  function loadStore() {
    try {
      let saved = JSON.parse(localStorage.getItem(STORE));
      if (!saved) {
        const old = JSON.parse(localStorage.getItem(LEGACY_STORE) || "null");
        if (old) {
          saved = { ...old, sessions: old.sessions || {} };
          // Migrate the previous version's single active session to its own material slot.
          if (old.session && old.session.materialId) saved.sessions[old.session.materialId] = old.session;
          delete saved.session;
        }
      }
      if (saved) app = { ...app, ...saved, sessions: saved.sessions || {} };
    } catch (e) { console.warn("保存データを読み込めませんでした", e); }
  }
  function saveStore() {
    try { localStorage.setItem(STORE, JSON.stringify(app)); }
    catch (e) { alert("学習記録を保存できませんでした。ブラウザの空き容量をご確認ください。"); }
  }
  function uid() { return "m" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }

  // Try strict UTF-8 first. If the byte sequence is not valid UTF-8, decode as Windows Japanese (CP932 / Shift-JIS).
  function decodeCSV(buffer) {
    const bytes = new Uint8Array(buffer);
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "UTF-8" };
    } catch (utf8Error) {
      try {
        return { text: new TextDecoder("shift_jis", { fatal: true }).decode(bytes), encoding: "CP932 / Shift-JIS" };
      } catch (sjisError) {
        throw new Error("CSVの文字コードを判別できませんでした。UTF-8またはCP932（Shift-JIS）で保存してください。");
      }
    }
  }

  // CSV parser supporting quoted cells, escaped quotes and embedded newlines.
  function parseCSV(text) {
    text = text.replace(/^\uFEFF/, "");
    const rows = []; let row = [], cell = "", quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i], n = text[i + 1];
      if (quoted) {
        if (c === '"' && n === '"') { cell += '"'; i++; }
        else if (c === '"') quoted = false;
        else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === ",") { row.push(cell); cell = ""; }
      else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
      else if (c !== "\r") cell += c;
    }
    row.push(cell);
    if (row.some(v => v.trim() !== "")) rows.push(row);
    return rows;
  }
  function parseMaterial(text, filename) {
    const raw = parseCSV(text);
    if (raw.length < 2) throw new Error("問題データがありません。");
    const data = raw.slice(1).filter(r => (r[0] || "").trim() && (r[1] || "").trim())
      .map((r, i) => ({ id: String(i), ja: (r[0] || "").trim(), en: (r[1] || "").trim(), advice: (r[2] || "").trim() }));
    if (!data.length) throw new Error("A列の日本語文とB列の英文を確認してください。");
    return { id: uid(), name: filename.replace(/\.csv$/i, ""), rows: data, addedAt: Date.now() };
  }

  function getSession(materialId = app.selectedId) { return materialId ? app.sessions[materialId] || null : null; }
  function setSession(session, materialId = session?.materialId || app.selectedId) {
    if (!materialId) return;
    if (session) app.sessions[materialId] = session;
    else delete app.sessions[materialId];
  }
  function activeMaterial() {
    const s = getSession();
    return app.materials.find(m => m.id === (s?.materialId || app.selectedId));
  }
  function renderMaterials() {
    const el = $("materials");
    if (!app.materials.length) {
      el.innerHTML = '<p class="muted">教材はまだ登録されていません。</p>';
      $("startBtn").disabled = true; return;
    }
    el.innerHTML = app.materials.map(m => {
      const s = getSession(m.id);
      const status = s?.completed ? "・完了" : s ? "・学習中" : "";
      return `<div class="material"><label style="display:flex;align-items:center;gap:10px;margin:0;flex:1;font-weight:500"><input type="radio" name="material" value="${m.id}" ${app.selectedId === m.id ? "checked" : ""}><span><strong>${escapeHtml(m.name)}</strong><small>${m.rows.length}問${status}</small></span></label><button data-remove="${m.id}" aria-label="削除">削除</button></div>`;
    }).join("");
    $("startBtn").disabled = !app.materials.some(m => m.id === app.selectedId);
    el.querySelectorAll('input[name="material"]').forEach(r => r.addEventListener("change", () => {
      app.selectedId = r.value; saveStore(); renderMaterials(); updateResume();
    }));
    el.querySelectorAll("[data-remove]").forEach(b => b.addEventListener("click", () => {
      const id = b.dataset.remove;
      app.materials = app.materials.filter(m => m.id !== id);
      delete app.sessions[id];
      if (app.selectedId === id) app.selectedId = app.materials[0]?.id || null;
      saveStore(); renderMaterials(); updateResume();
    }));
  }
  function updateResume() {
    const s = getSession();
    const can = !!(s && !s.completed);
    $("resumeBtn").hidden = !can;
  }
  function show(section) { ["home", "study", "complete"].forEach(id => $(id).hidden = id !== section); }
  function cancelSpeechAndTimers() {
    clearTimeout(timer); clearInterval(countdownTimer); timer = null; countdownTimer = null; speechToken++;
    if ("speechSynthesis" in window) speechSynthesis.cancel();
  }
  function speak(text, lang, onEnd) {
    const token = ++speechToken;
    if (!("speechSynthesis" in window)) { if (onEnd) onEnd(); return; }
    speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text); utter.lang = lang; utter.rate = 1;
    utter.onend = () => { if (token === speechToken && onEnd) onEnd(); };
    utter.onerror = () => { if (token === speechToken && onEnd) onEnd(); };
    speechSynthesis.speak(utter);
  }
  function startNew() {
    const m = app.materials.find(x => x.id === app.selectedId); if (!m) return;
    const s = { materialId: m.id, correct: [], wrong: [], queue: m.rows.map(r => r.id), index: 0, round: 1, completed: false, answered: false };
    setSession(s, m.id);
    app.mode = $("mode").value; app.delay = Number($("delay").value); saveStore(); beginQuestion();
  }
  function resume() {
    const s = getSession(); if (!s) return;
    app.mode = $("mode").value; app.delay = Number($("delay").value);
    saveStore();
    if (s.index >= s.queue.length) { nextRoundOrComplete(); return; }
    beginQuestion();
  }
  function beginQuestion() {
    cancelSpeechAndTimers(); paused = false;
    const m = activeMaterial(), s = getSession();
    if (!m || !s) return;
    if (s.index >= s.queue.length) { nextRoundOrComplete(); return; }
    const q = m.rows.find(r => r.id === s.queue[s.index]);
    if (!q) { s.index++; saveStore(); beginQuestion(); return; }
    s.answered = false; saveStore();
    $("progress").textContent = `${s.index + 1} / ${s.queue.length}`;
    $("progressBar").style.width = `${(s.index / s.queue.length) * 100}%`;
    $("roundInfo").textContent = `${m.name} ・ ${s.round}巡目 ・ 正解 ${s.correct.length}/${m.rows.length}`;
    $("japanese").textContent = q.ja; $("english").textContent = q.en; $("advice").textContent = q.advice;
    $("answerArea").hidden = true; $("judgeButtons").hidden = true; $("countdown").textContent = "";
    $("showAnswer").hidden = app.mode !== "manual";
    show("study");
    speak(q.ja, "ja-JP", () => { if (app.mode === "auto" && !paused) startDelay(); });
  }
  function startDelay() {
    let left = app.delay;
    $("countdown").textContent = `英文表示まで ${left} 秒`;
    countdownTimer = setInterval(() => {
      left--;
      if (left > 0) $("countdown").textContent = `英文表示まで ${left} 秒`;
      else { $("countdown").textContent = ""; clearInterval(countdownTimer); countdownTimer = null; }
    }, 1000);
    timer = setTimeout(() => { timer = null; showAnswer(); }, app.delay * 1000);
  }
  function showAnswer() {
    if (paused) return;
    clearTimeout(timer); clearInterval(countdownTimer); timer = null; countdownTimer = null;
    $("countdown").textContent = ""; $("answerArea").hidden = false; $("showAnswer").hidden = true; $("judgeButtons").hidden = false;
    const m = activeMaterial(), s = getSession();
    const q = m?.rows.find(r => r.id === s?.queue[s.index]);
    if (q) speak(q.en, "en-US");
  }
  function currentQuestion() {
    const m = activeMaterial(), s = getSession();
    return m?.rows.find(r => r.id === s?.queue[s.index]);
  }
  function replayJa() { const q = currentQuestion(); if (q) speak(q.ja, "ja-JP"); }
  function replayEn() { const q = currentQuestion(); if (q) speak(q.en, "en-US"); }
  function judge(isCorrect) {
    const s = getSession(); if (!s || s.answered) return;
    const id = s.queue[s.index]; s.answered = true;
    if (isCorrect) { if (!s.correct.includes(id)) s.correct.push(id); s.wrong = s.wrong.filter(x => x !== id); }
    else if (!s.correct.includes(id) && !s.wrong.includes(id)) s.wrong.push(id);
    s.index++; saveStore(); beginQuestion();
  }
  function nextRoundOrComplete() {
    cancelSpeechAndTimers();
    const s = getSession(), m = activeMaterial(); if (!s || !m) return;
    const pending = m.rows.map(r => r.id).filter(id => !s.correct.includes(id));
    if (!pending.length) {
      s.completed = true; saveStore(); $("completeText").textContent = `${m.name}：全${m.rows.length}問に正解しました。`; show("complete"); renderMaterials(); return;
    }
    s.round++; s.queue = pending; s.index = 0; s.wrong = []; saveStore(); beginQuestion();
  }
  function pause() {
    paused = true; cancelSpeechAndTimers(); saveStore(); show("home");
    $("homeStatus").textContent = "学習状態を保存しました。教材を選択して「学習を再開」を押してください。";
    renderMaterials(); updateResume();
  }
  function backHome() { cancelSpeechAndTimers(); saveStore(); show("home"); renderMaterials(); updateResume(); }
  function restart() { startNew(); }

  $("csvFiles").addEventListener("change", async e => {
    const files = [...e.target.files]; let added = 0, errors = [], encodings = [];
    for (const f of files) {
      try {
        const decoded = decodeCSV(await f.arrayBuffer());
        const m = parseMaterial(decoded.text, f.name);
        app.materials.push(m); app.selectedId = m.id; added++; encodings.push(`${m.name}（${decoded.encoding}）`);
      } catch (err) { errors.push(`${f.name}: ${err.message}`); }
    }
    saveStore(); renderMaterials(); updateResume();
    const messages = [];
    if (added) messages.push(`${added}件の教材を追加しました：${encodings.join("、")}`);
    if (errors.length) messages.push(errors.join(" / "));
    $("homeStatus").textContent = messages.join("　"); e.target.value = "";
  });
  $("startBtn").addEventListener("click", startNew);
  $("resumeBtn").addEventListener("click", resume);
  $("showAnswer").addEventListener("click", showAnswer);
  $("correctBtn").addEventListener("click", () => judge(true));
  $("wrongBtn").addEventListener("click", () => judge(false));
  $("replayJa").addEventListener("click", replayJa);
  $("replayEn").addEventListener("click", replayEn);
  $("pauseBtn").addEventListener("click", pause);
  $("backBtn").addEventListener("click", backHome);
  $("againBtn").addEventListener("click", restart);
  $("completeHomeBtn").addEventListener("click", backHome);
  $("mode").addEventListener("change", e => { app.mode = e.target.value; saveStore(); });
  $("delay").addEventListener("change", e => { app.delay = Number(e.target.value); saveStore(); });

  loadStore(); $("mode").value = app.mode; $("delay").value = String(app.delay);
  renderMaterials(); updateResume();
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) navigator.serviceWorker.register("./sw.js").catch(() => {});
})();
