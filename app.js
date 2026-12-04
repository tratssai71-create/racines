// ==============================================
// サロン予約システム フロントエンドロジック
// SALON_CONFIG.API_URL が空の間は「デモモード」で動作します。
// ==============================================

(() => {
  const CFG = SALON_CONFIG;
  const STEP_LABELS = ["メニュー", "日時", "情報", "確認"];
  const DOW_JA = ["日", "月", "火", "水", "木", "金", "土"];
  // 画面に埋め込む文字を無害化する（お客様の入力などに含まれる < > " ' & を無効化）
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const DAYS_PER_PAGE = 7;
  const isDemo = !CFG.API_URL;

  // 予約受付は基本「今月分のみ」（月が変わると翌月分が自動的に開放される）。
  // ただし管理画面で「予約受付をいつまで解放するか」が設定されている場合はそちらを優先し、
  // サロン側の好きなタイミングで先の月まで前倒しで開放できるようにする。
  function maxAdvanceDays() {
    const now = new Date();
    if (CFG.bookingOpenUntil) {
      const [y, m, d] = CFG.bookingOpenUntil.split("-").map(Number);
      const until = new Date(y, m - 1, d);
      const diffDays = Math.round((until - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / (24 * 60 * 60 * 1000)) + 1;
      if (diffDays > 0) return diffDays;
    }
    const lastDateOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    return lastDateOfMonth - now.getDate() + 1;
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

  // ---------- お客様情報の記憶（ログイン不要・ブラウザに保存） ----------
  const PROFILE_KEY = "salon_customer_profile";
  function loadSavedProfile() {
    try {
      const raw = localStorage.getItem(PROFILE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }
  function saveProfile(customer) {
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify({
        name: customer.name, kana: customer.kana, tel: customer.tel, email: customer.email, age: customer.age,
      }));
    } catch (e) { /* localStorageが使えない環境は無視 */ }
  }
  const savedProfile = loadSavedProfile();

  const state = {
    step: 1,
    menu: null,
    date: null, // "YYYY-MM-DD"
    time: null, // "HH:MM"
    customer: {
      name: savedProfile?.name || "",
      kana: savedProfile?.kana || "",
      tel: savedProfile?.tel || "",
      email: savedProfile?.email || "",
      age: savedProfile?.age || "",
      concern: "",
      note: "",
    },
    gridStartOffset: 0, // 表示中の週の開始日（今日からの日数）
    slotsCache: {},
  };

  const $steps = document.getElementById("steps");
  const $container = document.getElementById("stepContainer");
  const $demoBanner = document.getElementById("demoBanner");
  const $salonName = document.getElementById("salonName");
  const $salonTagline = document.getElementById("salonTagline");
  const $salonMeta = document.getElementById("salonMeta");
  const $salonFooterMeta = document.getElementById("salonFooterMeta");

  // 本番モード（API_URL設定済み）では、店名・メニュー・スタッフ・営業時間などの
  // 「内容」はGAS側（管理画面で編集可能）から毎回取得し、config.js の値は上書きされる。
  // 前回取得した設定を端末に記憶しておき、2回目以降は待たずに即表示する（裏で最新版に更新）。
  const CONFIG_CACHE_KEY = "salon_config_cache";
  function readCachedConfig() {
    try {
      const raw = localStorage.getItem(CONFIG_CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }
  function writeCachedConfig(config) {
    try { localStorage.setItem(CONFIG_CACHE_KEY, JSON.stringify(config)); } catch (e) { /* 無視 */ }
  }
  async function fetchRuntimeConfig() {
    const res = await fetch(`${CFG.API_URL}?action=getConfig`);
    const json = await res.json();
    return json.success ? json.config : null;
  }

  function renderHeader() {
    document.title = `ご予約 | ${CFG.salonName}`;
    $salonName.textContent = CFG.salonName;
    if (CFG.tagline) $salonTagline.textContent = CFG.tagline;
    $salonMeta.textContent = `${CFG.address}　TEL ${CFG.tel}`;
    $salonFooterMeta.textContent = `${CFG.salonName}　${CFG.address}　TEL ${CFG.tel}`;
    if (isDemo) $demoBanner.style.display = "block";
  }
  renderHeader();

  function pad2(n) { return String(n).padStart(2, "0"); }
  function dateKey(y, m, d) { return `${y}-${pad2(m + 1)}-${pad2(d)}`; }
  function todayKey() {
    const t = new Date();
    return dateKey(t.getFullYear(), t.getMonth(), t.getDate());
  }
  function fmtPrice(n) { return `¥${n.toLocaleString("ja-JP")}`; }
  function fmtDateLabel(key) {
    const [y, m, d] = key.split("-").map(Number);
    const dow = DOW_JA[new Date(y, m - 1, d).getDay()];
    return `${y}年${m}月${d}日（${dow}）`;
  }

  function allMenuItems() {
    return CFG.menuCategories.flatMap((cat) => cat.items.map((item) => ({ ...item, categoryLabel: cat.label })));
  }
  function findMenuItem(id) {
    return allMenuItems().find((m) => m.id === id) || null;
  }

  // ---------- ステップインジケーター ----------
  function renderSteps() {
    $steps.innerHTML = STEP_LABELS.map((label, i) => {
      const n = i + 1;
      const cls = n < state.step ? "done" : n === state.step ? "active" : "";
      return `<div class="step-dot ${cls}">${label}</div>`;
    }).join("");
  }

  // ---------- モックAPI（デモモード） ----------
  function loadDemoReservations() {
    try {
      return JSON.parse(localStorage.getItem("demo_reservations") || "[]");
    } catch (e) {
      return [];
    }
  }
  function saveDemoReservation(r) {
    const list = loadDemoReservations();
    list.push(r);
    localStorage.setItem("demo_reservations", JSON.stringify(list));
  }

  function getBusinessHours(dateKeyStr) {
    return CFG.businessHours[dateKeyStr] || CFG.businessHours.default;
  }

  function toMinutes(hhmm) {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
  }
  function toHHMM(mins) {
    return `${pad2(Math.floor(mins / 60))}:${pad2(mins % 60)}`;
  }

  // 営業時間内の全タイムラベル（○×表の行）。休業日や個々の予約可否には関知しない。
  function allTimeLabels() {
    const hours = CFG.businessHours.default;
    const openMin = toMinutes(hours.open);
    const closeMin = toMinutes(hours.close);
    const labels = [];
    for (let t = openMin; t < closeMin; t += CFG.slotIntervalMin) labels.push(toHHMM(t));
    return labels;
  }

  function addDays(dateStr, days) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(y, m - 1, d + days);
    return dateKey(dt.getFullYear(), dt.getMonth(), dt.getDate());
  }
  function dowOfDateStr(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    return new Date(y, m - 1, d).getDay();
  }

  // 取得中のリクエスト自体をキャッシュする（先読み中に同じ日を重ねて取りに行かないため）
  function fetchSlots(dateStr, durationMin) {
    const cacheKey = `${dateStr}_${durationMin}`;
    if (state.slotsCache[cacheKey]) return state.slotsCache[cacheKey];

    const promise = (async () => {
      if (isDemo) return mockFetchSlots(dateStr, durationMin);
      const url = `${CFG.API_URL}?action=getSlots&date=${encodeURIComponent(dateStr)}&durationMin=${durationMin}`;
      const res = await fetch(url);
      const json = await res.json();
      return json.slots || [];
    })();
    state.slotsCache[cacheKey] = promise;
    promise.catch(() => { delete state.slotsCache[cacheKey]; });
    return promise;
  }

  // 指定した位置から1週間分の空き状況を、裏で先に取得しておく
  function prefetchWeekSlots(startOffset) {
    if (!state.menu) return;
    const todK = todayKey();
    for (let i = 0; i < DAYS_PER_PAGE; i++) {
      if (startOffset + i >= maxAdvanceDays()) continue;
      const d = addDays(todK, startOffset + i);
      if (CFG.closedWeekdays.includes(dowOfDateStr(d))) continue;
      fetchSlots(d, state.menu.durationMin).catch(() => {});
    }
  }

  // メニューを選んだ時点で、最初の1週間分を先に取得しておく
  function prefetchFirstWeekSlots() {
    prefetchWeekSlots(0);
  }

  // 今の週を表示し終えたら、「次の7日」で見る週を先に取得しておく（押したらすぐ表示できる）
  function prefetchNextWeekSlots() {
    if (state.gridStartOffset + DAYS_PER_PAGE >= maxAdvanceDays()) return;
    prefetchWeekSlots(Math.min(maxAdvanceDays() - DAYS_PER_PAGE, state.gridStartOffset + DAYS_PER_PAGE));
  }

  function mockFetchSlots(dateStr, durationMin) {
    const hours = getBusinessHours(dateStr);
    const openMin = toMinutes(hours.open);
    const closeMin = toMinutes(hours.close);
    const booked = loadDemoReservations().filter((r) => r.date === dateStr);
    const bookedRanges = booked.map((r) => {
      const menu = findMenuItem(r.menuId);
      const start = toMinutes(r.time);
      return [start, start + (menu ? menu.durationMin : 60)];
    });

    const slots = [];
    for (let t = openMin; t + durationMin <= closeMin; t += CFG.slotIntervalMin) {
      const end = t + durationMin;
      const overlaps = bookedRanges.some(([bs, be]) => t < be && end > bs);
      if (!overlaps) slots.push(toHHMM(t));
    }

    // 当日は現在時刻より前のスロットを除外
    const now = new Date();
    const todK = todayKey();
    if (dateStr === todK) {
      const nowMin = now.getHours() * 60 + now.getMinutes();
      return slots.filter((s) => toMinutes(s) > nowMin + 30);
    }
    return slots;
  }

  async function submitReservation(payload) {
    if (isDemo) {
      await new Promise((r) => setTimeout(r, 500));
      const id = `RSV-${payload.date.replace(/-/g, "")}-${Math.floor(1000 + Math.random() * 9000)}`;
      saveDemoReservation({ ...payload, reservationId: id });
      return { success: true, reservationId: id };
    }
    const res = await fetch(CFG.API_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
    });
    return res.json();
  }

  // ---------- 各ステップ描画 ----------
  let lastRenderedStep = null;
  function render() {
    const stepChanged = lastRenderedStep !== null && lastRenderedStep !== state.step;
    lastRenderedStep = state.step;
    renderSteps();
    if (state.step === 1) renderMenuStep();
    else if (state.step === 2) renderDateTimeStep();
    else if (state.step === 3) renderInfoStep();
    else if (state.step === 4) renderConfirmStep();
    else if (state.step === 5) renderDoneStep();
    // 長いメニュー一覧の下のほうでタップしても、次の画面の先頭から見えるようにする。
    // 日時の画面は空き状況を取得してから組み上がるので、その完了後にスクロールする。
    if (stepChanged) pendingScroll = true;
    if (pendingScroll && state.step !== 2) scrollToSteps();
  }
  // メニュー名・説明から、目印のタグ（新規・キャンペーン など）を付ける
  function menuTags(m) {
    const text = `${m.name || ""} ${m.desc || ""}`;
    const tags = [];
    if (/新規|初回|はじめて|初めて/.test(text)) tags.push({ kind: "new", label: "新規" });
    if (m.limited || /キャンペーン|期間限定|クリスマス|特別/.test(text) || /campaign/i.test(m.image || "")) {
      tags.push({ kind: "limited", label: "期間限定" });
    }
    if (/サブスク/.test(text)) tags.push({ kind: "sub", label: "サブスク会員" });
    if (!tags.some((t) => t.kind === "new" || t.kind === "sub")) tags.push({ kind: "all", label: "全員" });
    return tags;
  }

  let pendingScroll = false;
  function scrollToSteps() {
    pendingScroll = false;
    $steps.scrollIntoView({ block: "start" });
  }

  function renderMenuStep() {
    $container.innerHTML = `
      <h2>メニューを選択してください</h2>
      <p class="option-item__meta" style="margin:-10px 0 16px;">メニューをタップすると、そのまま日時の選択に進みます。</p>
      ${CFG.menuCategories.map((cat) => ({ ...cat, items: cat.items.filter((m) => !m.hidden) }))
        .filter((cat) => cat.items.length > 0)
        .map((cat) => `
        <div class="menu-category">
          ${cat.image ? `<div class="menu-category__photo"><img src="${esc(cat.image)}" alt="${esc(cat.label)}" loading="lazy" decoding="async"></div>` : ""}
          <div class="menu-category__head">
            <span class="menu-category__en">${esc(cat.name)}</span>
            <span class="menu-category__ja">${esc(cat.label)}</span>
          </div>
          <div class="menu-list">
            ${cat.items.map((m) => {
              const tags = menuTags(m);
              return `
              <div class="option-item menu-card ${state.menu?.id === m.id ? "selected" : ""}" data-id="${esc(m.id)}" role="button" tabindex="0">
                ${tags.length ? `<div class="menu-card__tags">${tags.map((t) => `<span class="menu-tag menu-tag--${t.kind}">${esc(t.label)}</span>`).join("")}</div>` : ""}
                <div class="menu-card__name">${esc(m.name)}</div>
                <div class="menu-card__row">
                  <div class="menu-card__photo">
                    ${m.image
                      ? `<img src="${esc(m.image)}" alt="${esc(m.name)}" loading="lazy" decoding="async">`
                      : `<div class="menu-card__nophoto">${esc(cat.name || cat.label || "")}</div>`}
                  </div>
                  <div class="menu-card__info">
                    ${m.desc ? `<p class="menu-card__desc">${esc(m.desc)}</p>` : ""}
                    <p class="menu-card__time">所要時間目安：約${Number(m.durationMin) || 0}分</p>
                  </div>
                </div>
                <div class="menu-card__foot">
                  <span class="menu-card__price">${Number(m.price) > 0 ? fmtPrice(m.price) : ""}</span>
                  <span class="menu-card__btn">空き状況を見る・予約する</span>
                </div>
              </div>`;
            }).join("")}
          </div>
        </div>
      `).join("")}
    `;
    $container.querySelectorAll(".option-item").forEach((el) => {
      el.addEventListener("click", () => {
        state.menu = findMenuItem(el.dataset.id);
        state.date = null;
        state.time = null;
        state.gridStartOffset = 0;
        prefetchFirstWeekSlots();
        state.step = 2;
        render();
      });
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); el.click(); }
      });
    });
  }

  async function renderDateTimeStep() {
    const todK = todayKey();
    const pageDates = Array.from({ length: DAYS_PER_PAGE }, (_, i) => addDays(todK, state.gridStartOffset + i));
    const timeLabels = allTimeLabels();

    $container.innerHTML = `
      <h2>日時を選択してください</h2>
      <p class="option-item__meta" style="margin:-10px 0 16px;">${esc(state.menu.categoryLabel)} - ${esc(state.menu.name)}（約${state.menu.durationMin}分）</p>
      <div class="loading">空き状況を確認しています…</div>
    `;

    // 受付期間より先の日は、空きを取得せず「受付前」にする（サーバー側でも同じ期間で制限している）
    const limitDays = maxAdvanceDays();
    const notYetOpen = new Set(pageDates.filter((d, i) => state.gridStartOffset + i >= limitDays));

    const slotsByDate = {};
    await Promise.all(
      pageDates.map(async (d) => {
        slotsByDate[d] = CFG.closedWeekdays.includes(dowOfDateStr(d)) || notYetOpen.has(d) ? [] : await fetchSlots(d, state.menu.durationMin);
      })
    );

    const headerCells = pageDates.map((d) => {
      const day = Number(d.split("-")[2]);
      const dow = dowOfDateStr(d);
      const closed = CFG.closedWeekdays.includes(dow);
      const dowCls = dow === 0 ? "sun" : dow === 6 ? "sat" : "";
      return `<th class="avail-th ${dowCls}"><span class="avail-th__d">${day}</span><span class="avail-th__w">${DOW_JA[dow]}</span>${closed ? '<span class="avail-th__closed">休</span>' : notYetOpen.has(d) ? '<span class="avail-th__closed" style="color:var(--ink3);">受付前</span>' : ""}</th>`;
    }).join("");

    const bodyRows = timeLabels.map((label) => {
      const cells = pageDates.map((d) => {
        const available = slotsByDate[d].includes(label);
        if (available) {
          return `<td class="avail-td avail-td--open" data-date="${d}" data-time="${label}">○</td>`;
        }
        return `<td class="avail-td avail-td--closed">×</td>`;
      }).join("");
      return `<tr><th class="avail-th-time">${label}</th>${cells}</tr>`;
    }).join("");

    $container.innerHTML = `
      <h2>日時を選択してください</h2>
      <p class="option-item__meta" style="margin:-10px 0 16px;">${esc(state.menu.categoryLabel)} - ${esc(state.menu.name)}（約${state.menu.durationMin}分）</p>
      <div class="avail-nav">
        <button id="prevWeek" ${state.gridStartOffset <= 0 ? "disabled" : ""}>‹ 前の7日</button>
        <span class="avail-nav__label">${fmtDateLabel(pageDates[0]).replace(/（.+）/, "")} 〜 ${fmtDateLabel(pageDates[pageDates.length - 1]).replace(/（.+）/, "")}</span>
        <button id="nextWeek" ${state.gridStartOffset + DAYS_PER_PAGE >= maxAdvanceDays() ? "disabled" : ""}>次の7日 ›</button>
      </div>
      <div class="avail-scroll">
        <table class="avail-table">
          <thead><tr><th class="avail-th-time"></th>${headerCells}</tr></thead>
          <tbody>${bodyRows}</tbody>
        </table>
      </div>
      <p class="avail-legend">○ … ご予約可能　× … 予約不可・受付終了</p>
      <div class="btn-row">
        <button class="btn btn-ghost" id="back">戻る</button>
      </div>
    `;

    if (pendingScroll) scrollToSteps();
    prefetchNextWeekSlots();

    document.getElementById("prevWeek").addEventListener("click", () => {
      state.gridStartOffset = Math.max(0, state.gridStartOffset - DAYS_PER_PAGE);
      render();
    });
    document.getElementById("nextWeek").addEventListener("click", () => {
      state.gridStartOffset = Math.min(maxAdvanceDays() - DAYS_PER_PAGE, state.gridStartOffset + DAYS_PER_PAGE);
      render();
    });
    $container.querySelectorAll(".avail-td--open").forEach((el) => {
      el.addEventListener("click", () => {
        state.date = el.dataset.date;
        state.time = el.dataset.time;
        state.step = 3;
        render();
      });
    });
    document.getElementById("back").addEventListener("click", () => { state.step = 1; render(); });
  }

  function renderInfoStep() {
    const c = state.customer;
    $container.innerHTML = `
      <h2>お客様情報を入力してください</h2>
      <div class="field" id="f-name">
        <label>お名前 <span style="color:var(--danger)">*</span></label>
        <input type="text" id="name" value="${esc(c.name)}" placeholder="山田 太郎">
        <div class="field-error">お名前を入力してください</div>
      </div>
      <div class="field" id="f-kana">
        <label>フリガナ <span style="color:var(--danger)">*</span></label>
        <input type="text" id="kana" value="${esc(c.kana)}" placeholder="ヤマダ タロウ">
        <div class="field-error">フリガナをカタカナで入力してください</div>
      </div>
      <div class="field" id="f-tel">
        <label>電話番号 <span style="color:var(--danger)">*</span></label>
        <input type="tel" id="tel" value="${esc(c.tel)}" placeholder="09012345678">
        <div class="field-error">正しい電話番号を入力してください</div>
      </div>
      <div class="field" id="f-email">
        <label>メールアドレス <span style="color:var(--danger)">*</span></label>
        <input type="email" id="email" value="${esc(c.email)}" placeholder="example@mail.com">
        <div class="field-error">正しいメールアドレスを入力してください</div>
      </div>
      <div class="field" id="f-age">
        <label>年齢 <span style="color:var(--danger)">*</span></label>
        <select id="age">
          ${Array.from({ length: 99 }, (_, i) => i + 1).map((n) => `<option value="${n}" ${String(c.age || 30) === String(n) ? "selected" : ""}>${n}歳</option>`).join("")}
        </select>
        <div class="field-error">年齢を選択してください</div>
      </div>
      <div class="field" id="f-concern">
        <label>お悩み <span style="color:var(--danger)">*</span></label>
        <input type="text" id="concern" value="${esc(c.concern)}" placeholder="例: 肩こり、頭痛、疲れが取れない">
        <div class="field-error">お悩みを入力してください</div>
      </div>
      <div style="position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden;" aria-hidden="true">
        <label>会社URL（入力しないでください）<input type="text" id="company_url" tabindex="-1" autocomplete="off"></label>
      </div>
      <div class="field">
        <label>ご要望・備考（任意）</label>
        <textarea id="note" placeholder="ご要望があればご記入ください">${esc(c.note)}</textarea>
      </div>
      <div class="btn-row">
        <button class="btn btn-ghost" id="back">戻る</button>
        <button class="btn btn-primary" id="next">確認画面へ</button>
      </div>
    `;
    document.getElementById("back").addEventListener("click", () => { state.step = 2; render(); });
    document.getElementById("next").addEventListener("click", () => {
      const name = document.getElementById("name").value.trim();
      const kana = document.getElementById("kana").value.trim();
      const tel = document.getElementById("tel").value.trim();
      const email = document.getElementById("email").value.trim();
      const age = document.getElementById("age").value.trim();
      const concern = document.getElementById("concern").value.trim();
      const note = document.getElementById("note").value.trim();

      const kanaOk = /^[ァ-ヶー\s　]+$/.test(kana);
      const telOk = /^[0-9\-+()]{9,15}$/.test(tel);
      const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
      const ageOk = /^[0-9]{1,3}$/.test(age) && Number(age) >= 1 && Number(age) <= 110;

      document.getElementById("f-name").classList.toggle("invalid", !name);
      document.getElementById("f-kana").classList.toggle("invalid", !kanaOk);
      document.getElementById("f-tel").classList.toggle("invalid", !telOk);
      document.getElementById("f-email").classList.toggle("invalid", !emailOk);
      document.getElementById("f-age").classList.toggle("invalid", !ageOk);
      document.getElementById("f-concern").classList.toggle("invalid", !concern);

      if (!name || !kanaOk || !telOk || !emailOk || !ageOk || !concern) return;

      state.hp = document.getElementById("company_url").value;
      state.customer = { name, kana, tel, email, age, concern, note };
      state.step = 4;
      render();
    });
  }

  function renderConfirmStep() {
    const c = state.customer;
    $container.innerHTML = `
      <h2>ご予約内容の確認</h2>
      <ul class="confirm-list">
        <li><span>メニュー</span><span>${esc(state.menu.categoryLabel)} - ${esc(state.menu.name)}（${fmtPrice(state.menu.price)}）</span></li>
        <li><span>日時</span><span>${fmtDateLabel(state.date)} ${state.time}〜</span></li>
        <li><span>お名前</span><span>${esc(c.name)}</span></li>
        <li><span>フリガナ</span><span>${esc(c.kana)}</span></li>
        <li><span>電話番号</span><span>${esc(c.tel)}</span></li>
        <li><span>メール</span><span>${esc(c.email)}</span></li>
        <li><span>年齢</span><span>${esc(c.age)}歳</span></li>
        <li><span>お悩み</span><span>${esc(c.concern)}</span></li>
        ${c.note ? `<li><span>備考</span><span>${esc(c.note)}</span></li>` : ""}
      </ul>
      <div class="notice">この内容で送信すると、まずサロンにて予約リクエストとして受け付けます。サロン側の承認後に、ご入力いただいたメールアドレス宛に「予約確定」の確認メールが送信されます。</div>
      <div class="btn-row">
        <button class="btn btn-ghost" id="back">戻る</button>
        <button class="btn btn-primary" id="confirm">予約を確定する</button>
      </div>
    `;
    document.getElementById("back").addEventListener("click", () => { state.step = 3; render(); });
    document.getElementById("confirm").addEventListener("click", async (e) => {
      e.target.disabled = true;
      e.target.textContent = "送信中…";
      const payload = {
        action: "createReservation",
        menuId: state.menu.id,
        menuName: state.menu.name,
        durationMin: state.menu.durationMin,
        price: state.menu.price,
        date: state.date,
        time: state.time,
        name: c.name,
        kana: c.kana,
        tel: c.tel,
        email: c.email,
        age: c.age,
        concern: c.concern,
        note: c.note,
        hp: state.hp || "",
      };
      try {
        const result = await submitReservation(payload);
        if (result.success) {
          saveProfile(c);
          addManageToken(result.manageToken);
          state.reservationId = result.reservationId;
          state.step = 5;
          render();
        } else {
          const messages = {
            too_many_requests: "短時間にご利用が集中しています。しばらく時間をおいてから、もう一度お試しください。",
            too_many_reservations: "同じメールアドレスで同時に入れられる予約は5件までです。",
            out_of_range: "この日はまだ予約を受け付けていません。別の日をお選びください。",
            invalid_input: "入力内容を確認してください。",
          };
          alert(messages[result.error] || "予約に失敗しました。時間を変えて再度お試しください。");
          if (result.error === "too_many_requests" || result.error === "invalid_input") {
            e.target.disabled = false;
            e.target.textContent = "予約を確定する";
          } else {
            state.step = 2;
            state.slotsCache = {};
            render();
          }
        }
      } catch (err) {
        alert("通信エラーが発生しました。しばらくしてから再度お試しください。");
        e.target.disabled = false;
        e.target.textContent = "予約を確定する";
      }
    });
  }

  function renderDoneStep() {
    $container.innerHTML = `
      <div class="done-icon">✓</div>
      <p class="done-title">ご予約リクエストを受け付けました</p>
      <p class="done-sub">${isDemo ? "（デモモードのため実際の予約は反映されていません）" : "サロンにて内容を確認のうえ承認いたします。承認後、確定のご案内メールをお送りします。"}</p>
      <div class="reservation-id">${esc(state.reservationId)}</div>
      <ul class="confirm-list">
        <li><span>メニュー</span><span>${esc(state.menu.name)}</span></li>
        <li><span>日時</span><span>${fmtDateLabel(state.date)} ${state.time}〜</span></li>
      </ul>
      <div class="btn-row">
        <button class="btn btn-primary" id="restart">新しく予約する</button>
      </div>
      <div class="btn-row" style="margin-top:10px;">
        <a class="btn" href="mypage.html">ご予約の確認・キャンセルはこちら</a>
      </div>
    `;
    document.getElementById("restart").addEventListener("click", () => {
      state.step = 1;
      state.menu = null;
      state.date = null;
      state.time = null;
      const p = loadSavedProfile();
      state.customer = { name: p?.name || "", kana: p?.kana || "", tel: p?.tel || "", email: p?.email || "", age: p?.age || "", concern: "", note: "" };
      state.slotsCache = {};
      state.gridStartOffset = 0;
      render();
    });
  }

  (async () => {
    if (isDemo) {
      renderHeader();
      render();
      return;
    }
    const cached = readCachedConfig();
    if (cached) {
      // 記憶していた設定ですぐ表示し、最新の設定は裏で取得して差があれば更新する
      Object.assign(CFG, cached);
      renderHeader();
      render();
      try {
        const fresh = await fetchRuntimeConfig();
        if (fresh) {
          const changed = JSON.stringify(fresh) !== JSON.stringify(cached);
          writeCachedConfig(fresh);
          if (changed) {
            Object.assign(CFG, fresh);
            renderHeader();
            if (state.step === 1) render();
          }
        }
      } catch (e) {
        console.error("設定の更新に失敗しました", e);
      }
      return;
    }
    try {
      const fresh = await fetchRuntimeConfig();
      if (fresh) {
        Object.assign(CFG, fresh);
        writeCachedConfig(fresh);
      }
    } catch (e) {
      console.error("設定の取得に失敗しました", e);
    }
    renderHeader();
    render();
  })();
})();
