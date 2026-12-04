// ==============================================
// サロン予約システム 管理画面ロジック
// 予約確認・時間のブロック・メニュー/スタッフ/営業時間・パスワード変更
// デモモード（config.js の API_URL が空）では利用できません。
// ==============================================

(() => {
  // 他のサイトの枠の中に埋め込まれて表示された場合は、何も表示せず動かさない
  if (window.top !== window.self) {
    document.documentElement.innerHTML = "";
    return;
  }
  const CFG = SALON_CONFIG;
  const isDemo = !CFG.API_URL;
  const DOW_JA = ["日", "月", "火", "水", "木", "金", "土"];
  // 画面に埋め込む文字を無害化する（お客様の入力などに含まれる < > " ' & を無効化）
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

  // ログイン証（トークン）。パスワードそのものは保存せず、毎回送ることもしない。
  let adminToken = sessionStorage.getItem("salon_admin_token") || "";
  // 古いバックエンド（ログイン証に未対応）につないでいるときだけ使う旧方式
  let legacyPassword = sessionStorage.getItem("salon_admin_password") || "";
  let weakPassword = false;
  let config = null;
  let activeTab = "reservations";

  const $demoNotice = document.getElementById("demoNotice");
  const $loginScreen = document.getElementById("loginScreen");
  const $loginPassword = document.getElementById("loginPassword");
  const $loginError = document.getElementById("loginError");
  const $loginBtn = document.getElementById("loginBtn");
  const $dashboard = document.getElementById("dashboard");
  const $adminTabs = document.getElementById("adminTabs");
  const $adminContainer = document.getElementById("adminContainer");
  const $adminSalonName = document.getElementById("adminSalonName");

  function pad2(n) { return String(n).padStart(2, "0"); }
  function todayKey() {
    const t = new Date();
    return `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}`;
  }
  function fmtDateTime(iso) {
    const d = new Date(iso);
    return `${d.getMonth() + 1}/${d.getDate()}（${DOW_JA[d.getDay()]}）${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  function newId(prefix) { return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1000)}`; }

  // ---------- API ----------
  function authParams() {
    if (adminToken) return { adminToken };
    if (legacyPassword) return { adminPassword: legacyPassword };
    return {};
  }
  async function apiGet(params) {
    // 公開情報（getConfig）にはログイン情報を付けない
    const extra = params.action === "getConfig" ? {} : authParams();
    const qs = new URLSearchParams({ ...params, ...extra }).toString();
    const res = await fetch(`${CFG.API_URL}?${qs}`);
    return res.json();
  }
  async function apiPost(action, body) {
    const res = await fetch(CFG.API_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action, ...authParams(), ...body }),
    });
    const json = await res.json();
    // ログインの有効期限が切れていたら、ログイン画面に戻す
    if (json && json.error === "unauthorized" && adminToken && action !== "adminLogin") sessionExpired();
    return json;
  }
  // 予約一覧・利用者一覧の取得（新しいバックエンドではPOST、古いバックエンドでは従来のGET）
  async function adminRead(readAction, params) {
    if (adminToken) {
      return apiPost(readAction === "getReservations" ? "adminGetReservations" : "adminGetCustomers", params);
    }
    return apiGet({ action: readAction, ...params });
  }

  function clearSession() {
    adminToken = "";
    legacyPassword = "";
    weakPassword = false;
    sessionStorage.removeItem("salon_admin_token");
    sessionStorage.removeItem("salon_admin_password");
  }
  function sessionExpired() {
    clearSession();
    $dashboard.style.display = "none";
    $loginScreen.style.display = "block";
    $loginError.textContent = "ログインの有効期限が切れました。もう一度ログインしてください。";
    $loginError.style.display = "block";
  }

  // ---------- 起動 ----------
  async function init() {
    if (isDemo) {
      $demoNotice.style.display = "block";
      $loginScreen.style.display = "none";
      return;
    }
    if (adminToken || legacyPassword) {
      const r = await tryLogin();
      if (r.ok) return;
    }
    $loginScreen.style.display = "block";
  }

  // password を渡すと新しくログイン、渡さないと、保存してあるログイン証で入り直す
  async function tryLogin(password) {
    try {
      if (password) { adminToken = ""; legacyPassword = ""; }
      // ログイン確認・設定の取得・予約一覧の取得を同時に行う（順番に待つより速い）
      if (!password && activeTab === "reservations") prefetchedReservations = fetchReservationList();
      const [res] = await Promise.all([apiPost("adminLogin", password ? { adminPassword: password } : {}), loadConfig()]);
      if (res.success) {
        if (res.token) {
          adminToken = res.token;
          legacyPassword = "";
          sessionStorage.setItem("salon_admin_token", adminToken);
          sessionStorage.removeItem("salon_admin_password");
        } else if (password) {
          // 古いバックエンド（ログイン証に未対応）につながっている場合は、従来どおり
          legacyPassword = password;
          sessionStorage.setItem("salon_admin_password", password);
        }
        weakPassword = !!res.weakPassword;
        $loginScreen.style.display = "none";
        $dashboard.style.display = "block";
        renderWeakBanner();
        renderTab();
        return { ok: true };
      }
      clearSession();
      return { ok: false, error: res.error };
    } catch (e) {
      console.error(e);
    }
    clearSession();
    return { ok: false, error: "network" };
  }

  // パスワードが弱い（または初期のまま）ときの警告
  function renderWeakBanner() {
    const $b = document.getElementById("weakPwBanner");
    if ($b) $b.style.display = weakPassword ? "block" : "none";
  }
  function goToPasswordChange() {
    activeTab = "settings";
    $adminTabs.querySelectorAll(".admin-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === "settings"));
    renderTab();
    document.getElementById("pwSection")?.scrollIntoView({ block: "start" });
  }

  async function loadConfig() {
    const res = await apiGet({ action: "getConfig" });
    if (res.success) {
      config = res.config;
      $adminSalonName.textContent = `${config.salonName} 管理画面`;
    }
  }

  $loginBtn.addEventListener("click", async () => {
    const password = $loginPassword.value.trim();
    $loginBtn.disabled = true;
    $loginBtn.textContent = "確認中…";
    const r = await tryLogin(password);
    $loginBtn.disabled = false;
    $loginBtn.textContent = "ログイン";
    $loginPassword.value = "";
    if (r.ok) {
      $loginError.style.display = "none";
    } else {
      $loginError.textContent =
        r.error === "locked" ? "パスワードの間違いが続いたため、ログインを一時的に停止しています。15分ほどしてからもう一度お試しください。"
        : r.error === "network" ? "通信に失敗しました。しばらくしてからもう一度お試しください。"
        : "パスワードが違います";
      $loginError.style.display = "block";
    }
  });

  document.getElementById("logoutBtn")?.addEventListener("click", async () => {
    try { await apiPost("adminLogout", {}); } catch (e) { /* 通信できなくても、この端末のログイン情報は消す */ }
    clearSession();
    location.reload();
  });
  document.getElementById("weakPwGo")?.addEventListener("click", goToPasswordChange);
  $loginPassword.addEventListener("keydown", (e) => { if (e.key === "Enter") $loginBtn.click(); });

  // ---------- タブ切り替え ----------
  $adminTabs.querySelectorAll(".admin-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeTab = btn.dataset.tab;
      $adminTabs.querySelectorAll(".admin-tab").forEach((b) => b.classList.toggle("active", b === btn));
      renderTab();
    });
  });

  function renderTab() {
    if (activeTab === "reservations") renderReservations();
    else if (activeTab === "block") renderBlock();
    else if (activeTab === "menu") renderMenu();
    else if (activeTab === "customers") renderCustomers();
    else if (activeTab === "settings") renderSettings();
  }

  function msgHtml(id) { return `<div id="${id}"></div>`; }
  function showMsg(id, text, ok) {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = `<div class="admin-msg ${ok ? "admin-msg--ok" : "admin-msg--err"}">${esc(text)}</div>`;
    if (ok) setTimeout(() => { el.innerHTML = ""; }, 3000);
  }

  // ---------- 予約一覧 ----------
  let prefetchedReservations = null;
  function fetchReservationList() {
    const from = todayKey();
    const to = addDays(from, 60);
    return adminRead("getReservations", { from, to }).catch(() => ({ success: false }));
  }

  async function renderReservations() {
    $adminContainer.innerHTML = `
      <div class="admin-section-head"><h2>予約一覧</h2></div>
      ${msgHtml("resMsg")}
      <div class="loading">読み込み中…</div>
    `;
    // ログイン確認と同時に先読みしておいた結果があれば、それを使う
    const res = await (prefetchedReservations || fetchReservationList());
    prefetchedReservations = null;
    if (!res.success) {
      $adminContainer.querySelector(".loading").outerHTML = `<p class="empty-msg">読み込みに失敗しました</p>`;
      return;
    }
    const list = res.reservations || [];
    if (list.length === 0) {
      $adminContainer.querySelector(".loading").outerHTML = `<p class="empty-msg">今後60日以内の予約・ブロックはありません</p>`;
      return;
    }
    const reservationList = list.filter((r) => r.type !== "blocked");
    const blockList = list.filter((r) => r.type === "blocked");

    function reservationRow(r) {
      const isPending = r.status === "pending";
      const typeBadge = isPending
        ? `<span class="badge badge--blocked">承認待ち</span>`
        : `<span class="badge badge--reservation">予約確定</span>`;
      return `
      <tr>
        <td>${fmtDateTime(r.start)}<br>〜 ${fmtDateTime(r.end)}</td>
        <td>${typeBadge}</td>
        <td>${esc(r.title)}<br><span style="color:var(--ink2);white-space:pre-line;font-size:0.78rem;">${esc(r.description)}</span></td>
        <td>
          ${isPending ? `<button class="btn btn-small btn-primary" data-approve-id="${esc(r.eventId)}">承認</button>` : ""}
          <button class="btn btn-small btn-danger" data-id="${esc(r.eventId)}">削除</button>
        </td>
      </tr>
    `;
    }
    function blockRow(r) {
      return `
      <tr>
        <td>${fmtDateTime(r.start)}<br>〜 ${fmtDateTime(r.end)}</td>
        <td>${esc(r.title)}</td>
        <td><button class="btn btn-small btn-danger" data-id="${esc(r.eventId)}">解除</button></td>
      </tr>
    `;
    }

    $adminContainer.querySelector(".loading").outerHTML = `
      <h3 style="margin:18px 0 10px;font-size:0.95rem;">ご予約</h3>
      ${reservationList.length === 0
        ? `<p class="empty-msg">今後60日以内のご予約はありません</p>`
        : `<table class="admin-table">
             <thead><tr><th>日時</th><th>種別</th><th>内容</th><th></th></tr></thead>
             <tbody>${reservationList.map(reservationRow).join("")}</tbody>
           </table>`}
      <h3 style="margin:26px 0 10px;font-size:0.95rem;">ブロック中の時間</h3>
      ${blockList.length === 0
        ? `<p class="empty-msg">ブロック中の時間はありません</p>`
        : `<table class="admin-table">
             <thead><tr><th>日時</th><th>理由</th><th></th></tr></thead>
             <tbody>${blockList.map(blockRow).join("")}</tbody>
           </table>`}
    `;
    $adminContainer.querySelectorAll("[data-approve-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        btn.textContent = "承認中…";
        const r = await apiPost("adminApproveReservation", { eventId: btn.dataset.approveId });
        if (r.success) renderReservations();
        else { showMsg("resMsg", "承認に失敗しました", false); btn.disabled = false; btn.textContent = "承認"; }
      });
    });
    $adminContainer.querySelectorAll("[data-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("この予定を削除しますか？")) return;
        btn.disabled = true;
        const r = await apiPost("adminCancelReservation", { eventId: btn.dataset.id });
        if (r.success) renderReservations();
        else showMsg("resMsg", "削除に失敗しました", false);
      });
    });
  }

  function addDays(dateStr, days) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(y, m - 1, d + days);
    return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
  }
  function dowOfDateStr(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    return new Date(y, m - 1, d).getDay();
  }
  function toMinutes(hhmm) {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
  }
  function toHHMM(mins) {
    return `${pad2(Math.floor(mins / 60))}:${pad2(mins % 60)}`;
  }
  function allTimeLabels() {
    const hours = config.businessHours.default;
    const openMin = toMinutes(hours.open);
    const closeMin = toMinutes(hours.close);
    const labels = [];
    for (let t = openMin; t < closeMin; t += config.slotIntervalMin) labels.push(toHHMM(t));
    return labels;
  }

  // ---------- 時間をブロック（カレンダー形式） ----------
  let blockGridOffset = 0;
  let selectMode = false;
  let selectedSlots = new Map(); // key: "date_time" -> { type: "open"|"blocked", date, time, eventId }

  function renderBlock() {
    $adminContainer.innerHTML = `
      <div class="admin-section-head">
        <h2>時間をブロック</h2>
        <button class="btn btn-small ${selectMode ? "btn-primary" : "btn-ghost"}" id="selectModeToggle">${selectMode ? "選択モードを終了" : "まとめて選択して変更"}</button>
      </div>
      <p style="color:var(--ink2);font-size:0.82rem;margin-top:-10px;">${selectMode ? "変更したいマスを複数タップして選んでから、下のボタンでまとめて反映します。" : "○をクリックするとその時間を予約不可にします。×（グレー）をクリックするとブロックを解除します。予約済み（オレンジ）はここからは操作できません。"}</p>
      ${msgHtml("blockMsg")}
      <div class="avail-nav">
        <button id="blockPrev">‹ 前の7日</button>
        <span class="avail-nav__label" id="blockNavLabel"></span>
        <button id="blockNext">次の7日 ›</button>
      </div>
      <div class="avail-scroll">
        <table class="avail-table">
          <thead id="blockThead"></thead>
          <tbody id="blockTbody"><tr><td class="empty-msg">読み込み中…</td></tr></tbody>
        </table>
      </div>
      <p class="avail-legend">○ 空き 　× ブロック中 　予 ご予約あり 　－ 定休日・受付終了</p>
      <div id="selectBar" class="select-bar" style="display:none;">
        <span id="selectCount">0件選択中</span>
        <div class="select-bar__btns">
          <button class="btn btn-small btn-primary" id="selectApplyBlock">選んだ枠をブロックする</button>
          <button class="btn btn-small btn-ghost" id="selectApplyUnblock">選んだ枠を解除する</button>
          <button class="btn btn-small btn-ghost" id="selectClear">選択解除</button>
        </div>
      </div>
    `;
    document.getElementById("blockPrev").addEventListener("click", () => {
      blockGridOffset = Math.max(0, blockGridOffset - 7);
      refreshBlockTable();
    });
    document.getElementById("blockNext").addEventListener("click", () => {
      blockGridOffset += 7;
      refreshBlockTable();
    });
    document.getElementById("selectModeToggle").addEventListener("click", () => {
      selectMode = !selectMode;
      selectedSlots.clear();
      renderBlock();
    });
    document.getElementById("selectClear").addEventListener("click", () => {
      selectedSlots.clear();
      refreshBlockTable();
    });
    document.getElementById("selectApplyBlock").addEventListener("click", () => applySelection_("block"));
    document.getElementById("selectApplyUnblock").addEventListener("click", () => applySelection_("unblock"));
    refreshBlockTable();
  }

  function updateSelectBar_() {
    const $bar = document.getElementById("selectBar");
    if (!selectMode) { $bar.style.display = "none"; return; }
    $bar.style.display = "flex";
    document.getElementById("selectCount").textContent = `${selectedSlots.size}件選択中`;
  }

  async function applySelection_(mode) {
    const targets = [...selectedSlots.values()].filter((s) => (mode === "block" ? s.type === "open" : s.type === "blocked"));
    if (targets.length === 0) {
      showMsg("blockMsg", mode === "block" ? "空き（○）のマスを選んでください" : "ブロック中（×）のマスを選んでください", false);
      return;
    }
    for (const t of targets) {
      if (mode === "block") {
        const endTime = toHHMM(toMinutes(t.time) + config.slotIntervalMin);
        await apiPost("adminBlockTime", { date: t.date, startTime: t.time, endTime, reason: "管理者によるブロック" });
      } else {
        await apiPost("adminCancelReservation", { eventId: t.eventId });
      }
    }
    selectedSlots.clear();
    showMsg("blockMsg", "反映しました", true);
    refreshBlockTable();
  }

  // テーブル部分だけを再取得・再描画する（画面全体を「読み込み中」に戻さないため）
  async function refreshBlockTable() {
    const todK = todayKey();
    const pageDates = Array.from({ length: 7 }, (_, i) => addDays(todK, blockGridOffset + i));
    const timeLabels = allTimeLabels();

    document.getElementById("blockPrev").disabled = blockGridOffset <= 0;
    document.getElementById("blockNavLabel").textContent = `${pageDates[0]} 〜 ${pageDates[6]}`;

    const from = pageDates[0];
    const to = addDays(pageDates[pageDates.length - 1], 1);
    const res = await adminRead("getReservations", { from, to });
    const events = res.success ? res.reservations : [];

    function statusAt(dateStr, label) {
      const [y, m, d] = dateStr.split("-").map(Number);
      const [h, mi] = label.split(":").map(Number);
      const slotStart = new Date(y, m - 1, d, h, mi).getTime();
      const slotEnd = slotStart + config.slotIntervalMin * 60 * 1000;
      const hit = events.find((ev) => {
        const es = new Date(ev.start).getTime();
        const ee = new Date(ev.end).getTime();
        return slotStart < ee && slotEnd > es;
      });
      return hit ? hit : null;
    }

    const headerCells = pageDates.map((d) => {
      const day = Number(d.split("-")[2]);
      const dow = dowOfDateStr(d);
      const closed = config.closedWeekdays.includes(dow);
      const dowCls = dow === 0 ? "sun" : dow === 6 ? "sat" : "";
      return `<th class="avail-th ${dowCls}"><span class="avail-th__d">${day}</span><span class="avail-th__w">${DOW_JA[dow]}</span>${closed ? '<span class="avail-th__closed">休</span>' : ""}</th>`;
    }).join("");

    const now = new Date();
    const bodyRows = timeLabels.map((label) => {
      const cells = pageDates.map((d) => {
        const closed = config.closedWeekdays.includes(dowOfDateStr(d));
        if (closed) return `<td class="avail-td avail-td--closed">－</td>`;
        const isPast = d === todK && toMinutes(label) <= now.getHours() * 60 + now.getMinutes();
        if (isPast) return `<td class="avail-td avail-td--closed">－</td>`;
        const hit = statusAt(d, label);
        const key = `${d}_${label}`;
        const selected = selectedSlots.has(key);
        if (!hit) {
          return `<td class="avail-td avail-td--open ${selected ? "avail-td--selected" : ""}" data-action="block" data-date="${d}" data-time="${label}">○</td>`;
        }
        if (hit.type === "blocked") {
          return `<td class="avail-td avail-td--blocked-cell ${selected ? "avail-td--selected" : ""}" data-action="unblock" data-id="${esc(hit.eventId)}" data-date="${d}" data-time="${label}" title="クリックで解除">×</td>`;
        }
        return `<td class="avail-td avail-td--reserved-cell" title="${esc(hit.title)}">予</td>`;
      }).join("");
      return `<tr><th class="avail-th-time">${label}</th>${cells}</tr>`;
    }).join("");

    document.getElementById("blockThead").innerHTML = `<tr><th class="avail-th-time"></th>${headerCells}</tr>`;
    document.getElementById("blockTbody").innerHTML = bodyRows;
    updateSelectBar_();

    document.querySelectorAll("[data-action='block']").forEach((cell) => {
      cell.addEventListener("click", async () => {
        const date = cell.dataset.date;
        const startTime = cell.dataset.time;
        if (selectMode) {
          const key = `${date}_${startTime}`;
          if (selectedSlots.has(key)) selectedSlots.delete(key);
          else selectedSlots.set(key, { type: "open", date, time: startTime });
          cell.classList.toggle("avail-td--selected");
          updateSelectBar_();
          return;
        }
        const endTime = toHHMM(toMinutes(startTime) + config.slotIntervalMin);
        cell.textContent = "…";
        cell.style.pointerEvents = "none";
        const r = await apiPost("adminBlockTime", { date, startTime, endTime, reason: "管理者によるブロック" });
        if (!r.success) showMsg("blockMsg", "失敗しました", false);
        refreshBlockTable();
      });
    });
    document.querySelectorAll("[data-action='unblock']").forEach((cell) => {
      cell.addEventListener("click", async () => {
        if (selectMode) {
          const date = cell.dataset.date;
          const time = cell.dataset.time;
          const key = `${date}_${time}`;
          if (selectedSlots.has(key)) selectedSlots.delete(key);
          else selectedSlots.set(key, { type: "blocked", date, time, eventId: cell.dataset.id });
          cell.classList.toggle("avail-td--selected");
          updateSelectBar_();
          return;
        }
        cell.textContent = "…";
        cell.style.pointerEvents = "none";
        const r = await apiPost("adminCancelReservation", { eventId: cell.dataset.id });
        if (!r.success) showMsg("blockMsg", "失敗しました", false);
        refreshBlockTable();
      });
    });
  }

  // ---------- 利用者一覧 ----------
  const STATUS_LABEL = { pending: "承認待ち", confirmed: "確定" };
  let expandedCustomers = new Set();

  async function renderCustomers() {
    $adminContainer.innerHTML = `
      <div class="admin-section-head"><h2>利用者一覧</h2></div>
      <p style="color:var(--ink2);font-size:0.82rem;margin-top:-10px;">これまでの予約から、お客様ごとに自動でまとめています。</p>
      <div class="loading">読み込み中…</div>
    `;
    const res = await adminRead("getCustomers", {});
    if (!res.success) {
      $adminContainer.querySelector(".loading").outerHTML = `<p class="empty-msg">読み込みに失敗しました</p>`;
      return;
    }
    const customers = res.customers || [];
    if (customers.length === 0) {
      $adminContainer.querySelector(".loading").outerHTML = `<p class="empty-msg">まだ予約データがありません</p>`;
      return;
    }
    const rows = customers.map((c, i) => {
      const isOpen = expandedCustomers.has(c.email);
      const historyRows = c.history.map((h) => `
        <tr>
          <td>${fmtDateTime(h.date)}</td>
          <td>${esc(h.menuName)}</td>
          <td>${esc(STATUS_LABEL[h.status] || h.status)}</td>
        </tr>
      `).join("");
      return `
        <div class="admin-item-row" data-email="${esc(c.email)}">
          <div class="admin-item-row__top" style="cursor:pointer;" data-toggle="${esc(c.email)}">
            <div class="admin-item-field admin-item-field--name" style="flex:1;">
              <label>お名前（${Number(c.visitCount) || 0}回来店）</label>
              <div style="font-size:0.95rem;">${esc(c.name) || "（未入力）"}${c.kana ? `　${esc(c.kana)}` : ""}</div>
              <div style="color:var(--ink2);font-size:0.78rem;margin-top:4px;">
                ${esc(c.tel)}　${esc(c.email)}　最終来店: ${c.lastVisit ? fmtDateTime(c.lastVisit) : "-"}
              </div>
            </div>
            <button class="icon-btn">${isOpen ? "▾" : "▸"}</button>
          </div>
          ${isOpen ? `
            <table class="admin-table" style="margin-top:10px;">
              <thead><tr><th>日時</th><th>コース</th><th>状態</th></tr></thead>
              <tbody>${historyRows}</tbody>
            </table>
          ` : ""}
        </div>
      `;
    }).join("");

    $adminContainer.querySelector(".loading").outerHTML = `<div id="customerList">${rows}</div>`;
    $adminContainer.querySelectorAll("[data-toggle]").forEach((el) => {
      el.addEventListener("click", () => {
        const email = el.dataset.toggle;
        if (expandedCustomers.has(email)) expandedCustomers.delete(email);
        else expandedCustomers.add(email);
        renderCustomers();
      });
    });
  }

  // ---------- メニュー管理 ----------
  function renderMenu() {
    $adminContainer.innerHTML = `
      <div class="admin-section-head"><h2>メニュー管理</h2>
        <button class="btn btn-primary btn-small" id="menuSave">保存する</button>
      </div>
      ${msgHtml("menuMsg")}
      <div id="menuCats"></div>
      <button class="admin-add-btn" id="addCat">＋ カテゴリを追加</button>
    `;
    renderMenuCats();
    document.getElementById("addCat").addEventListener("click", () => {
      config.menuCategories.push({ id: newId("cat"), name: "NEW", label: "新カテゴリ", items: [] });
      renderMenuCats();
    });
    document.getElementById("menuSave").addEventListener("click", saveMenu);
  }

  let collapsedCats = new Set();

  function renderMenuCats() {
    const $cats = document.getElementById("menuCats");
    $cats.innerHTML = config.menuCategories.map((cat, ci) => `
      <div class="admin-cat" data-ci="${ci}">
        <div class="admin-cat-head">
          <div class="admin-cat-head__num">${ci + 1}</div>
          <div class="admin-cat-head__fields">
            <div class="admin-item-field">
              <label>日本語表記</label>
              <input type="text" class="cat-ja" value="${esc(cat.label)}" placeholder="例: カット">
            </div>
            <div class="admin-item-field">
              <label>英語表記</label>
              <input type="text" class="cat-en" value="${esc(cat.name)}" placeholder="例: CUT">
            </div>
          </div>
          <span class="admin-cat-head__count">${cat.items.length}件</span>
          <button class="icon-btn cat-collapse" title="折りたたむ">${collapsedCats.has(ci) ? "▸" : "▾"}</button>
          <button class="icon-btn cat-del" title="カテゴリ削除">✕</button>
        </div>
        <div class="admin-item-rows" style="${collapsedCats.has(ci) ? "display:none;" : ""}">
          ${cat.items.map((item, ii) => `
            <div class="admin-item-row ${item.hidden ? "is-hidden" : ""}" data-ii="${ii}">
              <div class="admin-item-row__top">
                <div class="admin-item-field admin-item-field--name">
                  <label>メニュー名</label>
                  <input type="text" class="item-name" value="${esc(item.name)}" placeholder="例: カット（フリー指名）">
                </div>
                <button type="button" class="item-visibility ${item.hidden ? "is-off" : ""}" title="タップで表示・非表示を切り替え（すぐ保存されます）">${item.hidden ? "非表示中" : "表示中"}</button>
                <button class="icon-btn item-del" title="このメニューを削除">✕</button>
              </div>
              <div class="admin-item-row__bottom">
                <div class="admin-item-field admin-item-field--num">
                  <label>所要時間</label>
                  <div class="admin-item-field__suffix">
                    <input type="number" class="item-duration" value="${Number(item.durationMin) || 0}" min="5" step="5">
                    <span>分</span>
                  </div>
                </div>
                <div class="admin-item-field admin-item-field--num">
                  <label>料金</label>
                  <div class="admin-item-field__prefix">
                    <span>¥</span>
                    <input type="number" class="item-price" value="${Number(item.price) || 0}" min="0" step="100">
                  </div>
                </div>
                <div class="admin-item-field admin-item-field--desc">
                  <label>説明（任意）</label>
                  <input type="text" class="item-desc" value="${esc(item.desc)}" placeholder="例: 根元から毛先まで">
                </div>
              </div>
              <label class="admin-item-check">
                <input type="checkbox" class="item-limited" ${item.limited ? "checked" : ""}>
                「期間限定」のタグを付ける
              </label>
              <div class="admin-item-row__photo">
                <div class="admin-item-field">
                  <label>写真URL（任意）</label>
                  <input type="text" class="item-image" value="${esc(item.image)}" placeholder="https://...">
                </div>
                <div class="admin-item-photo-upload">
                  ${item.image ? `<img class="admin-item-photo-preview" src="${esc(item.image)}" alt="">` : ""}
                  <label class="btn btn-ghost btn-small admin-upload-btn">
                    写真を選ぶ
                    <input type="file" class="item-image-file" accept="image/*" style="display:none;">
                  </label>
                  <span class="admin-upload-status"></span>
                </div>
              </div>
            </div>
          `).join("")}
        </div>
        <button class="admin-add-btn add-item" style="${collapsedCats.has(ci) ? "display:none;" : ""}">＋ メニューを追加</button>
      </div>
    `).join("");

    $cats.querySelectorAll(".admin-cat").forEach(($cat) => {
      const ci = Number($cat.dataset.ci);
      $cat.querySelector(".cat-collapse").addEventListener("click", () => {
        if (collapsedCats.has(ci)) collapsedCats.delete(ci);
        else collapsedCats.add(ci);
        renderMenuCats();
      });
      $cat.querySelector(".cat-del").addEventListener("click", () => {
        config.menuCategories.splice(ci, 1);
        renderMenuCats();
      });
      $cat.querySelector(".add-item").addEventListener("click", () => {
        config.menuCategories[ci].items.push({ id: newId("item"), name: "", durationMin: 60, price: 0, desc: "", image: "" });
        collapsedCats.delete(ci);
        renderMenuCats();
      });
      // 表示・非表示の切り替え（ボタンひとつで、その場で保存まで行う）
      $cat.querySelectorAll(".item-visibility").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const $row = btn.closest(".admin-item-row");
          const item = config.menuCategories[ci].items[Number($row.dataset.ii)];
          const paint = () => {
            btn.textContent = item.hidden ? "非表示中" : "表示中";
            btn.classList.toggle("is-off", !!item.hidden);
            $row.classList.toggle("is-hidden", !!item.hidden);
          };
          syncMenuFromDom();
          item.hidden = !item.hidden;
          paint();
          btn.disabled = true;
          const res = await saveConfig("menuMsg").catch(() => ({ success: false }));
          btn.disabled = false;
          if (!res || !res.success) {
            item.hidden = !item.hidden; // 保存できなかったら元に戻す
            paint();
          } else {
            showMsg("menuMsg", `「${item.name || "メニュー"}」を${item.hidden ? "非表示にしました（お客様の画面に出ません）" : "表示しました"}`, true);
          }
        });
      });
      $cat.querySelectorAll(".item-del").forEach((btn) => {
        btn.addEventListener("click", () => {
          const ii = Number(btn.closest(".admin-item-row").dataset.ii);
          config.menuCategories[ci].items.splice(ii, 1);
          renderMenuCats();
        });
      });
      $cat.querySelectorAll(".item-image-file").forEach((fileInput) => {
        fileInput.addEventListener("change", async () => {
          const file = fileInput.files[0];
          if (!file) return;
          const $row = fileInput.closest(".admin-item-row");
          const $status = $row.querySelector(".admin-upload-status");
          const $urlInput = $row.querySelector(".item-image");
          $status.textContent = "アップロード中…";
          let stage = "read";
          try {
            const resized = await resizeImageForUpload_(file);
            stage = "send";
            const res = await apiPost("uploadImage", {
              fileName: file.name,
              mimeType: resized.mimeType,
              dataBase64: resized.base64,
            });
            if (res.success) {
              $urlInput.value = res.url;
              $status.textContent = "完了しました（保存を忘れずに）";
              let $preview = $row.querySelector(".admin-item-photo-preview");
              if (!$preview) {
                $preview = document.createElement("img");
                $preview.className = "admin-item-photo-preview";
                $row.querySelector(".admin-item-photo-upload").prepend($preview);
              }
              $preview.src = res.url;
            } else {
              // 失敗した理由を、画面に出す（原因を突き止めやすくするため）
              const reasons = {
                unauthorized: "ログインの有効期限が切れました。ログインし直してください",
                server_error: "サーバー側でエラーが起きました（Googleドライブの許可が済んでいない可能性があります）",
                "unsupported file type": "この形式の写真は使えません（JPEG・PNG・WebP・GIFのみ）",
                "file too large": "写真が大きすぎます",
                "missing file": "写真を読み込めませんでした",
              };
              if (res.error === "drive_error") {
                const steps = { decode: "写真データの読み込み", folder: "保存フォルダの準備", create: "ドライブへの保存", share: "公開設定" };
                $status.textContent = `アップロードに失敗しました（Googleドライブ：${steps[res.step] || res.step}で失敗／${res.detail || ""}）`;
              } else {
                $status.textContent = `アップロードに失敗しました（${reasons[res.error] || "理由: " + (res.error || "不明")}）`;
              }
            }
          } catch (e) {
            $status.textContent = stage === "read"
              ? "アップロードに失敗しました（この写真を読み込めませんでした。別の写真でお試しください）"
              : "アップロードに失敗しました（通信できませんでした。電波の良いところで、もう一度お試しください）";
          }
          fileInput.value = "";
        });
      });
    });
  }

  // 写真を長辺900pxほどに縮小してからアップロードする（通信量・表示速度のため）
  function resizeImageForUpload_(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const reader = new FileReader();
      reader.onload = () => {
        img.onload = () => {
          const maxSide = 900;
          const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
          resolve({ base64: dataUrl.split(",")[1], mimeType: "image/jpeg" });
        };
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function saveMenu() {
    syncMenuFromDom();
    saveConfig("menuMsg");
  }
  // 画面で入力中の内容を config に反映する（保存はしない）
  function syncMenuFromDom() {
    document.querySelectorAll("#menuCats .admin-cat").forEach(($cat) => {
      const ci = Number($cat.dataset.ci);
      config.menuCategories[ci].name = $cat.querySelector(".cat-en").value.trim();
      config.menuCategories[ci].label = $cat.querySelector(".cat-ja").value.trim();
      $cat.querySelectorAll(".admin-item-row").forEach(($row) => {
        const ii = Number($row.dataset.ii);
        const item = config.menuCategories[ci].items[ii];
        item.name = $row.querySelector(".item-name").value.trim();
        item.durationMin = Number($row.querySelector(".item-duration").value) || 30;
        item.price = Number($row.querySelector(".item-price").value) || 0;
        item.desc = $row.querySelector(".item-desc").value.trim();
        item.image = $row.querySelector(".item-image").value.trim();
        item.limited = $row.querySelector(".item-limited").checked;
      });
    });
  }

  // ---------- 店舗設定・パスワード変更 ----------
  function renderSettings() {
    if (!config.emailMessage) config.emailMessage = { intro: "", closing: "" };
    const em = config.emailMessage;
    $adminContainer.innerHTML = `
      <div class="admin-section-head"><h2>店舗設定</h2>
        <button class="btn btn-primary btn-small" id="settingsSave">保存する</button>
      </div>
      ${msgHtml("settingsMsg")}
      <div class="field"><label>店舗名</label><input type="text" id="s_name" value="${esc(config.salonName)}"></div>
      <div class="field"><label>キャッチコピー</label><input type="text" id="s_tagline" value="${esc(config.tagline)}"></div>
      <div class="admin-row-2">
        <div class="field"><label>電話番号</label><input type="text" id="s_tel" value="${esc(config.tel)}"></div>
        <div class="field"><label>住所</label><input type="text" id="s_address" value="${esc(config.address)}"></div>
      </div>
      <div class="field">
        <label>駐車場案内（任意）</label>
        <textarea id="s_parking" placeholder="例: 店舗前に2台分あり／近隣コインパーキングをご利用ください">${esc(config.parkingInfo)}</textarea>
        <p style="color:var(--ink2);font-size:0.76rem;margin-top:6px;">入力すると、お客様への確認メールに自動で記載されます。</p>
      </div>
      <div class="field">
        <label>予約受付をいつまで解放するか（任意）</label>
        <input type="date" id="s_bookingOpenUntil" value="${esc(config.bookingOpenUntil)}">
        <p style="color:var(--ink2);font-size:0.76rem;margin-top:6px;">空欄の場合は「今月末まで」が自動で使われ、月が変わると翌月分が自動的に開放されます。先の月まで前倒しでお客様に予約を開放したいときだけ、ここに日付を入れてください。</p>
      </div>

      <hr style="border:none;border-top:1px solid var(--line);margin:26px 0;">
      <h2 style="font-size:1rem;">お客様への確認メールの文面</h2>
      <p style="color:var(--ink2);font-size:0.82rem;margin-top:-6px;">予約が入るとお客様に自動で届く確認メールの、あいさつ文と結びの文だけを自由に変更できます（予約内容や店舗情報は自動で入るので変更不要です）。</p>
      ${msgHtml("emailMsg")}
      <div class="field"><label>書き出しのあいさつ文</label><textarea id="e_intro" placeholder="例: ご予約ありがとうございます。以下の内容で承りました。">${esc(em.intro)}</textarea></div>
      <div class="field"><label>結びの文</label><textarea id="e_closing" placeholder="例: 当日のご来店を心よりお待ちしております。">${esc(em.closing)}</textarea></div>
      <div class="btn-row">
        <button class="btn btn-ghost" id="emailSave">メール文面を保存する</button>
      </div>

      <hr style="border:none;border-top:1px solid var(--line);margin:26px 0;">
      <h2 style="font-size:1rem;" id="pwSection">管理者パスワードの変更</h2>
      <p style="color:var(--ink2);font-size:0.82rem;margin-top:-6px;">お客様の個人情報を守るため、他の人に推測されにくいパスワードにしてください。<br>10文字以上で、英字・数字・記号のうち2種類以上を組み合わせます。</p>
      ${msgHtml("pwMsg")}
      <div class="field"><label>現在のパスワード</label><input type="password" id="curPw" autocomplete="current-password"></div>
      <div class="admin-row-2">
        <div class="field"><label>新しいパスワード（10文字以上）</label><input type="password" id="newPw" autocomplete="new-password"></div>
        <div class="field"><label>確認用</label><input type="password" id="newPw2" autocomplete="new-password"></div>
      </div>
      <div class="btn-row">
        <button class="btn btn-ghost" id="pwSave">パスワードを変更する</button>
      </div>
    `;
    document.getElementById("settingsSave").addEventListener("click", () => {
      config.salonName = document.getElementById("s_name").value.trim();
      config.tagline = document.getElementById("s_tagline").value.trim();
      config.tel = document.getElementById("s_tel").value.trim();
      config.address = document.getElementById("s_address").value.trim();
      config.parkingInfo = document.getElementById("s_parking").value.trim();
      config.bookingOpenUntil = document.getElementById("s_bookingOpenUntil").value.trim();
      saveConfig("settingsMsg").then(() => { $adminSalonName.textContent = `${config.salonName} 管理画面`; });
    });
    document.getElementById("emailSave").addEventListener("click", () => {
      config.emailMessage = {
        intro: document.getElementById("e_intro").value.trim(),
        closing: document.getElementById("e_closing").value.trim(),
      };
      saveConfig("emailMsg");
    });
    document.getElementById("pwSave").addEventListener("click", async () => {
      const cur = document.getElementById("curPw").value;
      const p1 = document.getElementById("newPw").value;
      const p2 = document.getElementById("newPw2").value;
      if (!cur) return showMsg("pwMsg", "現在のパスワードを入力してください", false);
      if (p1.length < 10) return showMsg("pwMsg", "新しいパスワードは10文字以上にしてください", false);
      if (p1 !== p2) return showMsg("pwMsg", "確認用パスワードが一致しません", false);
      // 古いバックエンド（ログイン証に未対応）では、現在のパスワードを adminPassword として送る
      const res = await apiPost("adminChangePassword", { currentPassword: cur, newPassword: p1, ...(adminToken ? {} : { adminPassword: cur }) });
      if (res.success) {
        if (res.token) {
          adminToken = res.token;
          sessionStorage.setItem("salon_admin_token", adminToken);
        } else {
          legacyPassword = p1;
          sessionStorage.setItem("salon_admin_password", p1);
        }
        weakPassword = false;
        renderWeakBanner();
        ["curPw", "newPw", "newPw2"].forEach((id) => { document.getElementById(id).value = ""; });
        showMsg("pwMsg", "パスワードを変更しました。次回のログインから新しいパスワードを使ってください。", true);
      } else {
        showMsg("pwMsg", res.error || "変更に失敗しました", false);
      }
    });
  }

  // ---------- 共通保存 ----------
  async function saveConfig(msgId) {
    const res = await apiPost("adminUpdateConfig", { config });
    if (res.success) showMsg(msgId, "保存しました", true);
    else showMsg(msgId, "保存に失敗しました", false);
    return res;
  }

  init();
})();
