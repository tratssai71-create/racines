// ==============================================
// ご予約の確認・キャンセル ページ ロジック
// ログイン機能の代わりに、メールアドレスによる本人確認のみで
// 自分の予約一覧の閲覧・キャンセルができるようにしたもの。
// ==============================================

(() => {
  const CFG = SALON_CONFIG;
  const isDemo = !CFG.API_URL;
  const DOW_JA = ["日", "月", "火", "水", "木", "金", "土"];
  // 画面に埋め込む文字を無害化する（お客様の入力などに含まれる < > " ' & を無効化）
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const LOOKUP_EMAIL_KEY = "salon_mypage_email";

  const $demoBanner = document.getElementById("demoBanner");
  const $salonName = document.getElementById("salonName");
  const $salonMeta = document.getElementById("salonMeta");
  const $salonFooterMeta = document.getElementById("salonFooterMeta");
  const $lookupEmail = document.getElementById("lookupEmail");
  const $lookupBtn = document.getElementById("lookupBtn");
  const $resultArea = document.getElementById("resultArea");

  // app.js と同じキーで設定を記憶し、2回目以降は待たずに表示する
  const CONFIG_CACHE_KEY = "salon_config_cache";
  async function loadRuntimeConfig() {
    if (isDemo) return;
    try {
      const raw = localStorage.getItem(CONFIG_CACHE_KEY);
      if (raw) {
        Object.assign(CFG, JSON.parse(raw));
        refreshConfigInBackground_();
        return;
      }
    } catch (e) { /* 無視 */ }
    try {
      const res = await fetch(`${CFG.API_URL}?action=getConfig`);
      const json = await res.json();
      if (json.success) {
        Object.assign(CFG, json.config);
        try { localStorage.setItem(CONFIG_CACHE_KEY, JSON.stringify(json.config)); } catch (e) { /* 無視 */ }
      }
    } catch (e) {
      console.error("設定の取得に失敗しました", e);
    }
  }
  async function refreshConfigInBackground_() {
    try {
      const res = await fetch(`${CFG.API_URL}?action=getConfig`);
      const json = await res.json();
      if (json.success) {
        localStorage.setItem(CONFIG_CACHE_KEY, JSON.stringify(json.config));
        Object.assign(CFG, json.config);
        renderHeader();
      }
    } catch (e) { /* 無視 */ }
  }

  function renderHeader() {
    document.title = `ご予約の確認・キャンセル | ${CFG.salonName}`;
    $salonName.textContent = CFG.salonName;
    $salonMeta.textContent = `${CFG.address}　TEL ${CFG.tel}`;
    $salonFooterMeta.textContent = `${CFG.salonName}　${CFG.address}　TEL ${CFG.tel}`;
    if (isDemo) $demoBanner.style.display = "block";
  }

  function pad2(n) { return String(n).padStart(2, "0"); }
  function fmtDateTime(d) {
    return `${d.getMonth() + 1}/${d.getDate()}（${DOW_JA[d.getDay()]}）${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  // ---------- 本人確認用コード（予約したときに発行され、この端末に保存される） ----------
  // 予約の確認・キャンセルは「メールアドレス」と「このコード」の両方が合っている人だけができる。
  const TOKENS_KEY = "salon_manage_tokens";
  function loadManageTokens() {
    try {
      const list = JSON.parse(localStorage.getItem(TOKENS_KEY) || "[]");
      return Array.isArray(list) ? list.filter((t) => typeof t === "string") : [];
    } catch (e) {
      return [];
    }
  }
  function addManageToken(token) {
    if (typeof token !== "string" || !/^[0-9a-f]{16,64}$/.test(token)) return;
    try {
      const list = loadManageTokens().filter((t) => t !== token);
      list.push(token);
      localStorage.setItem(TOKENS_KEY, JSON.stringify(list.slice(-30)));
    } catch (e) { /* localStorageが使えない環境は無視 */ }
  }

  // 確認メールのリンク（?t=コード）から開いた場合は、コードをこの端末に保存し、URLからは消す
  try {
    const t = new URLSearchParams(location.search).get("t");
    if (t) {
      addManageToken(t);
      history.replaceState(null, "", location.pathname);
    }
  } catch (e) { /* 無視 */ }

  // ---------- 予約データ取得（本番はGAS、デモはlocalStorage） ----------
  function loadDemoReservations() {
    try {
      return JSON.parse(localStorage.getItem("demo_reservations") || "[]");
    } catch (e) {
      return [];
    }
  }
  function saveDemoReservations(list) {
    localStorage.setItem("demo_reservations", JSON.stringify(list));
  }

  async function fetchMyReservations(email) {
    if (isDemo) {
      const emailLower = email.toLowerCase();
      return loadDemoReservations()
        .filter((r) => (r.email || "").toLowerCase() === emailLower)
        .map((r) => {
          const start = new Date(`${r.date}T${r.time}:00`);
          const end = new Date(start.getTime() + (r.durationMin || 60) * 60 * 1000);
          return { eventId: r.reservationId, title: `【予約】${r.menuName}`, start: start.toISOString(), end: end.toISOString() };
        });
    }
    const res = await fetch(CFG.API_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "getMyReservations", email, tokens: loadManageTokens() }),
    });
    const json = await res.json();
    if (json.error === "too_many_requests") throw new Error("too_many_requests");
    if (json.error === "unknown action") {
      // 古いバックエンド（本人確認コードに未対応）につながっている場合は、従来の取得方法
      const old = await fetch(`${CFG.API_URL}?action=getMyReservations&email=${encodeURIComponent(email)}`);
      const oldJson = await old.json();
      return oldJson.success ? oldJson.reservations : [];
    }
    return json.success ? json.reservations : [];
  }

  async function cancelMyReservation(eventId, email) {
    if (isDemo) {
      const list = loadDemoReservations().filter((r) => r.reservationId !== eventId);
      saveDemoReservations(list);
      return { success: true };
    }
    const res = await fetch(CFG.API_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "cancelMyReservation", eventId, email, tokens: loadManageTokens() }),
    });
    return res.json();
  }

  // ---------- 表示 ----------
  function renderList(items, mode) {
    if (items.length === 0) {
      return `<p class="empty-msg">${mode === "upcoming" ? "今後のご予約はありません<br><span style=\"font-size:0.76rem;\">別の端末で予約された場合は、確認メールに書かれているリンクから開いてください。</span>" : "過去のご予約履歴はありません"}</p>`;
    }
    return `
      <ul class="history-list">
        ${items.map((r) => `
          <li class="history-item">
            <div class="history-item__main">
              <span class="history-item__date">${fmtDateTime(new Date(r.start))}〜</span>
              <span class="history-item__title">${esc(r.title)}${r.status === "pending" ? '　<span style="color:var(--ac-d);">（承認待ち）</span>' : ""}</span>
            </div>
            ${mode === "upcoming" ? `<button class="btn btn-cancel" data-id="${esc(r.eventId)}">この予約をキャンセルする</button>` : ""}
          </li>
        `).join("")}
      </ul>
    `;
  }

  async function doLookup() {
    const email = $lookupEmail.value.trim();
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    document.getElementById("f-lookupEmail").classList.toggle("invalid", !emailOk);
    if (!emailOk) return;

    try {
      localStorage.setItem(LOOKUP_EMAIL_KEY, email);
    } catch (e) { /* 無視 */ }

    $lookupBtn.disabled = true;
    $lookupBtn.textContent = "確認中…";
    $resultArea.innerHTML = `<div class="loading">読み込み中…</div>`;

    try {
      const reservations = await fetchMyReservations(email);
      const now = new Date();
      const upcoming = reservations.filter((r) => new Date(r.start) >= now);
      const past = reservations.filter((r) => new Date(r.start) < now).reverse();

      $resultArea.innerHTML = `
        <h2 style="margin-top:28px;">今後のご予約</h2>
        ${upcoming.length ? `<p style="color:var(--ink2);font-size:0.82rem;margin:-6px 0 12px;">キャンセルする場合は、予約の下（または右）にある赤いボタンを押してください。</p>` : ""}
        ${renderList(upcoming, "upcoming")}
        <h2 style="margin-top:28px;">ご予約履歴</h2>
        ${renderList(past, "history")}
      `;

      $resultArea.querySelectorAll("[data-id]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          if (!confirm("この予約をキャンセルしますか？")) return;
          btn.disabled = true;
          btn.textContent = "キャンセル中…";
          const r = await cancelMyReservation(btn.dataset.id, email);
          if (r.success) {
            doLookup();
          } else {
            alert("キャンセルに失敗しました。時間をおいて再度お試しください。");
            btn.disabled = false;
            btn.textContent = "この予約をキャンセルする";
          }
        });
      });
    } catch (e) {
      $resultArea.innerHTML = `<p class="empty-msg">${e && e.message === "too_many_requests" ? "短時間にアクセスが集中しています。しばらくしてからもう一度お試しください。" : "読み込みに失敗しました"}</p>`;
    }
    $lookupBtn.disabled = false;
    $lookupBtn.textContent = "予約を確認する";
  }

  $lookupBtn.addEventListener("click", doLookup);
  $lookupEmail.addEventListener("keydown", (e) => { if (e.key === "Enter") doLookup(); });

  (async () => {
    await loadRuntimeConfig();
    renderHeader();
    try {
      const savedEmail = localStorage.getItem(LOOKUP_EMAIL_KEY) || (JSON.parse(localStorage.getItem("salon_customer_profile") || "null") || {}).email;
      if (savedEmail) {
        $lookupEmail.value = savedEmail;
        doLookup();
      }
    } catch (e) { /* 無視 */ }
  })();
})();
