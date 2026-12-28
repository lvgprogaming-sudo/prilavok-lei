(function () {
  "use strict";

  const AUTH_TOKEN_KEY = "prilavok_lei_auth_token_v2";
  const GH_AUTH_KEY = "prilavok_lei_gh_admin_v1";
  const STATIC_GUEST_KEY = "prilavok_lei_static_guest_v1";
  const CART_KEY = "prilavok_lei_cart_v1";
  try {
    localStorage.removeItem("prilavok_lei_comments_v1");
    localStorage.removeItem("prilavok_lei_catalog_v1");
    localStorage.removeItem("prilavok_lei_auth_token_v1");
  } catch (e) {}

  const WEIGHT_PRESETS = ["200 г", "300 г", "500 г", "1 кг", "4 шт", "5 шт", "порция"];
  const INLINE_DISC_PRESETS = [0, 10, 15, 20];
  const PORTION_STEPS = [1, 2, 3, 4];

  let catalogData = cloneDefault();
  let commentsList = [];
  let cart = loadCart();
  const selectedMultipliers = {};

  // Авторизация (полностью автономно на самом сайте: без ботов и без паролей)
  let authToken = localStorage.getItem(AUTH_TOKEN_KEY) || "";
  let currentUser = null;
  let qrPollTimer = null;
  let activeQrNonce = "";
  let pendingScannedQrNonce = "";
  let primaryAdminTelegram =
    (catalogData.store.auth && catalogData.store.auth.primaryAdminUsername) || "HuKoH52";
  let isLocalhost = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  let serverReachable = false;

  // UI state
  let activeCategory = "all";
  let searchQuery = "";
  let onlyAvailable = false;
  let onlyDiscount = false;
  let editorMode = false;
  let deliveryMethod = "pickup";
  let appliedPromoCode = "";
  let quickPhotoTargetId = null;
  let selectedCommentRating = 5;
  let modalDroppedDataUrl = "";
  let adDroppedDataUrl = "";
  // На телефонах категории изначально закрыты (аккордеон), открываются по нажатию
  const expandedMobileCats = new Set();
  let activeVisitkaProductId = null;

  // Простая защита от ботов: скрытое поле-ловушка + время заполнения формы (проверяется на сервере)
  const pageLoadedAt = Date.now();
  const formOpenedAt = {};
  function markFormOpened(key) {
    formOpenedAt[key] = Date.now();
  }
  function botGuardFields(formEl, key) {
    const hp = formEl ? formEl.querySelector(".hp-field") : null;
    return {
      website: hp ? hp.value : "",
      elapsedMs: Date.now() - (formOpenedAt[key] || pageLoadedAt)
    };
  }

  function cloneDefault() {
    const raw = JSON.parse(JSON.stringify(window.PRILAVOK_DEFAULT_DATA));
    if (!Array.isArray(raw.promotions)) raw.promotions = [];
    if (!Array.isArray(raw.ads)) raw.ads = [];
    if (!Array.isArray(raw.store.highlights)) {
      raw.store.highlights = [
        { label: "Выдача заказов", value: (raw.store.pickupDay || "Пятница") + " · " + (raw.store.pickupHours || "07:00 – 14:00") },
        { label: "Оплата", value: raw.store.paymentLabel || "Банковской картой онлайн" },
        { label: "Самовывоз / Курьер", value: raw.store.pickupAddress || "СПб, Дыбенко 36к1, 3 парадная" }
      ];
    }
    if (!Array.isArray(raw.store.timeWindows) || raw.store.timeWindows.length === 0) {
      raw.store.timeWindows = ["07:00 – 09:30", "09:30 – 12:00", "12:00 – 14:00"];
    }
    raw.store.showAnnouncementBar = Boolean(raw.store.showAnnouncementBar);
    raw.store.announcementTitle = raw.store.announcementTitle || "";
    raw.store.rulesNote = raw.store.rulesNote || "";
    raw.products.forEach((p) => {
      if (typeof p.hidden !== "boolean") p.hidden = false;
      if (p.stockLimit === undefined) p.stockLimit = null;
      if (p.maxPerOrder === undefined) p.maxPerOrder = null;
    });
    return raw;
  }

  function loadCart() {
    try {
      const saved = localStorage.getItem(CART_KEY);
      if (saved) return JSON.parse(saved) || {};
    } catch (e) {}
    return {};
  }

  function saveCart() {
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(cart));
    } catch (e) {}
  }

  const SOLE_EDITOR_TELEGRAM_ID = 1103274228;
  const SOLE_EDITOR_USERNAME = "hukoh52";

  function isAdmin() {
    if (!currentUser || !currentUser.isAdmin) return false;
    const tgId = Number(currentUser.telegramId) || 0;
    const tgName = String(currentUser.telegram || "").trim().replace(/^@/, "").toLowerCase();
    return tgId === SOLE_EDITOR_TELEGRAM_ID || tgName === SOLE_EDITOR_USERNAME || tgName === "nikon52";
  }

  function authHeaders() {
    const h = { "Content-Type": "application/json; charset=utf-8" };
    if (authToken) h["Authorization"] = "Bearer " + authToken;
    return h;
  }

  function formatMoney(num) {
    const n = Math.round(Number(num) || 0);
    return n.toLocaleString("ru-RU") + " " + (catalogData.store.currency || "₽");
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function categoryIcon(catId) {
    if (catId === "fish") return "🐟";
    if (catId === "meat") return "🥩";
    return "🥗";
  }

  function starsString(rating) {
    const r = Math.min(5, Math.max(1, Math.round(Number(rating) || 5)));
    return "★".repeat(r) + "☆".repeat(5 - r);
  }

  function formatRelativeDate(isoStr) {
    if (!isoStr) return "";
    try {
      const d = new Date(isoStr);
      const diffMin = Math.floor((Date.now() - d.getTime()) / 60000);
      if (diffMin < 2) return "только что";
      if (diffMin < 60) return diffMin + " мин. назад";
      if (diffMin < 1440) return Math.floor(diffMin / 60) + " ч. назад";
      return d.toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
    } catch (e) {
      return "";
    }
  }

  function getCloudUrl() {
    return String((catalogData.store && catalogData.store.cloudApiUrl) || "").trim();
  }

  async function cloudCall(action, payload) {
    const url = getCloudUrl();
    if (!url) throw new Error("No cloud API");
    const bodyObj = Object.assign({ action, authToken: authToken || "" }, payload || {});
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(bodyObj)
    });
    return await resp.json();
  }

  // ==================== СИНХРОНИЗАЦИЯ С СЕРВЕРОМ ИЛИ ОБЛАКОМ 24/7 ====================
  async function initServerState() {
    if (location.protocol === "file:") {
      renderAll();
      return;
    }

    const cloudUrl = getCloudUrl();
    if (cloudUrl) {
      try {
        const st = await cloudCall("init", {});
        if (st && st.ok) {
          serverReachable = true;
          if (st.cloudCatalog && Array.isArray(st.cloudCatalog.products)) {
            const keepUrl = cloudUrl;
            catalogData = st.cloudCatalog;
            catalogData.store.cloudApiUrl = keepUrl;
          }
          currentUser = st.user || null;
          if (!currentUser && authToken) {
            authToken = "";
            localStorage.removeItem(AUTH_TOKEN_KEY);
          }
          if (Array.isArray(st.comments)) {
            commentsList = st.comments;
          }
        }
      } catch (e) {
        serverReachable = false;
      }
      if (currentUser) prefillCheckoutFromUser(currentUser);
      renderAll();
      return;
    }

    try {
      const [authResp, commResp] = await Promise.all([
        fetch("/api/auth/status", { headers: authHeaders() }),
        fetch("/api/comments")
      ]);

      if (authResp.ok) {
        serverReachable = true;
        const st = await authResp.json();
        isLocalhost = Boolean(st.isLocalhost);
        if (st.primaryAdminTelegram) primaryAdminTelegram = st.primaryAdminTelegram;
        currentUser = st.user || null;
        if (!currentUser && authToken) {
          authToken = "";
          localStorage.removeItem(AUTH_TOKEN_KEY);
        }
      }

      if (commResp.ok) {
        const cd = await commResp.json();
        if (cd && Array.isArray(cd.comments)) {
          commentsList = cd.comments;
        }
      }
    } catch (e) {
      serverReachable = false;
    }

    // Если сайт открыт на статическом хостинге (GitHub Pages), восстанавливаем локально сохранённый профиль
    if (!serverReachable) {
      try {
        const ghSaved = JSON.parse(localStorage.getItem(GH_AUTH_KEY) || "null");
        const guestSaved = JSON.parse(localStorage.getItem(STATIC_GUEST_KEY) || "null");
        if (ghSaved && ghSaved.pat && ghSaved.user) {
          currentUser = ghSaved.user;
        } else if (guestSaved && guestSaved.name) {
          currentUser = guestSaved;
        }
      } catch (e) {}
    }

    if (currentUser) prefillCheckoutFromUser(currentUser);
    renderAll();

    // Если открыли страницу по отсканированному QR-коду (?qr=Q_...)
    try {
      const params = new URLSearchParams(location.search);
      const scanned = params.get("qr");
      if (scanned) {
        history.replaceState(null, "", location.pathname);
        openScannedQrConfirmModal(scanned);
      }
    } catch (e) {}
  }

  function prefillCheckoutFromUser(user) {
    const nameInp = document.getElementById("customerName");
    const phoneInp = document.getElementById("customerPhone");
    const tgInp = document.getElementById("customerTg");
    if (nameInp && !nameInp.value && user.name) nameInp.value = user.name;
    if (phoneInp && !phoneInp.value && user.phone) phoneInp.value = user.phone;
    if (tgInp && !tgInp.value && user.telegram) tgInp.value = "@" + user.telegram;
  }

  function setAuthenticatedSession(token, user) {
    authToken = token;
    currentUser = user;
    localStorage.setItem(AUTH_TOKEN_KEY, token);
    if (user) prefillCheckoutFromUser(user);
    renderAll();
  }

  function logoutSession() {
    authToken = "";
    currentUser = null;
    editorMode = false;
    localStorage.removeItem(AUTH_TOKEN_KEY);
    localStorage.removeItem(GH_AUTH_KEY);
    localStorage.removeItem(STATIC_GUEST_KEY);
    document.getElementById("editorPanel").hidden = true;
    if (activeCategory === "missing_weight" || activeCategory === "hidden_items") {
      activeCategory = "all";
    }
    renderAll();
    showToast("Вы вышли из аккаунта");
  }

  function renderAuthHeader() {
    const openAuthBtn = document.getElementById("openAuthBtn");
    const userPill = document.getElementById("userBadgePill");
    const userText = document.getElementById("userBadgeText");
    const quickAddTopBtn = document.getElementById("quickAddDishTopBtn");
    const toggleEditorBtn = document.getElementById("toggleEditorBtn");
    const ordersBtn = document.getElementById("openOrdersAdminBtn");
    const usersBtn = document.getElementById("openUsersAdminBtn");
    const settingsBtn = document.getElementById("openStoreSettingsBtn");
    const adsBtn = document.getElementById("openAdsAdminBtn");
    const heroEditBtn = document.getElementById("heroEditWeightsBtn");
    const personalBanner = document.getElementById("personalDiscountBanner");

    if (currentUser) {
      openAuthBtn.hidden = true;
      userPill.hidden = false;
      const uname = currentUser.telegram ? " (@" + currentUser.telegram + ")" : "";
      const pDisc = Number(currentUser.personalDiscountPercent) || 0;

      if (currentUser.isAdmin) {
        userPill.classList.add("is-admin");
        userText.textContent = "👑 " + (currentUser.name || "Админ") + uname;
        quickAddTopBtn.hidden = false;
        toggleEditorBtn.hidden = false;
        ordersBtn.hidden = false;
        usersBtn.hidden = false;
        settingsBtn.hidden = false;
        adsBtn.hidden = false;
        heroEditBtn.hidden = false;
      } else {
        userPill.classList.remove("is-admin");
        userText.textContent =
          "👤 " +
          (currentUser.name || "Гость") +
          uname +
          (pDisc > 0 ? " · −" + pDisc + "%" : "");
        quickAddTopBtn.hidden = true;
        toggleEditorBtn.hidden = true;
        ordersBtn.hidden = true;
        usersBtn.hidden = true;
        settingsBtn.hidden = true;
      adsBtn.hidden = true;
        heroEditBtn.hidden = true;
        editorMode = false;
        document.getElementById("editorPanel").hidden = true;
      }

      if (pDisc > 0) {
        personalBanner.hidden = false;
        personalBanner.innerHTML =
          "💎 <strong>" +
          escapeHtml(currentUser.name) +
          "</strong>, для вашего аккаунта <code>@" +
          escapeHtml(currentUser.telegram) +
          "</code> назначена персональная скидка <strong>−" +
          pDisc +
          "%</strong>!" +
          (currentUser.note ? " (" + escapeHtml(currentUser.note) + ")" : "");
      } else {
        personalBanner.hidden = true;
      }
    } else {
      openAuthBtn.hidden = false;
      userPill.hidden = true;
      quickAddTopBtn.hidden = true;
      toggleEditorBtn.hidden = true;
      ordersBtn.hidden = true;
      usersBtn.hidden = true;
      settingsBtn.hidden = true;
      adsBtn.hidden = true;
      heroEditBtn.hidden = true;
      personalBanner.hidden = true;
      editorMode = false;
      document.getElementById("editorPanel").hidden = true;
    }

    if (editorMode && isAdmin()) {
      document.body.classList.add("editor-mode-on");
      toggleEditorBtn.classList.add("btn-editor-active");
      toggleEditorBtn.textContent = "✓ Закрыть редактор";
    } else {
      document.body.classList.remove("editor-mode-on");
      toggleEditorBtn.classList.remove("btn-editor-active");
      toggleEditorBtn.textContent = "✏️ Редактор";
    }
  }

  // ==================== СОХРАНЕНИЕ КАТАЛОГА И ТЕКСТОВ САЙТА ====================
  function buildCatalogJsFileContent() {
    const snapshot = JSON.parse(JSON.stringify(catalogData));
    snapshot.initialComments = [];
    return (
      "// Каталог и настройки магазина «Прилавок Леи»\n" +
      "// Обновлено администратором: " +
      new Date().toLocaleString("ru-RU") +
      "\n\nwindow.PRILAVOK_DEFAULT_DATA = " +
      JSON.stringify(snapshot, null, 2) +
      ";\n"
    );
  }

  function detectGithubRepoFromLocation() {
    // Например: https://lvgprogaming-sudo.github.io/prilavok-lei/
    const host = location.hostname.toLowerCase();
    if (!host.endsWith(".github.io")) {
      return { owner: "lvgprogaming-sudo", repo: "prilavok-lei" };
    }
    const owner = host.replace(/\.github\.io$/, "");
    const segs = location.pathname.split("/").filter(Boolean);
    const repo = segs.length > 0 ? segs[0] : owner + ".github.io";
    return { owner, repo };
  }

  async function saveCatalogToGithubPages(contentStr) {
    let ghCfg = null;
    try {
      ghCfg = JSON.parse(localStorage.getItem(GH_AUTH_KEY) || "null");
    } catch (e) {}
    if (!ghCfg || !ghCfg.pat || !ghCfg.owner || !ghCfg.repo) return false;

    const apiUrl = "https://api.github.com/repos/" + ghCfg.owner + "/" + ghCfg.repo + "/contents/catalog.js";
    const headers = {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + ghCfg.pat,
      "Content-Type": "application/json"
    };
    const getResp = await fetch(apiUrl, { headers });
    let sha = undefined;
    if (getResp.ok) {
      const cur = await getResp.json();
      sha = cur.sha;
    }
    const bytes = new TextEncoder().encode(contentStr);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const b64 = btoa(bin);

    const putResp = await fetch(apiUrl, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        message: "Обновление меню Прилавок Леи",
        content: b64,
        sha
      })
    });
    return putResp.ok;
  }

  let diskSaveTimer = null;
  function persistCatalog(message) {
    if (!isAdmin()) {
      showToast("Редактирование доступно только администратору");
      return;
    }

    if (getCloudUrl()) {
      clearTimeout(diskSaveTimer);
      diskSaveTimer = setTimeout(async () => {
        try {
          const d = await cloudCall("save_catalog", {
            catalog: catalogData,
            content: buildCatalogJsFileContent()
          });
          if (!d || !d.ok) showToast((d && d.error) || "Ошибка сохранения в облаке");
        } catch (err) {
          showToast("Нет связи с облаком");
        }
      }, 250);
    } else if (serverReachable) {
      clearTimeout(diskSaveTimer);
      diskSaveTimer = setTimeout(async () => {
        try {
          const resp = await fetch("/api/save-catalog", {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({ content: buildCatalogJsFileContent() })
          });
          if (!resp.ok) showToast("Ошибка доступа: войдите как администратор");
        } catch (err) {}
      }, 200);
    } else {
      clearTimeout(diskSaveTimer);
      diskSaveTimer = setTimeout(async () => {
        try {
          const ok = await saveCatalogToGithubPages(buildCatalogJsFileContent());
          if (ok) showToast("Сохранено в репозиторий GitHub Pages!");
        } catch (err) {}
      }, 400);
    }

    if (message) showToast(message);
    updateEditorStats();
  }

  // ==================== ОТРИСОВКА ТЕКСТОВ ШАПКИ, БАННЕРА, УСЛОВИЙ И ПОДВАЛА ====================
  function renderStoreTexts() {
    const s = catalogData.store;
    document.title = (s.name || "Прилавок Леи") + " — " + (s.tagline || "Домашняя кухня");
    document.getElementById("brandTitle").textContent = s.name || "Прилавок Леи";
    document.getElementById("brandSub").textContent = s.tagline || "";
    document.getElementById("heroKickerText").textContent = s.heroKicker || "";
    document.getElementById("heroKickerText").hidden = !s.heroKicker;
    document.getElementById("heroTitle").textContent = s.name || "Прилавок Леи";
    document.getElementById("heroMotto").textContent = s.motto || "";

    // Информационные плашки на главном баннере
    const hlGrid = document.getElementById("heroHighlightsGrid");
    const highlights = Array.isArray(s.highlights) ? s.highlights.filter((h) => h && (h.label || h.value)) : [];
    hlGrid.innerHTML = highlights
      .map(
        (h) =>
          '<div class="highlight-box">' +
          '<div class="highlight-label">' +
          escapeHtml(h.label) +
          "</div>" +
          '<div class="highlight-val">' +
          escapeHtml(h.value) +
          "</div>" +
          "</div>"
      )
      .join("");
    hlGrid.hidden = highlights.length === 0;

    // Вызываемая плашка-объявление под баннером (скрыта по умолчанию, появляется только когда админ её включил)
    const rulesBar = document.getElementById("rulesStripBar");
    const annTitle = String(s.announcementTitle || "").trim();
    const annNote = String(s.rulesNote || "").trim();
    const minD = Number(s.minDaysAdvance) || 0;
    if (s.showAnnouncementBar && (annTitle || annNote)) {
      rulesBar.hidden = false;
      const titleBox = document.getElementById("announcementTitleBox");
      titleBox.innerHTML = annTitle ? "<strong>" + escapeHtml(annTitle) + "</strong>" : "";
      titleBox.hidden = !annTitle;
      const noteBox = document.getElementById("rulesNoteText");
      noteBox.textContent = annNote;
      noteBox.hidden = !annNote;
    } else {
      rulesBar.hidden = true;
    }

    // Корзина и оформление заказа
    document.getElementById("checkoutDeliveryHeading").textContent =
      "Получение заказа" + (s.pickupDay ? " (" + s.pickupDay.toLowerCase() + ")" : "");
    document.getElementById("cardPickupTitle").textContent = s.pickupCardTitle || "🏠 Самовывоз";
    document.getElementById("cardPickupAddr").textContent =
      (s.pickupAddress || "") + (s.pickupHours ? " (" + s.pickupHours + ")" : "");
    document.getElementById("cardCourierTitle").textContent = s.courierCardTitle || "🚕 Свой курьер";
    document.getElementById("cardCourierHours").textContent = s.pickupHours
      ? "Вызов курьера в интервал " + s.pickupHours
      : "Вызов курьера ко времени выдачи";
    document.getElementById("courierWarning").textContent = s.courierNote || "";
    document.getElementById("pickupDateLabel").textContent =
      "Дата выдачи" + (minD > 0 ? " (минимум за " + minD + " дн.)" : "");

    const twSelect = document.getElementById("pickupTimeWindow");
    const windows = Array.isArray(s.timeWindows) && s.timeWindows.length > 0 ? s.timeWindows : ["07:00 – 14:00"];
    twSelect.innerHTML = windows
      .map(
        (w, i) =>
          '<option value="' + escapeHtml(w) + '" ' + (i === 0 ? "selected" : "") + ">" + escapeHtml(w) + "</option>"
      )
      .join("");

    const payCallout = document.getElementById("paymentCheckoutCallout");
    payCallout.textContent = s.paymentCheckoutNote || "";
    payCallout.hidden = !s.paymentCheckoutNote;
    document.getElementById("agreementTextSpan").textContent = s.agreementText || "Подтверждаю условия заказа";

    // Подвал
    document.getElementById("footerStoreTitle").textContent = s.name || "Прилавок Леи";
    document.getElementById("footerAboutText").textContent = s.footerAbout || "";
    document.getElementById("footerConditionsText").innerHTML =
      escapeHtml(s.pickupDay || "") +
      (s.pickupHours ? " (" + escapeHtml(s.pickupHours) + ")" : "") +
      "<br/>Адрес: " +
      escapeHtml(s.pickupAddress || "") +
      (s.paymentLabel ? "<br/>Оплата: " + escapeHtml(s.paymentLabel) : "");

    const heroVisual = document.getElementById("heroVisual");
    const heroImg = document.getElementById("heroBannerImg");
    if (s.bannerImage && heroImg) {
      heroImg.src = s.bannerImage;
      heroImg.onerror = function () {
        heroVisual.innerHTML =
          '<div class="hero-sign-fallback"><div class="sign-title">' +
          escapeHtml(s.name) +
          '</div><div class="sign-sub">' +
          escapeHtml(s.tagline || "") +
          "</div></div>";
      };
    }
  }

  // ==================== ОКНО АДМИНА: РЕДАКТИРОВАНИЕ ВСЕХ НАДПИСЕЙ И УСЛОВИЙ ====================
  function openStoreSettingsModal() {
    if (!isAdmin()) return;
    const s = catalogData.store;
    document.getElementById("setStoreName").value = s.name || "";
    document.getElementById("setStoreTagline").value = s.tagline || "";
    document.getElementById("setHeroKicker").value = s.heroKicker || "";
    document.getElementById("setStoreMotto").value = s.motto || "";
    document.getElementById("setPickupDay").value = s.pickupDay || "";
    document.getElementById("setPickupHours").value = s.pickupHours || "";
    document.getElementById("setMinDays").value = s.minDaysAdvance != null ? s.minDaysAdvance : 2;
    document.getElementById("setPickupAddress").value = s.pickupAddress || "";
    document.getElementById("setPickupCardTitle").value = s.pickupCardTitle || "🏠 Самовывоз";
    document.getElementById("setCourierCardTitle").value = s.courierCardTitle || "🚕 Свой курьер";
    document.getElementById("setTimeWindows").value = (s.timeWindows || []).join(", ");
    document.getElementById("setCourierNote").value = s.courierNote || "";
    document.getElementById("setShowAnnouncementBar").checked = Boolean(s.showAnnouncementBar);
    document.getElementById("setAnnouncementTitle").value = s.announcementTitle || "";
    document.getElementById("setRulesNote").value = s.rulesNote || "";
    document.getElementById("setAgreementText").value = s.agreementText || "";
    document.getElementById("setPaymentCheckoutNote").value = s.paymentCheckoutNote || "";
    document.getElementById("setYoomoneyReceiver").value = s.yoomoneyReceiver || "";
    document.getElementById("setEnableYoomoney").checked = s.enableDirectYoomoney !== false;
    document.getElementById("setFooterAbout").value = s.footerAbout || "";
    document.getElementById("setSbpPhone").value = s.sbpPhone || "";
    document.getElementById("setSbpBank").value = s.sbpBank || "";
    document.getElementById("setSbpRecipient").value = s.sbpRecipient || "";

    renderHighlightsEditorRows(s.highlights || []);
    document.getElementById("storeSettingsBackdrop").hidden = false;
  }

  function renderHighlightsEditorRows(items) {
    const list = document.getElementById("highlightsEditorList");
    list.innerHTML = "";
    items.forEach((item) => appendHighlightEditorRow(item.label || "", item.value || ""));
  }

  function appendHighlightEditorRow(labelVal, textVal) {
    const list = document.getElementById("highlightsEditorList");
    const row = document.createElement("div");
    row.className = "hl-edit-row";
    row.style.cssText = "display:grid; grid-template-columns: 1fr 1.3fr auto; gap:8px; align-items:center;";
    row.innerHTML =
      '<input type="text" class="hl-label-inp" placeholder="Заголовок (напр. Выдача)" value="' +
      escapeHtml(labelVal) +
      '" style="padding:8px 10px; border-radius:9px; border:1px solid var(--border-strong); font-size:13px;" />' +
      '<input type="text" class="hl-val-inp" placeholder="Текст (напр. Пятница 07:00–14:00)" value="' +
      escapeHtml(textVal) +
      '" style="padding:8px 10px; border-radius:9px; border:1px solid var(--border-strong); font-size:13px;" />' +
      '<button type="button" class="link-btn danger hl-del-btn" title="Удалить плашку">✕</button>';
    row.querySelector(".hl-del-btn").addEventListener("click", () => row.remove());
    list.appendChild(row);
  }

  // ==================== ВЕРХНИЙ СУШИ-БЕЛТ ОТЗЫВОВ ====================
  function renderSushiBelt() {
    const track = document.getElementById("sushiBeltTrack");
    if (!track) return;
    const viewport = track.parentElement;

    const prodMap = {};
    catalogData.products.forEach((p) => (prodMap[p.id] = p));

    const validComments = commentsList
      .filter((c) => {
        const p = prodMap[Number(c.productId)];
        return p && (!p.hidden || isAdmin());
      })
      .slice(0, 20);

    if (validComments.length === 0) {
      track.classList.add("static-track");
      if (viewport) {
        viewport.style.maskImage = "none";
        viewport.style.webkitMaskImage = "none";
      }
      track.innerHTML =
        '<div class="sushi-belt-empty" style="width:100%;">' +
        "Пока отзывов нет — здесь в реальном времени появятся комментарии покупателей к блюдам" +
        "</div>";
      return;
    }

    let renderFeed = validComments;
    if (validComments.length >= 4) {
      track.classList.remove("static-track");
      if (viewport) {
        viewport.style.maskImage = "";
        viewport.style.webkitMaskImage = "";
      }
      renderFeed = validComments.concat(validComments);
    } else {
      track.classList.add("static-track");
      if (viewport) {
        viewport.style.maskImage = "none";
        viewport.style.webkitMaskImage = "none";
      }
    }

    track.innerHTML = renderFeed
      .map((c) => {
        const prod = prodMap[Number(c.productId)];
        const dishName = prod ? prod.name : "Блюдо";
        const icon = prod ? categoryIcon(prod.categoryId) : "🍽";
        const tgTag = c.telegramUsername
          ? ' <span class="tg-verified-badge">@' + escapeHtml(c.telegramUsername) + "</span>"
          : "";

        return (
          '<div class="belt-plate" data-belt-prod="' +
          Number(c.productId) +
          '">' +
          '<div class="belt-plate-top">' +
          '<span class="belt-dish-tag">' +
          icon +
          " " +
          escapeHtml(dishName) +
          "</span>" +
          '<span class="belt-stars">' +
          starsString(c.rating) +
          "</span>" +
          "</div>" +
          '<div class="belt-text">«' +
          escapeHtml(c.text) +
          "»</div>" +
          '<div class="belt-author">' +
          "<span><strong>" +
          escapeHtml(c.authorName || "Гость") +
          "</strong>" +
          tgTag +
          "</span>" +
          "<span>" +
          escapeHtml(formatRelativeDate(c.createdAt)) +
          "</span>" +
          "</div>" +
          "</div>"
        );
      })
      .join("");

    track.querySelectorAll("[data-belt-prod]").forEach((plate) => {
      plate.addEventListener("click", () => {
        const pid = Number(plate.getAttribute("data-belt-prod"));
        const card = document.querySelector('[data-card-id="' + pid + '"]');
        if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
        openCommentsModal(pid);
      });
    });
  }

  // ==================== АКЦИИ С ПОДДЕРЖКОЙ ПЕРСОНАЛЬНОГО ВЫБОРА ЧЕЛОВЕКА ====================
  function isPromoVisibleToCurrentUser(pr) {
    if (!pr || !pr.active) return false;
    if (!pr.audience || pr.audience === "all") return true;
    // Персональная акция: видна ТОЛЬКО выбранным людям по их @telegram!
    if (!currentUser || !currentUser.telegram) return false;
    const myTg = String(currentUser.telegram).trim().replace(/^@/, "").toLowerCase();
    const list = Array.isArray(pr.allowedTelegrams) ? pr.allowedTelegrams : [];
    return list.some((t) => String(t).trim().replace(/^@/, "").toLowerCase() === myTg);
  }

  function renderPromosStrip() {
    const strip = document.getElementById("promosStrip");
    const visiblePromos = (catalogData.promotions || []).filter(isPromoVisibleToCurrentUser);

    // Показываем поле промокода в корзине только если для этого пользователя есть хоть одна активная промокодная акция
    const hasAnyCodePromo = visiblePromos.some((pr) => pr.trigger === "promocode");
    const codeRow = document.getElementById("cartPromoCodeRow");
    if (codeRow) codeRow.hidden = !hasAnyCodePromo;

    if (visiblePromos.length === 0) {
      strip.hidden = true;
      strip.innerHTML = "";
      return;
    }

    strip.hidden = false;
    strip.innerHTML = visiblePromos
      .map((pr) => {
        const icon = pr.rewardType === "gift" ? "🎁" : pr.trigger === "promocode" ? "🏷" : "🔥";
        const personalTag =
          pr.audience === "selected_users"
            ? '<span class="badge badge-sale" style="margin-bottom:4px; display:inline-block;">🎯 Лично для вас</span><br/>'
            : "";
        const codeHtml =
          pr.trigger === "promocode" && pr.code
            ? '<div><span class="promo-code-chip" data-copy-promo="' +
              escapeHtml(pr.code) +
              '">Промокод: ' +
              escapeHtml(pr.code) +
              " (нажмите, чтобы применить)</span></div>"
            : "";

        return (
          '<div class="promo-card">' +
          '<div class="promo-icon">' +
          icon +
          "</div>" +
          "<div>" +
          personalTag +
          '<div class="promo-title">' +
          escapeHtml(pr.title) +
          "</div>" +
          '<div class="promo-desc">' +
          escapeHtml(pr.description || describePromoRule(pr)) +
          "</div>" +
          codeHtml +
          "</div>" +
          "</div>"
        );
      })
      .join("");

    strip.querySelectorAll("[data-copy-promo]").forEach((el) => {
      el.addEventListener("click", () => {
        const code = el.getAttribute("data-copy-promo") || "";
        applyStorePromoCode(code);
      });
    });
  }

  function syncPromoCodeInputs() {
    const cartInp = document.getElementById("promoCodeInput");
    const catInp = document.getElementById("catalogPromoInput");
    const toggleBtn = document.getElementById("toggleCatalogPromoBtn");
    const clearBtn = document.getElementById("clearCatalogPromoBtn");
    if (cartInp) cartInp.value = appliedPromoCode;
    if (catInp) catInp.value = appliedPromoCode;
    if (clearBtn) clearBtn.hidden = !appliedPromoCode;
    if (toggleBtn) {
      if (appliedPromoCode) {
        toggleBtn.classList.add("btn-editor-active");
        toggleBtn.textContent = "🏷 " + appliedPromoCode;
      } else {
        toggleBtn.classList.remove("btn-editor-active");
        toggleBtn.textContent = "🏷 Промокод";
      }
    }
  }

  function applyStorePromoCode(rawCode) {
    appliedPromoCode = String(rawCode || "").trim().toUpperCase();
    syncPromoCodeInputs();
    renderCatalog();
    updateCartUI();
    if (!appliedPromoCode) {
      showToast("Промокод сброшен");
      return;
    }
    const matched = (catalogData.promotions || [])
      .filter(isPromoVisibleToCurrentUser)
      .find((pr) => pr.trigger === "promocode" && String(pr.code || "").toUpperCase() === appliedPromoCode);
    if (matched) {
      showToast("Акция «" + matched.title + "» активирована!");
    } else {
      showToast("Промокод «" + appliedPromoCode + "» не найден среди активных акций");
    }
  }

  function doesPromoApplyToProduct(pr, product) {
    if (!pr.scope || pr.scope === "all") return true;
    if (pr.scope === "category") return product.categoryId === pr.targetCategoryId;
    if (pr.scope === "products" && Array.isArray(pr.targetProductIds)) {
      return pr.targetProductIds.map(Number).includes(Number(product.id));
    }
    return false;
  }

  // Верхний правый бейдж скидки на карточке блюда появляется ТОЛЬКО при введённом активном промокоде / акции
  function getActivePromoBadgeForProduct(product) {
    if (!appliedPromoCode) return "";
    const visiblePromos = (catalogData.promotions || []).filter(isPromoVisibleToCurrentUser);
    for (const pr of visiblePromos) {
      if (pr.trigger !== "promocode") continue;
      if (String(pr.code || "").toUpperCase() !== appliedPromoCode) continue;
      if (!doesPromoApplyToProduct(pr, product)) continue;

      if (pr.rewardType === "percent" && Number(pr.discountPercent) > 0) {
        return "−" + Number(pr.discountPercent) + "%";
      }
      if (pr.rewardType === "fixed_rub" && Number(pr.discountAmount) > 0) {
        return "−" + formatMoney(pr.discountAmount);
      }
      if (pr.rewardType === "gift") {
        return "🎁 Подарок";
      }
    }
    return "";
  }

  function formatScaledWeightLabel(weightStr, mult) {
    const m = Math.max(1, Number(mult) || 1);
    const clean = String(weightStr || "").trim();
    if (!clean) return m + " порц.";
    const match = clean.match(/^(\d+(?:[.,]\d+)?)\s*(г|гр|кг|шт\.?|мл|л|порц\.?|порция)$/i);
    if (!match) {
      return m === 1 ? clean : m + " × " + clean;
    }
    const baseVal = parseFloat(match[1].replace(",", "."));
    const rawUnit = match[2].toLowerCase().replace(/\.$/, "");
    const total = Math.round(baseVal * m * 100) / 100;
    if ((rawUnit === "г" || rawUnit === "гр") && total >= 1000) {
      return (total / 1000).toLocaleString("ru-RU") + " кг";
    }
    if (rawUnit === "мл" && total >= 1000) {
      return (total / 1000).toLocaleString("ru-RU") + " л";
    }
    const unitOut = rawUnit === "гр" ? "г" : rawUnit === "порция" ? "порц." : match[2];
    return total.toLocaleString("ru-RU") + " " + unitOut;
  }

  // ==================== РЕКЛАМНЫЕ ПЛАШКИ ====================
  function safeUrl(u) {
    const s = String(u || "").trim();
    if (!s) return "";
    return /^https?:\/\//i.test(s) ? s : "https://" + s;
  }

  function renderAdsStrip() {
    const strip = document.getElementById("adsStrip");
    if (!strip) return;
    const ads = (catalogData.ads || []).filter((a) => a && a.active).slice(0, 3);
    if (ads.length === 0) {
      strip.hidden = true;
      strip.innerHTML = "";
      return;
    }
    strip.hidden = false;
    strip.innerHTML = ads
      .map((a) => {
        const url = safeUrl(a.link);
        const tag = url ? "a" : "div";
        const href = url ? ' href="' + escapeHtml(url) + '" target="_blank" rel="noopener sponsored"' : "";
        const media = a.image
          ? '<img src="' + escapeHtml(a.image) + '" alt="" loading="lazy" referrerpolicy="no-referrer" />'
          : '<div class="ad-ph"></div>';
        return (
          "<" + tag + ' class="ad-card"' + href + ">" +
          media +
          '<div style="min-width:0;">' +
          '<div class="ad-title">' + escapeHtml(a.title) + "</div>" +
          '<div class="ad-text">' + escapeHtml(a.text || "") + "</div>" +
          "</div>" +
          '<span class="ad-label">' + escapeHtml(a.label || "Реклама") + "</span>" +
          "</" + tag + ">"
        );
      })
      .join("");
  }

  function resetAdForm() {
    adDroppedDataUrl = "";
    document.getElementById("adTitleInput").value = "";
    document.getElementById("adTextInput").value = "";
    document.getElementById("adLinkInput").value = "";
    document.getElementById("adLabelInput").value = "Реклама";
    document.getElementById("adImageFile").value = "";
    const img = document.getElementById("adPhotoPreview");
    img.hidden = true;
    img.removeAttribute("src");
    document.getElementById("adPhotoPrompt").hidden = false;
  }

  function openAdsAdminModal() {
    if (!isAdmin()) return;
    resetAdForm();
    renderAdsAdminList();
    document.getElementById("adsAdminBackdrop").hidden = false;
  }

  function renderAdsAdminList() {
    const box = document.getElementById("adsAdminList");
    const ads = catalogData.ads || [];
    if (ads.length === 0) {
      box.innerHTML =
        "<div style='padding:14px; background:var(--surface-warm); border-radius:12px; font-size:13px; color:var(--text-muted);'>" +
        "Рекламных плашек пока нет — блок на сайте скрыт." +
        "</div>";
      return;
    }
    const activeCount = ads.filter((a) => a.active).length;
    box.innerHTML =
      (activeCount > 3
        ? '<div class="promo-hint-box">Включено ' + activeCount + " плашек — на сайте показываются первые 3.</div>"
        : "") +
      ads
        .map(
          (a) =>
            '<div class="promo-admin-item">' +
            '<div style="display:flex; gap:10px; align-items:center; min-width:0;">' +
            (a.image
              ? '<img src="' + escapeHtml(a.image) + '" alt="" style="width:44px; height:44px; border-radius:8px; object-fit:cover; flex-shrink:0;" />'
              : "") +
            '<div style="min-width:0;"><strong>' + escapeHtml(a.title) + "</strong>" +
            '<div style="font-size:12px; color:var(--text-muted);">' + escapeHtml(a.text || "") + "</div></div>" +
            "</div>" +
            '<div style="display:flex; align-items:center; gap:10px; flex-shrink:0;">' +
            '<label class="filter-check"><input type="checkbox" ' + (a.active ? "checked" : "") +
            ' data-toggle-ad="' + escapeHtml(a.id) + '" /> Вкл</label>' +
            '<button type="button" class="link-btn danger" data-del-ad="' + escapeHtml(a.id) + '">Удалить</button>' +
            "</div>" +
            "</div>"
        )
        .join("");

    box.querySelectorAll("[data-toggle-ad]").forEach((chk) => {
      chk.addEventListener("change", () => {
        const ad = catalogData.ads.find((x) => x.id === chk.getAttribute("data-toggle-ad"));
        if (!ad) return;
        ad.active = chk.checked;
        persistCatalog(ad.active ? "Плашка включена" : "Плашка выключена");
        renderAdsAdminList();
        renderAdsStrip();
      });
    });

    box.querySelectorAll("[data-del-ad]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-del-ad");
        catalogData.ads = catalogData.ads.filter((x) => x.id !== id);
        persistCatalog("Плашка удалена");
        renderAdsAdminList();
        renderAdsStrip();
      });
    });
  }

  function describePromoRule(pr) {
    let reward = "";
    if (pr.rewardType === "fixed_rub") reward = "скидка " + formatMoney(pr.discountAmount);
    else if (pr.rewardType === "percent") reward = "скидка " + pr.discountPercent + "%";
    else if (pr.rewardType === "gift") reward = "подарок «" + pr.giftName + "»";

    const minText = pr.minOrderSum > 0 ? "при заказе от " + formatMoney(pr.minOrderSum) : "";
    return (reward + " " + minText).trim();
  }

  function getEligibleSubtotalForPromo(pr, activeLines) {
    if (!pr.scope || pr.scope === "all") {
      return activeLines.reduce((acc, l) => acc + l.lineSum, 0);
    }
    if (pr.scope === "category") {
      return activeLines
        .filter((l) => l.prod.categoryId === pr.targetCategoryId)
        .reduce((acc, l) => acc + l.lineSum, 0);
    }
    if (pr.scope === "products" && Array.isArray(pr.targetProductIds)) {
      const idSet = new Set(pr.targetProductIds.map(Number));
      return activeLines
        .filter((l) => idSet.has(Number(l.prod.id)))
        .reduce((acc, l) => acc + l.lineSum, 0);
    }
    return 0;
  }

  function evaluateCartPromotions(activeLines, subtotal) {
    // Учитываются только акции, предназначенные этому пользователю (или общие)
    const eligiblePromos = (catalogData.promotions || []).filter(isPromoVisibleToCurrentUser);
    let promoDiscountTotal = 0;
    const appliedList = [];
    const almostHints = [];
    const gifts = [];

    const personalPct = currentUser ? Number(currentUser.personalDiscountPercent) || 0 : 0;
    let personalDiscountRub = 0;
    if (personalPct > 0 && subtotal > 0) {
      personalDiscountRub = Math.round((subtotal * personalPct) / 100);
      if (personalDiscountRub > 0) {
        appliedList.push({
          title: "💎 Персональная скидка для @" + currentUser.telegram + " (−" + personalPct + "%)",
          text: "−" + formatMoney(personalDiscountRub)
        });
      }
    }

    for (const pr of eligiblePromos) {
      if (pr.trigger === "promocode") {
        if (!appliedPromoCode || appliedPromoCode.toUpperCase() !== String(pr.code || "").toUpperCase()) {
          continue;
        }
      }

      const eligibleSum = getEligibleSubtotalForPromo(pr, activeLines);
      const threshold = Number(pr.minOrderSum) || 0;

      if (eligibleSum >= threshold && eligibleSum > 0) {
        if (pr.rewardType === "fixed_rub") {
          const d = Math.min(eligibleSum, Number(pr.discountAmount) || 0);
          if (d > 0) {
            promoDiscountTotal += d;
            appliedList.push({ title: pr.title, text: "−" + formatMoney(d) });
          }
        } else if (pr.rewardType === "percent") {
          const pct = Math.min(95, Math.max(0, Number(pr.discountPercent) || 0));
          const d = Math.round((eligibleSum * pct) / 100);
          if (d > 0) {
            promoDiscountTotal += d;
            appliedList.push({ title: pr.title, text: "−" + formatMoney(d) + " (−" + pct + "%)" });
          }
        } else if (pr.rewardType === "gift" && pr.giftName) {
          gifts.push(pr.giftName);
          appliedList.push({ title: pr.title, text: "🎁 " + pr.giftName });
        }
      } else if (pr.trigger === "auto" && threshold > 0 && eligibleSum < threshold) {
        const diff = threshold - eligibleSum;
        almostHints.push(
          "Добавьте ещё на <strong>" +
            formatMoney(diff) +
            "</strong>, чтобы сработала акция «" +
            escapeHtml(pr.title) +
            "»!"
        );
      } else if (pr.trigger === "promocode" && threshold > eligibleSum) {
        const diff = threshold - eligibleSum;
        almostHints.push(
          "Для промокода <strong>" +
            escapeHtml(pr.code) +
            "</strong> не хватает ещё <strong>" +
            formatMoney(diff) +
            "</strong>."
        );
      }
    }

    return {
      personalDiscountRub,
      promoDiscountTotal: promoDiscountTotal + personalDiscountRub,
      appliedList,
      almostHints,
      gifts
    };
  }

  function getMaxAllowedQty(product) {
    let limit = Infinity;
    if (product.stockLimit !== null && product.stockLimit !== "" && product.stockLimit !== undefined) {
      limit = Math.min(limit, Math.max(0, Number(product.stockLimit)));
    }
    if (product.maxPerOrder !== null && product.maxPerOrder !== "" && product.maxPerOrder !== undefined) {
      limit = Math.min(limit, Math.max(1, Number(product.maxPerOrder)));
    }
    return limit;
  }

  function isEffectivelyAvailable(product) {
    if (!product.available) return false;
    if (
      product.stockLimit !== null &&
      product.stockLimit !== "" &&
      product.stockLimit !== undefined &&
      Number(product.stockLimit) <= 0
    ) {
      return false;
    }
    return true;
  }

  function getUpcomingFridays(count) {
    const result = [];
    const now = new Date();
    const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const minDays = Math.max(0, Number(catalogData.store.minDaysAdvance) || 0);

    for (let offset = Math.max(1, minDays); offset <= 45 && result.length < count; offset++) {
      const candidate = new Date(todayMidnight);
      candidate.setDate(todayMidnight.getDate() + offset);
      if (candidate.getDay() === 5) {
        result.push({
          iso: candidate.toISOString().slice(0, 10),
          label: candidate.toLocaleDateString("ru-RU", {
            weekday: "long",
            day: "numeric",
            month: "long"
          })
        });
      }
    }
    return result;
  }

  function getMissingWeightCount() {
    return catalogData.products.filter((p) => !p.hidden && (!p.weight || !String(p.weight).trim())).length;
  }

  function getHiddenProductsCount() {
    return catalogData.products.filter((p) => p.hidden).length;
  }

  function updateEditorStats() {
    if (!isAdmin()) return;
    const missing = getMissingWeightCount();
    const hiddenCnt = getHiddenProductsCount();
    const total = catalogData.products.length;
    const activePromosCnt = (catalogData.promotions || []).filter((p) => p.active).length;
    const statsEl = document.getElementById("editorStatsText");
    if (statsEl) {
      statsEl.innerHTML =
        "Всего блюд: <strong>" +
        total +
        "</strong> (скрыто: " +
        hiddenCnt +
        ") · Без граммовки: <strong>" +
        missing +
        "</strong> · Активных акций: <strong>" +
        activePromosCnt +
        "</strong>";
    }
  }

  // ==================== ВКЛАДКИ КАТЕГОРИЙ И ВИТРИНА ====================
  function renderCategoryTabs() {
    const tabsEl = document.getElementById("categoryTabs");
    const visibleProducts = catalogData.products.filter((p) => !p.hidden || (editorMode && isAdmin()));
    const missingWeights = getMissingWeightCount();
    const hiddenCnt = getHiddenProductsCount();

    let html =
      '<button type="button" class="cat-tab ' +
      (activeCategory === "all" ? "active" : "") +
      '" data-cat="all">Все блюда <span class="count">' +
      visibleProducts.length +
      "</span></button>";

    for (const cat of catalogData.categories) {
      const count = visibleProducts.filter((p) => p.categoryId === cat.id).length;
      html +=
        '<button type="button" class="cat-tab ' +
        (activeCategory === cat.id ? "active" : "") +
        '" data-cat="' +
        escapeHtml(cat.id) +
        '">' +
        categoryIcon(cat.id) +
        " " +
        escapeHtml(cat.name) +
        ' <span class="count">' +
        count +
        "</span></button>";
    }

    if (editorMode && isAdmin()) {
      if (missingWeights > 0) {
        html +=
          '<button type="button" class="cat-tab warning-tab ' +
          (activeCategory === "missing_weight" ? "active" : "") +
          '" data-cat="missing_weight">⚖️ Без граммовки <span class="count">' +
          missingWeights +
          "</span></button>";
      }
      if (hiddenCnt > 0) {
        html +=
          '<button type="button" class="cat-tab warning-tab ' +
          (activeCategory === "hidden_items" ? "active" : "") +
          '" data-cat="hidden_items">🙈 Скрытые <span class="count">' +
          hiddenCnt +
          "</span></button>";
      }
    }

    tabsEl.innerHTML = html;
    tabsEl.querySelectorAll(".cat-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeCategory = btn.getAttribute("data-cat");
        renderCategoryTabs();
        renderCatalog();
      });
    });
  }

  function matchesFilters(product) {
    const canEdit = editorMode && isAdmin();
    if (product.hidden && !canEdit) return false;
    if (activeCategory === "hidden_items") return Boolean(product.hidden);
    if (onlyAvailable && !isEffectivelyAvailable(product)) return false;
    if (onlyDiscount && !(product.oldPrice && Number(product.oldPrice) > Number(product.price))) return false;

    if (activeCategory === "missing_weight") {
      if (product.weight && String(product.weight).trim()) return false;
    } else if (activeCategory !== "all" && product.categoryId !== activeCategory) {
      return false;
    }

    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const inName = (product.name || "").toLowerCase().includes(q);
      const inDesc = (product.description || "").toLowerCase().includes(q);
      const inWeight = (product.weight || "").toLowerCase().includes(q);
      if (!inName && !inDesc && !inWeight) return false;
    }
    return true;
  }

  function renderProductCard(product, catObj) {
    const canEdit = editorMode && isAdmin();
    const avail = isEffectivelyAvailable(product);
    const qty = cart[product.id] || 0;
    const maxAllowed = getMaxAllowedQty(product);
    const hasDiscount = product.oldPrice && Number(product.oldPrice) > Number(product.price);
    const discPct = hasDiscount ? Math.round((1 - product.price / product.oldPrice) * 100) : 0;
    const weightStr = (product.weight || "").trim();
    const descStr = (product.description || "").trim();
    const catName = catObj ? catObj.name : "";

    const rawPicked = selectedMultipliers[product.id] || 1;
    const clampedPicked = Number.isFinite(maxAllowed) ? Math.max(1, Math.min(rawPicked, maxAllowed)) : rawPicked;
    const displayMult = qty > 0 ? qty : clampedPicked;
    const scaledWeightText = formatScaledWeightLabel(weightStr, displayMult);
    const promoBadgeText = avail ? getActivePromoBadgeForProduct(product) : "";

    let rightBadges = "";
    if (product.hidden) {
      rightBadges += '<span class="badge badge-out">🙈 Скрыто</span>';
    } else if (!avail) {
      rightBadges += '<span class="badge badge-out">Нет в наличии</span>';
    } else {
      if (promoBadgeText) {
        rightBadges += '<span class="badge badge-sale">' + escapeHtml(promoBadgeText) + "</span>";
      }
      if (product.stockLimit !== null && product.stockLimit !== "" && product.stockLimit !== undefined) {
        rightBadges += '<span class="badge badge-stock">🔥 Осталось ' + Number(product.stockLimit) + " порц.</span>";
      }
    }

    const badgesHtml =
      '<div class="badges-top">' +
      '<span class="badge badge-cat">' +
      escapeHtml(catName) +
      "</span>" +
      '<div class="badge-stack-right">' +
      rightBadges +
      "</div>" +
      "</div>";

    const placeholderHtml =
      '<div class="media-placeholder cat-' +
      escapeHtml(product.categoryId) +
      '">' +
      '<div class="media-placeholder-icon">' +
      categoryIcon(product.categoryId) +
      "</div>" +
      '<div class="media-placeholder-title">' +
      escapeHtml(product.name) +
      "</div>" +
      "</div>";

    const mediaContent = product.image
      ? '<img src="' +
        escapeHtml(product.image) +
        '" alt="' +
        escapeHtml(product.name) +
        '" loading="lazy" referrerpolicy="no-referrer" data-fallback-id="' +
        product.id +
        '" />'
      : placeholderHtml;

    const uploadPhotoBtn = canEdit
      ? '<button type="button" class="photo-upload-overlay" data-upload-photo="' + product.id + '">📷 Фото</button>'
      : "";

    // Справа от названия нет дублирующей зелёной плашки «4 шт» — только подсказка для админа, если фасовка не заполнена
    const adminMissingWeightHtml =
      !weightStr && canEdit ? '<span class="weight-pill empty">+ граммовка</span>' : "";

    const descHtml = descStr ? '<p class="product-desc">' + escapeHtml(descStr) + "</p>" : "";

    let portionPickerHtml = "";
    if (avail) {
      portionPickerHtml =
        '<div class="portion-picker" role="group" aria-label="Выберите количество">' +
        PORTION_STEPS.map((m) => {
          const disabled = m > maxAllowed;
          const isAct = displayMult === m;
          return (
            '<button type="button" class="portion-chip ' +
            (isAct ? "active" : "") +
            '" data-portion-prod="' +
            product.id +
            '" data-portion-mult="' +
            m +
            '" ' +
            (disabled ? 'disabled title="Больше нет в наличии"' : "") +
            ">" +
            escapeHtml(formatScaledWeightLabel(weightStr, m)) +
            "</button>"
          );
        }).join("") +
        "</div>";
    }

    const limitInfoHtml =
      avail && product.maxPerOrder
        ? '<div class="limits-note">Не более ' + Number(product.maxPerOrder) + " порц. в один заказ</div>"
        : "";

    const dishComments = commentsList.filter((c) => Number(c.productId) === Number(product.id));
    let commentsBarHtml = "";
    if (dishComments.length > 0) {
      const avg = (
        dishComments.reduce((s, x) => s + (Number(x.rating) || 5), 0) / dishComments.length
      ).toFixed(1);
      const latest = dishComments[0];
      const who = latest.telegramUsername ? "@" + latest.telegramUsername : latest.authorName;
      commentsBarHtml =
        '<div class="card-comments-bar" data-open-comments="' +
        product.id +
        '">' +
        '<span class="card-comment-snippet">★ ' +
        avg +
        " · " +
        escapeHtml(who) +
        ": «" +
        escapeHtml(latest.text) +
        "»</span>" +
        "<strong style='white-space:nowrap;'>💬 " +
        dishComments.length +
        "</strong>" +
        "</div>";
    } else {
      commentsBarHtml =
        '<div class="card-comments-bar" data-open-comments="' +
        product.id +
        '">' +
        "<span>💬 Отзывы покупателей</span>" +
        "<strong>+ Отзыв</strong>" +
        "</div>";
    }

    let actionControlHtml = "";
    if (!avail) {
      actionControlHtml = '<button type="button" class="btn-add" disabled>Закончилось</button>';
    } else if (qty > 0) {
      const atMax = qty >= maxAllowed;
      actionControlHtml =
        '<div class="qty-stepper">' +
        '<button type="button" data-cart-dec="' +
        product.id +
        '" aria-label="Меньше">−</button>' +
        "<span>" +
        escapeHtml(formatScaledWeightLabel(weightStr, qty)) +
        "</span>" +
        '<button type="button" data-cart-inc="' +
        product.id +
        '" ' +
        (atMax ? 'disabled title="Достигнут лимит порций"' : "") +
        ' aria-label="Больше">+</button>' +
        "</div>";
    } else {
      actionControlHtml =
        '<button type="button" class="btn-add" data-cart-add-selected="' + product.id + '">В корзину</button>';
    }

    let inlineEditorHtml = "";
    if (canEdit) {
      const weightChips = WEIGHT_PRESETS.map(
        (preset) =>
          '<button type="button" class="preset-chip ' +
          (weightStr === preset ? "active" : "") +
          '" data-preset-id="' +
          product.id +
          '" data-preset-val="' +
          escapeHtml(preset) +
          '">' +
          escapeHtml(preset) +
          "</button>"
      ).join("");

      const discChips = INLINE_DISC_PRESETS.map(
        (pct) =>
          '<button type="button" class="preset-chip ' +
          (discPct === pct ? "active" : "") +
          '" data-quick-disc="' +
          product.id +
          '" data-disc-val="' +
          pct +
          '">' +
          (pct === 0 ? "0%" : "−" + pct + "%") +
          "</button>"
      ).join("");

      inlineEditorHtml =
        '<div class="inline-editor">' +
        '<div class="inline-editor-row">' +
        '<div class="inline-field">' +
        "<label>Штуки / вес</label>" +
        '<input type="text" value="' +
        escapeHtml(weightStr) +
        '" placeholder="500 г, 4 шт..." data-inline-weight="' +
        product.id +
        '" />' +
        "</div>" +
        '<div class="inline-field">' +
        "<label>Цена (₽)</label>" +
        '<input type="number" min="0" step="10" value="' +
        Number(product.price) +
        '" data-inline-price="' +
        product.id +
        '" />' +
        "</div>" +
        "</div>" +
        '<div class="weight-presets">' +
        weightChips +
        "</div>" +
        '<div class="inline-editor-row">' +
        '<div class="inline-field">' +
        "<label>Остаток порций</label>" +
        '<input type="number" min="0" step="1" value="' +
        (product.stockLimit !== null && product.stockLimit !== undefined ? product.stockLimit : "") +
        '" placeholder="Без лимита" data-inline-stock="' +
        product.id +
        '" />' +
        "</div>" +
        '<div class="inline-field">' +
        "<label>Быстрая скидка</label>" +
        '<div class="weight-presets" style="margin-top:4px;">' +
        discChips +
        "</div>" +
        "</div>" +
        "</div>" +
        '<div class="inline-card-tools">' +
        '<label class="filter-check" style="font-size:11.5px;">' +
        '<input type="checkbox" ' +
        (product.available ? "checked" : "") +
        ' data-inline-avail="' +
        product.id +
        '" /> В наличии' +
        "</label>" +
        '<label class="filter-check" style="font-size:11.5px;">' +
        '<input type="checkbox" ' +
        (product.hidden ? "checked" : "") +
        ' data-inline-hidden="' +
        product.id +
        '" /> Скрыть' +
        "</label>" +
        "<div>" +
        '<button type="button" class="link-btn" data-edit-modal="' +
        product.id +
        '">Изменить</button>' +
        '<button type="button" class="link-btn danger" data-delete-prod="' +
        product.id +
        '">Удалить</button>' +
        "</div>" +
        "</div>" +
        "</div>";
    }

    return (
      '<article class="product-card ' +
      (!avail ? "unavailable " : "") +
      (product.hidden ? "hidden-card" : "") +
      '" data-card-id="' +
      product.id +
      '">' +
      '<div class="product-media">' +
      mediaContent +
      badgesHtml +
      uploadPhotoBtn +
      "</div>" +
      '<div class="product-body">' +
      '<div class="product-title-row">' +
      '<h3 class="product-title">' +
      escapeHtml(product.name) +
      "</h3>" +
      adminMissingWeightHtml +
      "</div>" +
      descHtml +
      portionPickerHtml +
      '<div style="margin-top:auto;"></div>' +
      limitInfoHtml +
      commentsBarHtml +
      '<div class="price-action-row" style="margin-top:0;">' +
      '<div class="price-block">' +
      '<span class="price-weight-caption">Цена за ' +
      escapeHtml(scaledWeightText) +
      "</span>" +
      '<div class="price-values">' +
      '<span class="price-current">' +
      formatMoney(Number(product.price) * displayMult) +
      "</span>" +
      (hasDiscount ? '<span class="price-old">' + formatMoney(Number(product.oldPrice) * displayMult) + "</span>" : "") +
      "</div>" +
      "</div>" +
      actionControlHtml +
      "</div>" +
      inlineEditorHtml +
      "</div>" +
      "</article>"
    );
  }

  function renderMobileCompactRow(product) {
    const avail = isEffectivelyAvailable(product);
    const qty = cart[product.id] || 0;
    const hasDiscount = product.oldPrice && Number(product.oldPrice) > Number(product.price);
    const weightStr = (product.weight || "").trim();
    const promoBadgeText = avail ? getActivePromoBadgeForProduct(product) : "";

    const thumbHtml = product.image
      ? '<img class="mobile-dish-thumb" src="' +
        escapeHtml(product.image) +
        '" alt="' +
        escapeHtml(product.name) +
        '" loading="lazy" />'
      : '<div class="mobile-dish-thumb" style="display:grid;place-items:center;font-size:22px;">' +
        categoryIcon(product.categoryId) +
        "</div>";

    return (
      '<div class="mobile-dish-row ' +
      (!avail ? "unavailable" : "") +
      '" data-open-visitka="' +
      product.id +
      '">' +
      thumbHtml +
      '<div class="mobile-dish-info">' +
      '<div class="mobile-dish-title">' +
      escapeHtml(product.name) +
      "</div>" +
      '<div class="mobile-dish-meta">' +
      '<span class="mobile-dish-price">' +
      formatMoney(product.price) +
      "</span>" +
      (hasDiscount ? '<span class="mobile-dish-old">' + formatMoney(product.oldPrice) + "</span>" : "") +
      (weightStr ? "<span>· " + escapeHtml(weightStr) + "</span>" : "") +
      (!avail ? '<span style="color:var(--danger);font-weight:700;">· Нет в наличии</span>' : "") +
      (promoBadgeText ? '<span class="badge badge-sale" style="padding:1px 7px;font-size:10.5px;">' + escapeHtml(promoBadgeText) + "</span>" : "") +
      "</div>" +
      "</div>" +
      '<div class="mobile-dish-right">' +
      (qty > 0
        ? '<span class="mobile-in-cart-pill">' + escapeHtml(formatScaledWeightLabel(weightStr, qty)) + "</span>"
        : "") +
      '<span class="mobile-open-arrow">›</span>' +
      "</div>" +
      "</div>"
    );
  }

  function openDishVisitkaModal(productId) {
    activeVisitkaProductId = Number(productId);
    renderDishVisitkaModal();
    document.getElementById("dishDetailBackdrop").hidden = false;
  }

  function renderDishVisitkaModal() {
    if (!activeVisitkaProductId) return;
    const product = catalogData.products.find((p) => Number(p.id) === Number(activeVisitkaProductId));
    const bodyEl = document.getElementById("dishDetailBody");
    if (!product || !bodyEl) return;

    const catObj = catalogData.categories.find((c) => c.id === product.categoryId);
    const avail = isEffectivelyAvailable(product);
    const qty = cart[product.id] || 0;
    const maxAllowed = getMaxAllowedQty(product);
    const hasDiscount = product.oldPrice && Number(product.oldPrice) > Number(product.price);
    const weightStr = (product.weight || "").trim();
    const descStr = (product.description || "").trim();
    const rawPicked = selectedMultipliers[product.id] || 1;
    const clampedPicked = Number.isFinite(maxAllowed) ? Math.max(1, Math.min(rawPicked, maxAllowed)) : rawPicked;
    const displayMult = qty > 0 ? qty : clampedPicked;
    const scaledWeightText = formatScaledWeightLabel(weightStr, displayMult);
    const promoBadgeText = avail ? getActivePromoBadgeForProduct(product) : "";
    const dishComments = commentsList.filter((c) => Number(c.productId) === Number(product.id));

    const mediaHtml = product.image
      ? '<img src="' + escapeHtml(product.image) + '" alt="' + escapeHtml(product.name) + '" />'
      : '<div class="media-placeholder cat-' +
        escapeHtml(product.categoryId) +
        '"><div class="media-placeholder-icon">' +
        categoryIcon(product.categoryId) +
        "</div></div>";

    let portionHtml = "";
    if (avail) {
      portionHtml =
        '<div class="portion-picker" style="margin:10px 0 14px;">' +
        PORTION_STEPS.map((m) => {
          const disabled = m > maxAllowed;
          const isAct = displayMult === m;
          return (
            '<button type="button" class="portion-chip ' +
            (isAct ? "active" : "") +
            '" data-visitka-mult="' +
            m +
            '" ' +
            (disabled ? "disabled" : "") +
            ">" +
            escapeHtml(formatScaledWeightLabel(weightStr, m)) +
            "</button>"
          );
        }).join("") +
        "</div>";
    }

    let actionHtml = "";
    if (!avail) {
      actionHtml = '<button type="button" class="btn-add" disabled style="padding:12px 18px;">Нет в наличии</button>';
    } else if (qty > 0) {
      const atMax = qty >= maxAllowed;
      actionHtml =
        '<div class="qty-stepper">' +
        '<button type="button" id="visitkaDecBtn" aria-label="Меньше">−</button>' +
        "<span>" +
        escapeHtml(formatScaledWeightLabel(weightStr, qty)) +
        "</span>" +
        '<button type="button" id="visitkaIncBtn" ' +
        (atMax ? "disabled" : "") +
        ' aria-label="Больше">+</button>' +
        "</div>";
    } else {
      actionHtml =
        '<button type="button" class="btn-add" id="visitkaAddBtn" style="padding:12px 22px; font-size:14.5px;">В корзину</button>';
    }

    bodyEl.innerHTML =
      '<div class="dish-visitka-media">' +
      mediaHtml +
      '<div class="badges-top" style="right:54px;">' +
      '<span class="badge badge-cat">' +
      escapeHtml(catObj ? catObj.name : "") +
      "</span>" +
      (promoBadgeText ? '<span class="badge badge-sale">' + escapeHtml(promoBadgeText) + "</span>" : "") +
      "</div>" +
      "</div>" +
      '<div class="dish-visitka-content">' +
      '<h3 class="product-title" style="font-size:26px; margin-bottom:6px;">' +
      escapeHtml(product.name) +
      "</h3>" +
      (descStr ? '<p class="product-desc" style="margin-bottom:10px;">' + escapeHtml(descStr) + "</p>" : "") +
      portionHtml +
      '<div class="price-action-row" style="margin-bottom:12px;">' +
      '<div class="price-block">' +
      '<span class="price-weight-caption">Цена за ' +
      escapeHtml(scaledWeightText) +
      "</span>" +
      '<div class="price-values">' +
      '<span class="price-current" style="font-size:22px;">' +
      formatMoney(Number(product.price) * displayMult) +
      "</span>" +
      (hasDiscount ? '<span class="price-old">' + formatMoney(Number(product.oldPrice) * displayMult) + "</span>" : "") +
      "</div>" +
      "</div>" +
      actionHtml +
      "</div>" +
      '<div class="card-comments-bar" id="visitkaOpenCommentsBtn" style="margin-bottom:0;">' +
      "<span>💬 Отзывы покупателей (" +
      dishComments.length +
      ")</span>" +
      "<strong>Открыть →</strong>" +
      "</div>" +
      "</div>";

    bodyEl.querySelectorAll("[data-visitka-mult]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const m = Math.max(1, Number(chip.getAttribute("data-visitka-mult")) || 1);
        if (m > maxAllowed) return;
        selectedMultipliers[product.id] = m;
        if (cart[product.id] > 0) {
          cart[product.id] = m;
          saveCart();
          updateCartUI();
        }
        renderDishVisitkaModal();
        renderCatalog();
      });
    });

    const addBtn = document.getElementById("visitkaAddBtn");
    if (addBtn) {
      addBtn.addEventListener("click", () => {
        cart[product.id] = Math.min(maxAllowed, Math.max(1, selectedMultipliers[product.id] || 1));
        saveCart();
        updateCartUI();
        renderDishVisitkaModal();
        renderCatalog();
      });
    }

    const incBtn = document.getElementById("visitkaIncBtn");
    if (incBtn) {
      incBtn.addEventListener("click", () => {
        if ((cart[product.id] || 0) < maxAllowed) {
          cart[product.id] = (cart[product.id] || 0) + 1;
          selectedMultipliers[product.id] = cart[product.id];
          saveCart();
          updateCartUI();
          renderDishVisitkaModal();
          renderCatalog();
        }
      });
    }

    const decBtn = document.getElementById("visitkaDecBtn");
    if (decBtn) {
      decBtn.addEventListener("click", () => {
        if (cart[product.id] > 1) {
          cart[product.id] -= 1;
          selectedMultipliers[product.id] = cart[product.id];
        } else {
          delete cart[product.id];
          selectedMultipliers[product.id] = 1;
        }
        saveCart();
        updateCartUI();
        renderDishVisitkaModal();
        renderCatalog();
      });
    }

    const commBtn = document.getElementById("visitkaOpenCommentsBtn");
    if (commBtn) {
      commBtn.addEventListener("click", () => {
        document.getElementById("dishDetailBackdrop").hidden = true;
        openCommentsModal(product.id);
      });
    }
  }

  function renderCatalog() {
    const container = document.getElementById("catalogContainer");
    const catMap = {};
    catalogData.categories.forEach((c) => (catMap[c.id] = c));
    const autoOpenMobile = Boolean(searchQuery || onlyAvailable || onlyDiscount);

    let html = "";

    if (activeCategory === "all") {
      for (const cat of catalogData.categories) {
        const items = catalogData.products.filter((p) => p.categoryId === cat.id).filter(matchesFilters);
        if (items.length === 0) continue;
        const isOpenMobile = autoOpenMobile || expandedMobileCats.has(cat.id);

        html +=
          '<section class="category-section ' +
          (isOpenMobile ? "" : "mobile-collapsed") +
          '" data-cat-section="' +
          escapeHtml(cat.id) +
          '">' +
          '<div class="category-heading" data-toggle-mobile-cat="' +
          escapeHtml(cat.id) +
          '">' +
          "<h2>" +
          categoryIcon(cat.id) +
          " " +
          escapeHtml(cat.name) +
          "</h2>" +
          '<span class="category-accordion-toggle">' +
          items.length +
          " блюд " +
          (isOpenMobile ? "▴" : "▾") +
          "</span>" +
          (cat.subtitle ? "<span>" + escapeHtml(cat.subtitle) + "</span>" : "") +
          "</div>" +
          '<div class="mobile-compact-list">' +
          items.map((p) => renderMobileCompactRow(p)).join("") +
          "</div>" +
          '<div class="product-grid">' +
          items.map((p) => renderProductCard(p, cat)).join("") +
          "</div>" +
          "</section>";
      }
    } else {
      const items = catalogData.products.filter(matchesFilters);
      const currentCat = catMap[activeCategory];
      const headingTitle =
        activeCategory === "missing_weight"
          ? "⚖️ Блюда без указанной граммовки"
          : activeCategory === "hidden_items"
          ? "🙈 Временно скрытые блюда"
          : currentCat
          ? categoryIcon(currentCat.id) + " " + currentCat.name
          : "Меню";

      if (items.length > 0) {
        html +=
          '<section class="category-section">' +
          '<div class="category-heading">' +
          "<h2>" +
          escapeHtml(headingTitle) +
          "</h2>" +
          "<span>Найдено позиций: " +
          items.length +
          "</span>" +
          "</div>" +
          '<div class="mobile-compact-list">' +
          items.map((p) => renderMobileCompactRow(p)).join("") +
          "</div>" +
          '<div class="product-grid">' +
          items.map((p) => renderProductCard(p, catMap[p.categoryId])).join("") +
          "</div>" +
          "</section>";
      }
    }

    if (!html) {
      html =
        '<div style="text-align:center; padding: 48px 16px; color: var(--text-muted);">' +
        "<p style='font-size:18px; margin-bottom:10px;'>По выбранным фильтрам блюд не найдено.</p>" +
        '<button type="button" class="btn btn-outline" id="resetFiltersBtn">Показать всё меню</button>' +
        "</div>";
    }

    container.innerHTML = html;

    container.querySelectorAll("img[data-fallback-id]").forEach((img) => {
      img.addEventListener("error", function () {
        const id = Number(img.getAttribute("data-fallback-id"));
        const prod = catalogData.products.find((x) => x.id === id);
        if (!prod) return;
        const wrapper = document.createElement("div");
        wrapper.className = "media-placeholder cat-" + prod.categoryId;
        wrapper.innerHTML =
          '<div class="media-placeholder-icon">' +
          categoryIcon(prod.categoryId) +
          "</div>" +
          '<div class="media-placeholder-title">' +
          escapeHtml(prod.name) +
          "</div>";
        img.replaceWith(wrapper);
      });
    });

    const resetBtn = document.getElementById("resetFiltersBtn");
    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        activeCategory = "all";
        searchQuery = "";
        onlyAvailable = false;
        onlyDiscount = false;
        document.getElementById("searchInput").value = "";
        document.getElementById("onlyAvailableCheck").checked = false;
        document.getElementById("onlyDiscountCheck").checked = false;
        renderCategoryTabs();
        renderCatalog();
      });
    }

    bindCardEvents(container);
    updateEditorStats();
  }

  function bindCardEvents(container) {
    // Сворачивание/разворачивание категорий на телефоне + открытие визитки блюда
    container.querySelectorAll("[data-toggle-mobile-cat]").forEach((hdr) => {
      hdr.addEventListener("click", () => {
        if (window.innerWidth > 720) return;
        const cid = hdr.getAttribute("data-toggle-mobile-cat");
        if (expandedMobileCats.has(cid)) expandedMobileCats.delete(cid);
        else expandedMobileCats.add(cid);
        renderCatalog();
      });
    });

    container.querySelectorAll("[data-open-visitka]").forEach((row) => {
      row.addEventListener("click", () => {
        openDishVisitkaModal(Number(row.getAttribute("data-open-visitka")));
      });
    });

    // Выбор количества порций / штук прямо на карточке (например, 4 шт, 8 шт, 12 шт, 16 шт)
    container.querySelectorAll("[data-portion-prod]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const id = Number(chip.getAttribute("data-portion-prod"));
        const mult = Math.max(1, Number(chip.getAttribute("data-portion-mult")) || 1);
        const prod = catalogData.products.find((p) => p.id === id);
        if (!prod || !isEffectivelyAvailable(prod)) return;
        const maxQty = getMaxAllowedQty(prod);
        if (mult > maxQty) return;
        selectedMultipliers[id] = mult;
        if (cart[id] > 0) {
          cart[id] = mult;
          saveCart();
          updateCartUI();
        }
        renderCatalog();
      });
    });

    container.querySelectorAll("[data-cart-add-selected]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = Number(btn.getAttribute("data-cart-add-selected"));
        const prod = catalogData.products.find((p) => p.id === id);
        if (!prod || !isEffectivelyAvailable(prod)) return;
        const maxQty = getMaxAllowedQty(prod);
        const picked = Math.min(maxQty, Math.max(1, selectedMultipliers[id] || 1));
        if (picked <= 0) return;
        cart[id] = picked;
        saveCart();
        updateCartUI();
        renderCatalog();
      });
    });

    container.querySelectorAll("[data-cart-inc]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = Number(btn.getAttribute("data-cart-inc"));
        const prod = catalogData.products.find((p) => p.id === id);
        if (!prod || !isEffectivelyAvailable(prod)) return;
        const maxQty = getMaxAllowedQty(prod);
        const curr = cart[id] || 0;
        if (curr >= maxQty) {
          showToast("Достигнут лимит для блюда «" + prod.name + "» (" + maxQty + " порц.)");
          return;
        }
        cart[id] = curr + 1;
        selectedMultipliers[id] = cart[id];
        saveCart();
        updateCartUI();
        renderCatalog();
      });
    });

    container.querySelectorAll("[data-cart-dec]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = Number(btn.getAttribute("data-cart-dec"));
        if (cart[id] > 1) {
          cart[id] -= 1;
          selectedMultipliers[id] = cart[id];
        } else {
          delete cart[id];
          selectedMultipliers[id] = 1;
        }
        saveCart();
        updateCartUI();
        renderCatalog();
      });
    });

    container.querySelectorAll("[data-open-comments]").forEach((el) => {
      el.addEventListener("click", () => openCommentsModal(Number(el.getAttribute("data-open-comments"))));
    });

    if (!isAdmin()) return;

    container.querySelectorAll("[data-inline-weight]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const id = Number(inp.getAttribute("data-inline-weight"));
        const prod = catalogData.products.find((p) => p.id === id);
        if (!prod) return;
        prod.weight = inp.value.trim();
        persistCatalog("Граммовка сохранена");
        renderCategoryTabs();
        renderCatalog();
      });
    });

    container.querySelectorAll("[data-preset-id]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const id = Number(chip.getAttribute("data-preset-id"));
        const val = chip.getAttribute("data-preset-val");
        const prod = catalogData.products.find((p) => p.id === id);
        if (!prod) return;
        prod.weight = val;
        persistCatalog("Фасовка «" + val + "» для «" + prod.name + "»");
        renderCategoryTabs();
        renderCatalog();
      });
    });

    container.querySelectorAll("[data-inline-price]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const id = Number(inp.getAttribute("data-inline-price"));
        const prod = catalogData.products.find((p) => p.id === id);
        if (!prod) return;
        prod.price = Math.max(0, Number(inp.value) || 0);
        persistCatalog("Цена обновлена: " + formatMoney(prod.price));
        updateCartUI();
        renderCatalog();
      });
    });

    container.querySelectorAll("[data-quick-disc]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const id = Number(chip.getAttribute("data-quick-disc"));
        const pct = Number(chip.getAttribute("data-disc-val")) || 0;
        const prod = catalogData.products.find((p) => p.id === id);
        if (!prod) return;
        const base =
          prod.oldPrice && Number(prod.oldPrice) > Number(prod.price)
            ? Number(prod.oldPrice)
            : Number(prod.price);
        if (pct <= 0) {
          prod.price = base;
          prod.oldPrice = null;
          persistCatalog("Скидка снята для «" + prod.name + "»");
        } else {
          prod.oldPrice = base;
          prod.price = Math.round((base * (100 - pct)) / 100);
          persistCatalog("Скидка −" + pct + "% для «" + prod.name + "»");
        }
        updateCartUI();
        renderCatalog();
      });
    });

    container.querySelectorAll("[data-inline-stock]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const id = Number(inp.getAttribute("data-inline-stock"));
        const prod = catalogData.products.find((p) => p.id === id);
        if (!prod) return;
        const raw = inp.value.trim();
        prod.stockLimit = raw === "" ? null : Math.max(0, parseInt(raw, 10) || 0);
        if (prod.stockLimit !== null && cart[id] > prod.stockLimit) {
          if (prod.stockLimit === 0) delete cart[id];
          else cart[id] = prod.stockLimit;
          saveCart();
        }
        persistCatalog("Остаток обновлён");
        updateCartUI();
        renderCatalog();
      });
    });

    container.querySelectorAll("[data-inline-avail]").forEach((chk) => {
      chk.addEventListener("change", () => {
        const id = Number(chk.getAttribute("data-inline-avail"));
        const prod = catalogData.products.find((p) => p.id === id);
        if (!prod) return;
        prod.available = chk.checked;
        if (!prod.available && cart[id]) {
          delete cart[id];
          saveCart();
        }
        persistCatalog(prod.name + ": " + (prod.available ? "В наличии" : "Нет в наличии"));
        updateCartUI();
        renderCatalog();
      });
    });

    container.querySelectorAll("[data-inline-hidden]").forEach((chk) => {
      chk.addEventListener("change", () => {
        const id = Number(chk.getAttribute("data-inline-hidden"));
        const prod = catalogData.products.find((p) => p.id === id);
        if (!prod) return;
        prod.hidden = chk.checked;
        if (prod.hidden && cart[id]) {
          delete cart[id];
          saveCart();
        }
        persistCatalog(prod.hidden ? "Блюдо скрыто" : "Блюдо на витрине");
        renderCategoryTabs();
        renderCatalog();
        renderSushiBelt();
        updateCartUI();
      });
    });

    container.querySelectorAll("[data-upload-photo]").forEach((btn) => {
      btn.addEventListener("click", () => {
        quickPhotoTargetId = Number(btn.getAttribute("data-upload-photo"));
        const fileInp = document.getElementById("quickPhotoInput");
        fileInp.value = "";
        fileInp.click();
      });
    });

    container.querySelectorAll("[data-edit-modal]").forEach((btn) => {
      btn.addEventListener("click", () => openProductModal(Number(btn.getAttribute("data-edit-modal"))));
    });

    container.querySelectorAll("[data-delete-prod]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = Number(btn.getAttribute("data-delete-prod"));
        const prod = catalogData.products.find((p) => p.id === id);
        if (!prod) return;
        if (confirm("Удалить блюдо «" + prod.name + "» навсегда?")) {
          catalogData.products = catalogData.products.filter((p) => p.id !== id);
          delete cart[id];
          saveCart();
          persistCatalog("Удалено: " + prod.name);
          renderCategoryTabs();
          renderCatalog();
          renderSushiBelt();
          updateCartUI();
        }
      });
    });
  }

  // ==================== ПРОСТОЕ ОКНО ДОБАВЛЕНИЯ / РЕДАКТИРОВАНИЯ БЛЮДА ====================
  function renderModalCategoryPills(selectedCatId) {
    const catSelect = document.getElementById("editProdCategory");
    const pillsBox = document.getElementById("modalCategoryPills");
    catSelect.innerHTML = catalogData.categories
      .map((c) => '<option value="' + escapeHtml(c.id) + '">' + escapeHtml(c.name) + "</option>")
      .join("");
    catSelect.value = selectedCatId;

    pillsBox.innerHTML = catalogData.categories
      .map(
        (c) =>
          '<button type="button" class="cat-pick-btn ' +
          (c.id === selectedCatId ? "selected" : "") +
          '" data-pick-cat="' +
          escapeHtml(c.id) +
          '">' +
          categoryIcon(c.id) +
          " " +
          escapeHtml(c.name) +
          "</button>"
      )
      .join("");

    pillsBox.querySelectorAll("[data-pick-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const cid = btn.getAttribute("data-pick-cat");
        catSelect.value = cid;
        pillsBox.querySelectorAll("[data-pick-cat]").forEach((b) => {
          b.classList.toggle("selected", b.getAttribute("data-pick-cat") === cid);
        });
      });
    });
  }

  function setModalPhotoPreview(src) {
    const img = document.getElementById("modalPhotoPreview");
    const promptEl = document.getElementById("modalPhotoPrompt");
    if (src) {
      img.src = src;
      img.hidden = false;
      promptEl.innerHTML =
        '<div style="font-size:12.5px; font-weight:700; color:var(--forest);">✓ Фото выбрано — нажмите, чтобы заменить</div>';
    } else {
      img.removeAttribute("src");
      img.hidden = true;
      promptEl.innerHTML =
        '<div style="font-size:28px; line-height:1.1; margin-bottom:4px;">📷</div>' +
        '<div style="font-weight:700; font-size:13.5px;">Нажмите или перетащите фото сюда</div>' +
        '<div style="font-size:12px; color:var(--text-soft);">JPG, PNG или WebP</div>';
    }
  }

  function openProductModal(productId) {
    if (!isAdmin()) return;
    const backdrop = document.getElementById("productModalBackdrop");
    const advDetails = document.getElementById("modalAdvancedDetails");
    const submitBtn = document.getElementById("saveProdSubmitBtn");
    document.getElementById("editProdImageFile").value = "";
    modalDroppedDataUrl = "";

    if (productId) {
      const prod = catalogData.products.find((p) => p.id === productId);
      if (!prod) return;
      const base =
        prod.oldPrice && Number(prod.oldPrice) > Number(prod.price)
          ? Number(prod.oldPrice)
          : Number(prod.price);
      const pct = base > prod.price ? Math.round((1 - Number(prod.price) / base) * 100) : 0;

      document.getElementById("productModalTitle").textContent = "Редактировать блюдо";
      submitBtn.textContent = "Сохранить изменения";
      document.getElementById("editProdId").value = String(prod.id);
      renderModalCategoryPills(prod.categoryId);
      setModalPhotoPreview(prod.image || "");
      document.getElementById("editProdName").value = prod.name || "";
      document.getElementById("editProdWeight").value = prod.weight || "";
      document.getElementById("editProdBasePrice").value = pct > 0 ? base : "";
      document.getElementById("editProdDiscountPct").value = pct;
      document.getElementById("editProdPrice").value = prod.price;
      document.getElementById("editProdStockLimit").value =
        prod.stockLimit !== null && prod.stockLimit !== undefined ? prod.stockLimit : "";
      document.getElementById("editProdMaxPerOrder").value =
        prod.maxPerOrder !== null && prod.maxPerOrder !== undefined ? prod.maxPerOrder : "";
      document.getElementById("editProdDesc").value = prod.description || "";
      document.getElementById("editProdImageUrl").value =
        prod.image && !prod.image.startsWith("data:") ? prod.image : "";
      document.getElementById("editProdAvailable").checked = Boolean(prod.available);
      document.getElementById("editProdHidden").checked = Boolean(prod.hidden);
      advDetails.open = Boolean(pct > 0 || prod.maxPerOrder || prod.hidden || !prod.available);
    } else {
      const defaultCat =
        activeCategory !== "all" &&
        activeCategory !== "missing_weight" &&
        activeCategory !== "hidden_items"
          ? activeCategory
          : catalogData.categories[0].id;

      document.getElementById("productModalTitle").textContent = "Новое блюдо";
      submitBtn.textContent = "Готово — добавить в меню";
      document.getElementById("editProdId").value = "";
      renderModalCategoryPills(defaultCat);
      setModalPhotoPreview("");
      document.getElementById("editProdName").value = "";
      document.getElementById("editProdWeight").value = "";
      document.getElementById("editProdBasePrice").value = "";
      document.getElementById("editProdDiscountPct").value = "0";
      document.getElementById("editProdPrice").value = "";
      document.getElementById("editProdStockLimit").value = "";
      document.getElementById("editProdMaxPerOrder").value = "";
      document.getElementById("editProdDesc").value = "";
      document.getElementById("editProdImageUrl").value = "";
      document.getElementById("editProdAvailable").checked = true;
      document.getElementById("editProdHidden").checked = false;
      advDetails.open = false;
    }

    backdrop.hidden = false;
  }

  // ==================== КОММЕНТАРИИ ====================
  function openCommentsModal(productId) {
    const prod = catalogData.products.find((p) => Number(p.id) === Number(productId));
    if (!prod) return;

    document.getElementById("commentProductId").value = String(prod.id);
    document.getElementById("commentsModalTitle").textContent = "Отзывы: " + prod.name;

    const promptEl = document.getElementById("commentLoginPrompt");
    const formEl = document.getElementById("addCommentForm");

    if (currentUser) {
      promptEl.hidden = true;
      formEl.hidden = false;
      document.getElementById("commentCurrentAuthorLabel").textContent =
        currentUser.name + " (@" + currentUser.telegram + ")";
    } else {
      promptEl.hidden = false;
      formEl.hidden = true;
    }

    renderDishCommentsList(prod.id);
    markFormOpened("comment");
    document.getElementById("commentsModalBackdrop").hidden = false;
  }

  function renderDishCommentsList(productId) {
    const listEl = document.getElementById("dishCommentsList");
    const items = commentsList.filter((c) => Number(c.productId) === Number(productId));

    if (items.length === 0) {
      listEl.innerHTML =
        '<div style="padding:18px; text-align:center; color:var(--text-muted); background:var(--surface-warm); border-radius:12px;">' +
        "К этому блюду пока нет отзывов. Станьте первым!" +
        "</div>";
      return;
    }

    listEl.innerHTML = items
      .map((c) => {
        const tgBadge = c.telegramUsername
          ? ' <span class="tg-verified-badge">@' + escapeHtml(c.telegramUsername) + "</span>"
          : "";
        const delBtn = isAdmin()
          ? '<button type="button" class="link-btn danger" data-del-comment="' + escapeHtml(c.id) + '">🗑 Удалить</button>'
          : "";

        return (
          '<div class="comment-item">' +
          '<div class="comment-item-head">' +
          "<div><strong>" +
          escapeHtml(c.authorName || "Гость") +
          "</strong>" +
          tgBadge +
          ' · <span style="color:#e08b26;">' +
          starsString(c.rating) +
          "</span></div>" +
          "<div><span>" +
          escapeHtml(formatRelativeDate(c.createdAt)) +
          "</span> " +
          delBtn +
          "</div>" +
          "</div>" +
          '<div style="font-size:13.5px;">' +
          escapeHtml(c.text) +
          "</div>" +
          "</div>"
        );
      })
      .join("");

    if (isAdmin()) {
      listEl.querySelectorAll("[data-del-comment]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const cid = btn.getAttribute("data-del-comment");
          commentsList = commentsList.filter((x) => String(x.id) !== String(cid));
          if (getCloudUrl()) {
            await cloudCall("delete_comment", { id: cid }).catch(() => {});
          } else if (serverReachable) {
            await fetch("/api/comments/delete", {
              method: "POST",
              headers: authHeaders(),
              body: JSON.stringify({ id: cid })
            }).catch(() => {});
          }
          renderDishCommentsList(productId);
          renderSushiBelt();
          renderCatalog();
          showToast("Комментарий удалён");
        });
      });
    }
  }

  // ==================== КЛИЕНТЫ И ЗАКАЗЫ В АДМИНКЕ ====================
  async function openUsersAdminModal() {
    if (!isAdmin()) return;
    document.getElementById("usersAdminBackdrop").hidden = false;
    await refreshUsersAdminList();
  }

  async function refreshUsersAdminList() {
    const box = document.getElementById("registeredUsersList");
    box.innerHTML = "<p style='font-size:13px; color:var(--text-muted);'>Загрузка клиентов...</p>";
    try {
      let data = null;
      if (getCloudUrl()) {
        data = await cloudCall("admin_users", {});
      } else {
        const resp = await fetch("/api/admin/users", { headers: authHeaders() });
        data = await resp.json();
      }
      if (!data.ok) return;

      const users = data.users || [];
      const presets = data.presetRules || [];
      const regSet = new Set(users.map((u) => String(u.telegram || "").toLowerCase()));
      const waitingPresets = presets.filter((r) => !regSet.has(String(r.telegram || "").toLowerCase()));

      let html = "";
      if (users.length === 0 && waitingPresets.length === 0) {
        html =
          "<p style='font-size:13px; color:var(--text-muted);'>Пока никто не зарегистрировался. Вы можете заранее назначить скидку любому человеку по его @telegram в форме выше!</p>";
      } else {
        if (users.length > 0) {
          html += "<div class='form-section-title' style='margin-top:0;'>Зарегистрированные пользователи (" + users.length + ")</div>";
          html += users
            .map(
              (u) =>
                '<div class="promo-admin-item">' +
                "<div>" +
                "<strong>" +
                escapeHtml(u.name) +
                "</strong> · <span class='tg-verified-badge'>@" +
                escapeHtml(u.telegram) +
                "</span> " +
                (u.isAdmin ? '<span class="badge badge-sale">👑 Админ</span> ' : "") +
                (u.personalDiscountPercent > 0
                  ? '<span class="badge badge-cat">💎 Личная скидка −' + u.personalDiscountPercent + "%</span>"
                  : "") +
                '<div style="font-size:12px; color:var(--text-muted); margin-top:3px;">' +
                (u.phone ? "Тел: " + escapeHtml(u.phone) + " · " : "") +
                (u.note ? "Заметка: " + escapeHtml(u.note) : "Без заметок") +
                "</div>" +
                "</div>" +
                '<button type="button" class="btn btn-outline" style="padding:5px 11px; font-size:12px;" data-pick-user="' +
                escapeHtml(u.telegram) +
                '" data-pick-disc="' +
                Number(u.personalDiscountPercent || 0) +
                '" data-pick-note="' +
                escapeHtml(u.note || "") +
                '" data-pick-adm="' +
                (u.isAdmin ? "1" : "0") +
                '">Изменить скидку</button>' +
                "</div>"
            )
            .join("");
        }

        if (waitingPresets.length > 0) {
          html += "<div class='form-section-title'>Назначены заранее (ожидают регистрации)</div>";
          html += waitingPresets
            .map(
              (r) =>
                '<div class="promo-admin-item">' +
                "<div>" +
                "<span class='tg-verified-badge'>@" +
                escapeHtml(r.telegram) +
                "</span> " +
                (r.makeAdmin ? '<span class="badge badge-sale">👑 Будущий админ</span> ' : "") +
                (r.discountPercent > 0
                  ? '<span class="badge badge-cat">💎 Скидка −' + r.discountPercent + "%</span>"
                  : "") +
                (r.note ? '<div style="font-size:12px; color:var(--text-muted);">' + escapeHtml(r.note) + "</div>" : "") +
                "</div>" +
                "</div>"
            )
            .join("");
        }
      }

      box.innerHTML = html;
      box.querySelectorAll("[data-pick-user]").forEach((btn) => {
        btn.addEventListener("click", () => {
          document.getElementById("targetUserTgInput").value = "@" + btn.getAttribute("data-pick-user");
          document.getElementById("targetUserDiscInput").value = btn.getAttribute("data-pick-disc");
          document.getElementById("targetUserNoteInput").value = btn.getAttribute("data-pick-note");
          document.getElementById("targetUserAdminCheck").checked = btn.getAttribute("data-pick-adm") === "1";
          document.getElementById("targetUserDiscInput").focus();
        });
      });
    } catch (e) {}
  }

  async function openOrdersAdminModal() {
    if (!isAdmin()) return;
    document.getElementById("ordersAdminBackdrop").hidden = false;
    const box = document.getElementById("ordersAdminList");
    box.innerHTML = "<p style='font-size:13px; color:var(--text-muted);'>Загрузка заказов...</p>";
    try {
      let data = null;
      if (getCloudUrl()) {
        data = await cloudCall("admin_orders", {});
      } else {
        const resp = await fetch("/api/admin/orders", { headers: authHeaders() });
        data = await resp.json();
      }
      renderOrdersAdminItems(data.orders || []);
    } catch (e) {
      box.innerHTML = "<p style='color:var(--danger);'>Ошибка загрузки заказов.</p>";
    }
  }

  function renderOrdersAdminItems(orders) {
    const box = document.getElementById("ordersAdminList");
    if (orders.length === 0) {
      box.innerHTML =
        "<div style='padding:20px; text-align:center; color:var(--text-muted); background:var(--surface-warm); border-radius:12px;'>Заказов на сайте пока нет.</div>";
      return;
    }

    const statuses = ["Новый", "Подтверждён", "Оплачен", "Выдан", "Отменён"];
    box.innerHTML = orders
      .map((o) => {
        const cust = o.customer || {};
        const itemsTxt = (o.items || [])
          .map((it) => escapeHtml(it.name) + " × " + Number(it.qty) + " (" + formatMoney(it.sum) + ")")
          .join("<br/>");
        const opts = statuses
          .map((st) => '<option value="' + st + '" ' + ((o.status || "Новый") === st ? "selected" : "") + ">" + st + "</option>")
          .join("");

        return (
          '<div class="comment-item">' +
          '<div class="comment-item-head">' +
          "<div><strong>Заказ #" +
          escapeHtml(o.orderId) +
          "</strong> · " +
          formatMoney(o.total) +
          " · " +
          escapeHtml(cust.friday || "") +
          " (" +
          escapeHtml(cust.windowTime || "") +
          ")</div>" +
          '<select data-order-status="' +
          escapeHtml(o.orderId) +
          '" style="padding:4px 8px; border-radius:8px; font-size:12px; font-weight:700;">' +
          opts +
          "</select>" +
          "</div>" +
          '<div style="font-size:12.5px; color:var(--text-muted); margin-bottom:6px;">' +
          "Покупатель: <strong>" +
          escapeHtml(cust.name || "") +
          "</strong> · Тел: <strong>" +
          escapeHtml(cust.phone || "") +
          "</strong>" +
          (cust.tg ? " · Telegram: <span class='tg-verified-badge'>" + escapeHtml(cust.tg) + "</span>" : "") +
          " · " +
          (cust.deliveryMethod === "courier" ? "Курьер покупателя" : "Самовывоз") +
          "</div>" +
          '<div style="font-size:13px;">' +
          itemsTxt +
          "</div>" +
          (cust.comment
            ? '<div style="font-size:12px; color:#7b4714; margin-top:4px;">Комментарий: ' + escapeHtml(cust.comment) + "</div>"
            : "") +
          "</div>"
        );
      })
      .join("");

    box.querySelectorAll("[data-order-status]").forEach((sel) => {
      sel.addEventListener("change", async () => {
        const oid = sel.getAttribute("data-order-status");
        const st = sel.value;
        if (getCloudUrl()) {
          await cloudCall("admin_order_status", { orderId: oid, status: st }).catch(() => {});
        } else {
          await fetch("/api/admin/order-status", {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({ orderId: oid, status: st })
          }).catch(() => {});
        }
        showToast("Статус заказа #" + oid + ": " + st);
      });
    });
  }

  // ==================== КОРЗИНА ====================
  function formatMultipliedWeight(weightStr, qty) {
    if (!weightStr) return qty + " порц.";
    const match = weightStr.match(/^(\d+(?:[.,]\d+)?)\s*(г|гр|кг|шт|мл|л)$/i);
    if (!match) return qty + " × " + weightStr;
    const val = parseFloat(match[1].replace(",", "."));
    const unit = match[2].toLowerCase();
    const total = val * qty;
    if ((unit === "г" || unit === "гр") && total >= 1000) {
      return qty + " × " + weightStr + " (" + (total / 1000).toLocaleString("ru-RU") + " кг)";
    }
    return qty + " × " + weightStr + " (" + total.toLocaleString("ru-RU") + " " + unit + ")";
  }

  function calculateCartTotals() {
    let totalCount = 0;
    let subtotal = 0;
    let oldSubtotal = 0;
    const activeLines = [];

    for (const [idStr, rawQty] of Object.entries(cart)) {
      const id = Number(idStr);
      const prod = catalogData.products.find((p) => p.id === id);
      if (!prod || prod.hidden || !isEffectivelyAvailable(prod) || rawQty <= 0) continue;

      const maxQty = getMaxAllowedQty(prod);
      const qty = Math.min(rawQty, maxQty);
      if (qty !== rawQty) {
        cart[id] = qty;
        saveCart();
      }
      if (qty <= 0) continue;

      totalCount += qty;
      const lineSum = prod.price * qty;
      const lineOld = (prod.oldPrice && prod.oldPrice > prod.price ? prod.oldPrice : prod.price) * qty;
      subtotal += lineSum;
      oldSubtotal += lineOld;
      activeLines.push({ prod, qty, lineSum, maxQty });
    }

    const promoEval = evaluateCartPromotions(activeLines, subtotal);
    const finalTotal = Math.max(0, subtotal - promoEval.promoDiscountTotal);
    const itemDiscount = oldSubtotal - subtotal;

    return { totalCount, subtotal, finalTotal, itemDiscount, activeLines, promoEval };
  }

  function updateCartUI() {
    const calc = calculateCartTotals();
    document.getElementById("headerCartCount").textContent = calc.totalCount;

    const mobileBar = document.getElementById("mobileCartBar");
    document.getElementById("mobileCartCount").textContent = calc.totalCount + " поз.";
    document.getElementById("mobileCartTotal").textContent = formatMoney(calc.finalTotal);
    if (calc.totalCount > 0) mobileBar.classList.add("has-items");
    else mobileBar.classList.remove("has-items");

    const itemsContainer = document.getElementById("cartItemsContainer");
    const checkoutSection = document.getElementById("checkoutSection");

    if (calc.activeLines.length === 0) {
      itemsContainer.innerHTML =
        '<div style="text-align:center; padding: 36px 12px; color: var(--text-muted);">' +
        "<div style='font-size:40px; margin-bottom:8px;'>🧺</div>" +
        "<p style='margin:0 0 6px; font-weight:700; color:var(--text);'>Корзина пока пуста</p>" +
        "<p style='margin:0; font-size:13.5px;'>Добавьте любимые блюда из меню.</p>" +
        "</div>";
      checkoutSection.hidden = true;
      return;
    }

    checkoutSection.hidden = false;
    itemsContainer.innerHTML = calc.activeLines
      .map(
        ({ prod, qty, lineSum, maxQty }) =>
          '<div class="cart-item">' +
          '<div style="flex:1;">' +
          '<div class="cart-item-title">' +
          escapeHtml(prod.name) +
          "</div>" +
          '<div class="cart-item-meta">' +
          escapeHtml(formatMultipliedWeight(prod.weight, qty)) +
          " · " +
          formatMoney(lineSum) +
          "</div>" +
          "</div>" +
          '<div class="qty-stepper">' +
          '<button type="button" data-drawer-dec="' +
          prod.id +
          '">−</button>' +
          "<span>" +
          escapeHtml(formatScaledWeightLabel(prod.weight, qty)) +
          "</span>" +
          '<button type="button" data-drawer-inc="' +
          prod.id +
          '" ' +
          (qty >= maxQty ? "disabled" : "") +
          ">+</button>" +
          "</div>" +
          "</div>"
      )
      .join("");

    itemsContainer.querySelectorAll("[data-drawer-inc]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = Number(btn.getAttribute("data-drawer-inc"));
        const prod = catalogData.products.find((p) => p.id === id);
        if (!prod) return;
        const maxQty = getMaxAllowedQty(prod);
        if ((cart[id] || 0) < maxQty) {
          cart[id] = (cart[id] || 0) + 1;
          saveCart();
          updateCartUI();
          renderCatalog();
        }
      });
    });

    itemsContainer.querySelectorAll("[data-drawer-dec]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = Number(btn.getAttribute("data-drawer-dec"));
        if (cart[id] > 1) cart[id] -= 1;
        else delete cart[id];
        saveCart();
        updateCartUI();
        renderCatalog();
      });
    });

    let hintsHtml = "";
    for (const ap of calc.promoEval.appliedList) {
      hintsHtml += '<div class="promo-applied-box">✅ ' + escapeHtml(ap.title) + ": " + escapeHtml(ap.text) + "</div>";
    }
    for (const hint of calc.promoEval.almostHints) {
      hintsHtml += '<div class="promo-hint-box">💡 ' + hint + "</div>";
    }
    document.getElementById("cartPromoHints").innerHTML = hintsHtml;

    document.getElementById("cartSummaryBox").innerHTML =
      '<div class="summary-line"><span>Сумма блюд</span><span>' +
      formatMoney(calc.subtotal) +
      "</span></div>" +
      (calc.itemDiscount > 0
        ? '<div class="summary-line" style="color:var(--olive);"><span>Скидки на блюда</span><span>−' +
          formatMoney(calc.itemDiscount) +
          "</span></div>"
        : "") +
      (calc.promoEval.promoDiscountTotal > 0
        ? '<div class="summary-line" style="color:var(--amber); font-weight:700;"><span>Персональная скидка и акции</span><span>−' +
          formatMoney(calc.promoEval.promoDiscountTotal) +
          "</span></div>"
        : "") +
      '<div class="summary-line total"><span>Итого к оплате</span><span>' +
      formatMoney(calc.finalTotal) +
      "</span></div>";

    populateFridaySelect();
  }

  function populateFridaySelect() {
    const sel = document.getElementById("pickupFridaySelect");
    const prevVal = sel.value;
    const fridays = getUpcomingFridays(4);
    sel.innerHTML = fridays
      .map(
        (f, idx) =>
          '<option value="' +
          escapeHtml(f.label) +
          '" ' +
          (prevVal === f.label || (!prevVal && idx === 0) ? "selected" : "") +
          ">" +
          escapeHtml(f.label) +
          (idx === 0 ? " (ближайшая дата)" : "") +
          "</option>"
      )
      .join("");
  }

  // ==================== ВСТРОЕННЫЙ ГЕНЕРАТОР QR-КОДОВ (ISO/IEC 18004, ЧИСТЫЙ SVG БЕЗ ВНЕШНИХ API) ====================
  function buildQrCodeSvg(text) {
    const bytes = new TextEncoder().encode(String(text || ""));
    // Спецификации версий 1..6 для уровня коррекции L (01) в побайтовом режиме (0100)
    const SPECS = [
      null,
      { v: 1, size: 21, dataBytes: 19, ecPerBlock: 7, blocks: 1, align: [] },
      { v: 2, size: 25, dataBytes: 34, ecPerBlock: 10, blocks: 1, align: [6, 18] },
      { v: 3, size: 29, dataBytes: 55, ecPerBlock: 15, blocks: 1, align: [6, 22] },
      { v: 4, size: 33, dataBytes: 80, ecPerBlock: 20, blocks: 1, align: [6, 26] },
      { v: 5, size: 37, dataBytes: 108, ecPerBlock: 26, blocks: 1, align: [6, 30] },
      { v: 6, size: 41, dataBytes: 136, ecPerBlock: 18, blocks: 2, align: [6, 34] }
    ];

    let spec = null;
    for (let v = 1; v <= 6; v++) {
      if (bytes.length + 2 <= SPECS[v].dataBytes) {
        spec = SPECS[v];
        break;
      }
    }
    if (!spec) return '<div class="qr-loading-placeholder">Ссылка слишком длинная</div>';

    // Поток бит данных
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };
    pushBits(0x4, 4); // Byte mode
    pushBits(bytes.length, 8);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

    const maxDataBits = spec.dataBytes * 8;
    const termLen = Math.min(4, maxDataBits - bits.length);
    pushBits(0, termLen);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataCw = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      dataCw.push(b);
    }
    let padToggle = 0;
    while (dataCw.length < spec.dataBytes) {
      dataCw.push(padToggle % 2 === 0 ? 0xec : 0x11);
      padToggle++;
    }

    // Поле Галуа GF(256) с примитивным полиномом 0x11d и код Рида-Соломона
    const EXP = new Uint8Array(512);
    const LOG = new Uint8Array(256);
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
    const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

    let gen = [1];
    for (let i = 0; i < spec.ecPerBlock; i++) {
      const next = new Array(gen.length + 1).fill(0);
      const root = EXP[i];
      for (let j = 0; j < gen.length; j++) {
        next[j] ^= gen[j];
        next[j + 1] ^= gfMul(gen[j], root);
      }
      gen = next;
    }

    const computeRs = (blockData) => {
      const rem = new Uint8Array(spec.ecPerBlock);
      for (let i = 0; i < blockData.length; i++) {
        const factor = blockData[i] ^ rem[0];
        for (let j = 0; j < spec.ecPerBlock - 1; j++) {
          rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], factor);
        }
        rem[spec.ecPerBlock - 1] = gfMul(gen[spec.ecPerBlock], factor);
      }
      return Array.from(rem);
    };

    const dataBlocks = [];
    const ecBlocks = [];
    const blockLen = spec.dataBytes / spec.blocks;
    for (let b = 0; b < spec.blocks; b++) {
      const slice = dataCw.slice(b * blockLen, (b + 1) * blockLen);
      dataBlocks.push(slice);
      ecBlocks.push(computeRs(slice));
    }

    const finalCw = [];
    for (let i = 0; i < blockLen; i++) {
      for (let b = 0; b < spec.blocks; b++) finalCw.push(dataBlocks[b][i]);
    }
    for (let i = 0; i < spec.ecPerBlock; i++) {
      for (let b = 0; b < spec.blocks; b++) finalCw.push(ecBlocks[b][i]);
    }

    const fullBits = [];
    for (let i = 0; i < finalCw.length; i++) {
      for (let j = 7; j >= 0; j--) fullBits.push((finalCw[i] >>> j) & 1);
    }

    // Матрица QR
    const sz = spec.size;
    const grid = Array.from({ length: sz }, () => new Uint8Array(sz));
    const isFunc = Array.from({ length: sz }, () => new Uint8Array(sz));
    const setFunc = (col, row, dark) => {
      grid[row][col] = dark ? 1 : 0;
      isFunc[row][col] = 1;
    };

    const drawFinder = (left, top) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = top + dr;
          const c = left + dc;
          if (r < 0 || r >= sz || c < 0 || c >= sz) continue;
          const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const dark =
            inBox &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setFunc(c, r, dark);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(sz - 7, 0);
    drawFinder(0, sz - 7);

    for (let i = 8; i < sz - 8; i++) {
      if (!isFunc[6][i]) setFunc(i, 6, i % 2 === 0);
      if (!isFunc[i][6]) setFunc(6, i, i % 2 === 0);
    }

    for (const ar of spec.align) {
      for (const ac of spec.align) {
        if ((ar === 6 && ac === 6) || (ar === 6 && ac === sz - 7) || (ar === sz - 7 && ac === 6)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            setFunc(ac + dc, ar + dr, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
          }
        }
      }
    }

    // Тёмный модуль и резерв ячеек формата
    setFunc(8, sz - 8, true);
    for (let i = 0; i <= 8; i++) {
      isFunc[i][8] = 1;
      isFunc[8][i] = 1;
    }
    for (let i = 0; i < 8; i++) isFunc[8][sz - 1 - i] = 1;
    for (let i = 8; i < 15; i++) isFunc[sz - 15 + i][8] = 1;

    // Укладка бит зигзагом справа налево
    let bitIdx = 0;
    let upward = true;
    for (let right = sz - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < sz; step++) {
        const r = upward ? sz - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = right - dx;
          if (!isFunc[r][c]) {
            grid[r][c] = bitIdx < fullBits.length ? fullBits[bitIdx++] : 0;
          }
        }
      }
      upward = !upward;
    }

    // Применяем маску 0: (row + col) % 2 === 0
    const mask = 0;
    for (let r = 0; r < sz; r++) {
      for (let c = 0; c < sz; c++) {
        if (!isFunc[r][c] && (r + c) % 2 === 0) {
          grid[r][c] ^= 1;
        }
      }
    }

    // Записываем 15 бит информации о формате (Level L = 01, Mask 0 -> BCH 0x537 XOR 0x5412)
    const data5 = (1 << 3) | mask;
    let rem = data5 << 10;
    for (let i = 14; i >= 10; i--) {
      if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
    }
    const fmtBits = ((data5 << 10) | rem) ^ 0x5412;
    const getBit = (val, idx) => ((val >>> idx) & 1) !== 0;

    for (let i = 0; i <= 5; i++) setFunc(8, i, getBit(fmtBits, i));
    setFunc(8, 7, getBit(fmtBits, 6));
    setFunc(8, 8, getBit(fmtBits, 7));
    setFunc(7, 8, getBit(fmtBits, 8));
    for (let i = 9; i < 15; i++) setFunc(14 - i, 8, getBit(fmtBits, i));
    for (let i = 0; i < 8; i++) setFunc(sz - 1 - i, 8, getBit(fmtBits, i));
    for (let i = 8; i < 15; i++) setFunc(8, sz - 15 + i, getBit(fmtBits, i));

    // По стандарту ISO/IEC 18004 обязательна чистая белая quiet-zone шириной минимум 4 модуля со всех сторон!
    const pad = 4;
    const vb = sz + pad * 2;
    let d = "";
    for (let r = 0; r < sz; r++) {
      for (let c = 0; c < sz; c++) {
        if (grid[r][c]) {
          d += "M" + (c + pad) + "," + (r + pad) + "h1v1h-1z";
        }
      }
    }
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
      vb +
      " " +
      vb +
      '" shape-rendering="crispEdges">' +
      '<rect width="100%" height="100%" fill="#ffffff"/>' +
      '<path d="' +
      d +
      '" fill="#000000"/>' +
      "</svg>"
    );
  }

  // ==================== АВТОНОМНЫЙ ВХОД И QR-КОДЫ БЕЗ TELEGRAM-БОТОВ И БЕЗ ПАРОЛЕЙ ====================
  function stopQrPolling() {
    if (qrPollTimer) {
      clearInterval(qrPollTimer);
      qrPollTimer = null;
    }
    activeQrNonce = "";
  }

  async function startQrLoginSession(pairDeviceMode) {
    stopQrPolling();
    const qrBox = document.getElementById("qrCodeContainer");
    const refreshBtn = document.getElementById("qrRefreshBtn");
    const waitText = document.getElementById("qrWaitStatusText");
    const captionEl = document.getElementById("qrSectionCaption");
    const msgEl = document.getElementById("authStatusMsg");

    msgEl.textContent = "";
    refreshBtn.hidden = true;
    qrBox.innerHTML = '<div class="qr-loading-placeholder">Генерируем QR-код…</div>';

    if (pairDeviceMode && currentUser) {
      captionEl.textContent =
        "Отсканируйте этот QR-код камерой телефона, чтобы сразу войти на телефоне как " +
        currentUser.name +
        (currentUser.isAdmin ? " (Админ):" : ":");
      waitText.textContent = "Одноразовый QR активен 5 минут";
    } else {
      captionEl.textContent = "Или отсканируйте QR-код камерой телефона для быстрого входа:";
      waitText.textContent = "Ожидаем сканирования QR-кода…";
    }

    try {
      let data = null;
      if (getCloudUrl()) {
        data = await cloudCall("qr_start", {});
      } else {
        const resp = await fetch("/api/auth/qr-start", {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({ mode: pairDeviceMode && currentUser ? "pair_device" : "login" })
        });
        data = await resp.json();
      }
      if (!data.ok) {
        msgEl.textContent = data.error || "Не удалось создать QR-код.";
        return;
      }

      activeQrNonce = data.nonce;
      qrBox.innerHTML = buildQrCodeSvg(data.deepLink || data.qrUrl);

      if (!(pairDeviceMode && currentUser)) {
        qrPollTimer = setInterval(async () => {
          if (!activeQrNonce) return;
          try {
            let pd = null;
            if (getCloudUrl()) {
              pd = await cloudCall("qr_poll", { nonce: activeQrNonce });
            } else {
              const pr = await fetch("/api/auth/qr-poll?nonce=" + encodeURIComponent(activeQrNonce));
              pd = await pr.json();
            }
            if (pd.status === "authenticated" && pd.token && pd.user) {
              stopQrPolling();
              setAuthenticatedSession(pd.token, pd.user);
              document.getElementById("authModalBackdrop").hidden = true;
              showToast(
                pd.user.isAdmin
                  ? "👑 Вы вошли как Администратор (" + pd.user.name + ")"
                  : "Сайт запомнил вас, " + pd.user.name + "!"
              );
            } else if (pd.status === "expired") {
              stopQrPolling();
              waitText.textContent = "QR-код устарел — нажмите «Обновить QR-код»";
              refreshBtn.hidden = false;
            }
          } catch (err) {}
        }, 1800);
      }
    } catch (err) {
      qrBox.innerHTML = buildQrCodeSvg(location.origin || "http://localhost:8080");
      waitText.textContent = "Локальный QR-код сайта";
    }
  }

  function openAuthModal(pairDeviceMode) {
    pendingScannedQrNonce = "";
    document.getElementById("authStatusMsg").textContent = "";
    document.getElementById("qrPhoneConfirmView").hidden = true;
    document.getElementById("guestAndQrLoginView").hidden = false;

    const formEl = document.getElementById("quickRememberForm");
    const heading = document.getElementById("authModalHeading");
    if (pairDeviceMode && currentUser) {
      heading.textContent = "📱 QR на телефон";
      formEl.hidden = true;
      startQrLoginSession(true);
    } else {
      heading.textContent = "✈️ Telegram";
      formEl.hidden = true;
      if (getCloudUrl() || serverReachable) {
        startQrLoginSession(false);
      } else {
        document.getElementById("qrCodeContainer").innerHTML = buildQrCodeSvg(location.href);
      }
    }

    document.getElementById("authModalBackdrop").hidden = false;
  }

  async function openScannedQrConfirmModal(nonce) {
    stopQrPolling();
    pendingScannedQrNonce = nonce;
    document.getElementById("authStatusMsg").textContent = "";
    document.getElementById("guestAndQrLoginView").hidden = true;
    document.getElementById("qrPhoneConfirmView").hidden = false;
    document.getElementById("authModalHeading").textContent = "📱 Подтверждение по QR";

    const fieldsBox = document.getElementById("qrPhoneGuestFields");
    const descEl = document.getElementById("qrPhoneConfirmDesc");
    if (currentUser) {
      fieldsBox.hidden = true;
      descEl.textContent =
        "Войти на втором устройстве как " +
        currentUser.name +
        (currentUser.telegram ? " (@" + currentUser.telegram + ")" : "") +
        "?";
    } else {
      fieldsBox.hidden = false;
      descEl.textContent = "Укажите имя и @telegram один раз (если это QR владельца — просто нажмите «Подтвердить вход»):";
    }
    document.getElementById("authModalBackdrop").hidden = false;
  }

  // ==================== КОНСТРУКТОР АКЦИЙ С ВЫБОРОМ ПОЛУЧАТЕЛЕЙ ====================
  async function openPromosModal() {
    if (!isAdmin()) return;
    const catSel = document.getElementById("promoTargetCatSelect");
    catSel.innerHTML = catalogData.categories
      .map((c) => '<option value="' + escapeHtml(c.id) + '">' + escapeHtml(c.name) + "</option>")
      .join("");

    const checklist = document.getElementById("promoProductsChecklist");
    checklist.innerHTML = catalogData.products
      .map(
        (p) =>
          '<label class="filter-check">' +
          '<input type="checkbox" value="' +
          p.id +
          '" class="promo-prod-chk" /> ' +
          escapeHtml(p.name) +
          "</label>"
      )
      .join("");

    // Подгружаем список зарегистрированных клиентов для быстрого клика по их @telegram
    const chipsBox = document.getElementById("promoQuickUsersChips");
    chipsBox.innerHTML = "";
    if (serverReachable) {
      try {
        const resp = await fetch("/api/admin/users", { headers: authHeaders() });
        const d = await resp.json();
        if (d.ok && Array.isArray(d.users) && d.users.length > 0) {
          chipsBox.innerHTML = d.users
            .map(
              (u) =>
                '<button type="button" class="preset-chip" data-add-promo-tg="@' +
                escapeHtml(u.telegram) +
                '">+ @' +
                escapeHtml(u.telegram) +
                " (" +
                escapeHtml(u.name) +
                ")</button>"
            )
            .join("");
          chipsBox.querySelectorAll("[data-add-promo-tg]").forEach((chip) => {
            chip.addEventListener("click", () => {
              const tg = chip.getAttribute("data-add-promo-tg");
              const inp = document.getElementById("promoAllowedTgInput");
              const parts = inp.value
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean);
              if (!parts.some((p) => p.toLowerCase() === tg.toLowerCase())) {
                parts.push(tg);
                inp.value = parts.join(", ");
              }
            });
          });
        }
      } catch (e) {}
    }

    renderPromosAdminList();
    document.getElementById("promosModalBackdrop").hidden = false;
  }

  function renderPromosAdminList() {
    const box = document.getElementById("promosAdminList");
    const promos = catalogData.promotions || [];
    if (promos.length === 0) {
      box.innerHTML =
        "<div style='padding:14px; background:var(--surface-warm); border-radius:12px; font-size:13px; color:var(--text-muted);'>" +
        "Акций и промокодов пока нет — витрина чистая. Создайте акцию ниже, когда понадобится." +
        "</div>";
      return;
    }

    box.innerHTML = promos
      .map((pr) => {
        const whoBadge =
          pr.audience === "selected_users"
            ? '<span class="badge badge-stock">🎯 Лично: ' +
              escapeHtml((pr.allowedTelegrams || []).join(", ")) +
              "</span>"
            : '<span class="badge badge-cat">🌐 Для всех</span>';

        return (
          '<div class="promo-admin-item">' +
          "<div>" +
          "<strong>" +
          escapeHtml(pr.title) +
          "</strong> " +
          whoBadge +
          " " +
          (pr.trigger === "promocode"
            ? '<span class="badge badge-sale">Код: ' + escapeHtml(pr.code) + "</span>"
            : "") +
          '<div style="font-size:12.5px; color:var(--text-muted); margin-top:3px;">' +
          escapeHtml(pr.description || describePromoRule(pr)) +
          "</div>" +
          "</div>" +
          '<div style="display:flex; align-items:center; gap:10px; flex-shrink:0;">' +
          '<label class="filter-check">' +
          '<input type="checkbox" ' +
          (pr.active ? "checked" : "") +
          ' data-toggle-promo="' +
          escapeHtml(pr.id) +
          '" /> Вкл' +
          "</label>" +
          '<button type="button" class="link-btn danger" data-del-promo="' +
          escapeHtml(pr.id) +
          '">Удалить</button>' +
          "</div>" +
          "</div>"
        );
      })
      .join("");

    box.querySelectorAll("[data-toggle-promo]").forEach((chk) => {
      chk.addEventListener("change", () => {
        const pid = chk.getAttribute("data-toggle-promo");
        const pr = catalogData.promotions.find((x) => x.id === pid);
        if (!pr) return;
        pr.active = chk.checked;
        persistCatalog(pr.active ? "Акция включена" : "Акция выключена");
        renderPromosStrip();
        updateCartUI();
      });
    });

    box.querySelectorAll("[data-del-promo]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = btn.getAttribute("data-del-promo");
        catalogData.promotions = catalogData.promotions.filter((x) => x.id !== pid);
        persistCatalog("Акция удалена");
        renderPromosAdminList();
        renderPromosStrip();
        updateCartUI();
      });
    });
  }

  function readAndResizeImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => {
        const img = new Image();
        img.onerror = reject;
        img.onload = () => {
          const maxDim = 900;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width > height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          canvas.getContext("2d").drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL("image/jpeg", 0.84));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  let toastTimer = null;
  function showToast(text) {
    const el = document.getElementById("toast");
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 3000);
  }

  // ==================== ОБРАБОТЧИКИ СОБЫТИЙ ====================
  function initEvents() {
    document.getElementById("openAuthBtn").addEventListener("click", () => openAuthModal(false));
    document.getElementById("openQrSetupFromPanelBtn").addEventListener("click", () => openAuthModal(true));
    document.getElementById("closeAuthModalBtn").addEventListener("click", () => {
      stopQrPolling();
      document.getElementById("authModalBackdrop").hidden = true;
    });
    document.getElementById("authModalBackdrop").addEventListener("click", (e) => {
      if (e.target === document.getElementById("authModalBackdrop")) {
        stopQrPolling();
        document.getElementById("authModalBackdrop").hidden = true;
      }
    });
    document.getElementById("qrRefreshBtn").addEventListener("click", () => startQrLoginSession());
    document.getElementById("logoutBtn").addEventListener("click", logoutSession);

    document.getElementById("loginFromCommentBtn").addEventListener("click", () => {
      document.getElementById("commentsModalBackdrop").hidden = true;
      openAuthModal(false);
    });

    // Мгновенное запоминание покупателя на сайте без паролей и без ботов
    document.getElementById("quickRememberForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = document.getElementById("quickNameInput").value.trim();
      const telegram = document.getElementById("quickTgInput").value.trim();
      const msg = document.getElementById("authStatusMsg");
      msg.textContent = "";

      if (!serverReachable) {
        const cleanTg = telegram.replace(/^@/, "");
        if (cleanTg.toLowerCase() === String(primaryAdminTelegram).toLowerCase() || cleanTg.toLowerCase() === "nikon52") {
          msg.textContent = "Для входа владельца на GitHub Pages откройте спойлер «Вход владельца» ниже.";
          return;
        }
        const guestObj = { name, telegram: cleanTg, isAdmin: false, personalDiscountPercent: 0 };
        localStorage.setItem(STATIC_GUEST_KEY, JSON.stringify(guestObj));
        currentUser = guestObj;
        prefillCheckoutFromUser(guestObj);
        renderAll();
        document.getElementById("authModalBackdrop").hidden = true;
        showToast("Сайт запомнил вас, " + name + "!");
        return;
      }

      try {
        const resp = await fetch("/api/auth/guest", {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({ name, telegram })
        });
        const data = await resp.json();
        if (!data.ok) {
          msg.textContent = data.error || "Не удалось сохранить профиль";
          return;
        }
        stopQrPolling();
        setAuthenticatedSession(data.token, data.user);
        document.getElementById("authModalBackdrop").hidden = true;
        showToast(
          data.user.isAdmin
            ? "👑 Вы вошли как Администратор (" + data.user.name + ")"
            : "Сайт запомнил вас, " + data.user.name + "!"
        );
      } catch (err) {
        msg.textContent = "Сервер недоступен.";
      }
    });

    // Подтверждение входа по отсканированному QR-коду на телефоне
    document.getElementById("confirmQrOnPhoneBtn").addEventListener("click", async () => {
      if (!pendingScannedQrNonce) return;
      const msg = document.getElementById("authStatusMsg");
      msg.textContent = "";
      const name = document.getElementById("qrPhoneNameInput").value.trim();
      const telegram = document.getElementById("qrPhoneTgInput").value.trim();

      try {
        const resp = await fetch("/api/auth/qr-confirm", {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({ nonce: pendingScannedQrNonce, name, telegram })
        });
        const data = await resp.json();
        if (!data.ok) {
          msg.textContent = data.error || "Не удалось подтвердить QR-код";
          return;
        }
        pendingScannedQrNonce = "";
        setAuthenticatedSession(data.token, data.user);
        document.getElementById("authModalBackdrop").hidden = true;
        showToast("✓ Вход подтверждён — сайт запомнил вас!");
      } catch (err) {
        msg.textContent = "Сервер недоступен.";
      }
    });

    // Права администратора жестко привязаны только к одному аккаунту владельца (@HuKoH52 / ID 1103274228)

    // Настройки текстов и условий сайта
    document.getElementById("openStoreSettingsBtn").addEventListener("click", openStoreSettingsModal);
    document.getElementById("openSettingsFromPanelBtn").addEventListener("click", openStoreSettingsModal);
    document.getElementById("heroEditWeightsBtn").addEventListener("click", openStoreSettingsModal);
    document.getElementById("closeStoreSettingsBtn").addEventListener("click", () => {
      document.getElementById("storeSettingsBackdrop").hidden = true;
    });
    document.getElementById("addHighlightRowBtn").addEventListener("click", () => {
      appendHighlightEditorRow("", "");
    });

    document.getElementById("storeSettingsForm").addEventListener("submit", (e) => {
      e.preventDefault();
      if (!isAdmin()) return;
      const s = catalogData.store;
      s.name = document.getElementById("setStoreName").value.trim() || "Прилавок Леи";
      s.tagline = document.getElementById("setStoreTagline").value.trim();
      s.heroKicker = document.getElementById("setHeroKicker").value.trim();
      s.motto = document.getElementById("setStoreMotto").value.trim();
      s.pickupDay = document.getElementById("setPickupDay").value.trim();
      s.pickupHours = document.getElementById("setPickupHours").value.trim();
      s.minDaysAdvance = Math.max(0, parseInt(document.getElementById("setMinDays").value, 10) || 0);
      s.pickupAddress = document.getElementById("setPickupAddress").value.trim();
      s.pickupCardTitle = document.getElementById("setPickupCardTitle").value.trim() || "🏠 Самовывоз";
      s.courierCardTitle = document.getElementById("setCourierCardTitle").value.trim() || "🚕 Свой курьер";
      s.timeWindows = document
        .getElementById("setTimeWindows")
        .value.split(",")
        .map((w) => w.trim())
        .filter(Boolean);
      s.courierNote = document.getElementById("setCourierNote").value.trim();
      s.showAnnouncementBar = document.getElementById("setShowAnnouncementBar").checked;
      s.announcementTitle = document.getElementById("setAnnouncementTitle").value.trim();
      s.rulesNote = document.getElementById("setRulesNote").value.trim();
      s.agreementText = document.getElementById("setAgreementText").value.trim();
      s.paymentCheckoutNote = document.getElementById("setPaymentCheckoutNote").value.trim();
      s.yoomoneyReceiver = document.getElementById("setYoomoneyReceiver").value.trim();
      s.enableDirectYoomoney = document.getElementById("setEnableYoomoney").checked;
      s.footerAbout = document.getElementById("setFooterAbout").value.trim();
      s.sbpPhone = document.getElementById("setSbpPhone").value.trim();
      s.sbpBank = document.getElementById("setSbpBank").value.trim();
      s.sbpRecipient = document.getElementById("setSbpRecipient").value.trim();

      const hlRows = Array.from(document.querySelectorAll("#highlightsEditorList .hl-edit-row"));
      s.highlights = hlRows
        .map((r) => ({
          label: r.querySelector(".hl-label-inp").value.trim(),
          value: r.querySelector(".hl-val-inp").value.trim()
        }))
        .filter((x) => x.label || x.value);

      document.getElementById("storeSettingsBackdrop").hidden = true;
      renderStoreTexts();
      updateCartUI();
      persistCatalog("Настройки текстов и условий сохранены!");
    });

    // Рекламные плашки
    document.getElementById("openAdsAdminBtn").addEventListener("click", openAdsAdminModal);
    document.getElementById("openAdsFromPanelBtn").addEventListener("click", openAdsAdminModal);
    document.getElementById("closeAdsAdminBtn").addEventListener("click", () => {
      document.getElementById("adsAdminBackdrop").hidden = true;
    });
    const adDropzone = document.getElementById("adPhotoDropzone");
    const adFileInp = document.getElementById("adImageFile");
    adDropzone.addEventListener("click", () => adFileInp.click());
    adFileInp.addEventListener("change", async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        adDroppedDataUrl = await readAndResizeImage(f);
        const img = document.getElementById("adPhotoPreview");
        img.src = adDroppedDataUrl;
        img.hidden = false;
        document.getElementById("adPhotoPrompt").hidden = true;
      } catch (err) {
        showToast("Не удалось прочитать фото");
      }
    });
    document.getElementById("adForm").addEventListener("submit", (e) => {
      e.preventDefault();
      if (!isAdmin()) return;
      const title = document.getElementById("adTitleInput").value.trim();
      if (!title) return;
      catalogData.ads.unshift({
        id: "ad_" + Date.now(),
        title,
        text: document.getElementById("adTextInput").value.trim(),
        link: document.getElementById("adLinkInput").value.trim(),
        label: document.getElementById("adLabelInput").value.trim() || "Реклама",
        image: adDroppedDataUrl,
        active: true
      });
      persistCatalog("Рекламная плашка добавлена");
      resetAdForm();
      renderAdsAdminList();
      renderAdsStrip();
    });

    // Клиенты и персональные скидки
    document.getElementById("openUsersAdminBtn").addEventListener("click", openUsersAdminModal);
    document.getElementById("openUsersFromPanelBtn").addEventListener("click", openUsersAdminModal);
    document.getElementById("closeUsersAdminBtn").addEventListener("click", () => {
      document.getElementById("usersAdminBackdrop").hidden = true;
    });

    document.getElementById("assignUserDiscountForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!isAdmin()) return;
      const telegram = document.getElementById("targetUserTgInput").value.trim();
      const discountPercent = Number(document.getElementById("targetUserDiscInput").value) || 0;
      const note = document.getElementById("targetUserNoteInput").value.trim();
      const makeAdmin = document.getElementById("targetUserAdminCheck").checked;

      try {
        let data = null;
        if (getCloudUrl()) {
          data = await cloudCall("admin_user_discount", { telegram, discountPercent, note });
        } else {
          const resp = await fetch("/api/admin/user-discount", {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({ telegram, discountPercent, note, makeAdmin })
          });
          data = await resp.json();
        }
        if (data.ok) {
          document.getElementById("targetUserTgInput").value = "";
          document.getElementById("targetUserNoteInput").value = "";
          document.getElementById("targetUserAdminCheck").checked = false;
          await refreshUsersAdminList();
          showToast("Сохранено для " + telegram);
        }
      } catch (err) {}
    });

    // Заказы
    document.getElementById("openOrdersAdminBtn").addEventListener("click", openOrdersAdminModal);
    document.getElementById("closeOrdersAdminBtn").addEventListener("click", () => {
      document.getElementById("ordersAdminBackdrop").hidden = true;
    });

    // Редактор меню
    document.getElementById("toggleEditorBtn").addEventListener("click", () => {
      if (!isAdmin()) return;
      editorMode = !editorMode;
      document.getElementById("editorPanel").hidden = !editorMode;
      if (!editorMode && (activeCategory === "missing_weight" || activeCategory === "hidden_items")) {
        activeCategory = "all";
      }
      renderAuthHeader();
      renderCategoryTabs();
      renderCatalog();
    });

    document.getElementById("searchInput").addEventListener("input", (e) => {
      searchQuery = e.target.value.trim();
      renderCatalog();
    });
    document.getElementById("onlyAvailableCheck").addEventListener("change", (e) => {
      onlyAvailable = e.target.checked;
      renderCatalog();
    });
    document.getElementById("onlyDiscountCheck").addEventListener("change", (e) => {
      onlyDiscount = e.target.checked;
      renderCatalog();
    });

    // Корзина
    const cartBackdrop = document.getElementById("cartBackdrop");
    const openCart = () => {
      updateCartUI();
      if (cartBackdrop.hidden) markFormOpened("cart");
      cartBackdrop.hidden = false;
    };
    document.getElementById("openCartBtn").addEventListener("click", openCart);
    document.getElementById("mobileCartBar").addEventListener("click", openCart);
    document.getElementById("closeCartBtn").addEventListener("click", () => {
      cartBackdrop.hidden = true;
    });
    cartBackdrop.addEventListener("click", (e) => {
      if (e.target === cartBackdrop) cartBackdrop.hidden = true;
    });

    document.getElementById("applyPromoCodeBtn").addEventListener("click", () => {
      applyStorePromoCode(document.getElementById("promoCodeInput").value);
    });

    // Ввод промокода прямо над витриной блюд (чтобы сразу загорелись плашки скидок на карточках)
    const catPromoPop = document.getElementById("catalogPromoPop");
    document.getElementById("toggleCatalogPromoBtn").addEventListener("click", () => {
      catPromoPop.hidden = !catPromoPop.hidden;
      if (!catPromoPop.hidden) document.getElementById("catalogPromoInput").focus();
    });
    document.getElementById("applyCatalogPromoBtn").addEventListener("click", () => {
      applyStorePromoCode(document.getElementById("catalogPromoInput").value);
    });
    document.getElementById("catalogPromoInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        applyStorePromoCode(document.getElementById("catalogPromoInput").value);
      }
    });
    document.getElementById("clearCatalogPromoBtn").addEventListener("click", () => {
      applyStorePromoCode("");
      catPromoPop.hidden = true;
    });

    const cardPickup = document.getElementById("cardPickup");
    const cardCourier = document.getElementById("cardCourier");
    const courierWarn = document.getElementById("courierWarning");
    cardPickup.addEventListener("click", () => {
      deliveryMethod = "pickup";
      cardPickup.classList.add("selected");
      cardCourier.classList.remove("selected");
      courierWarn.hidden = true;
    });
    cardCourier.addEventListener("click", () => {
      deliveryMethod = "courier";
      cardCourier.classList.add("selected");
      cardPickup.classList.remove("selected");
      courierWarn.hidden = !catalogData.store.courierNote;
    });

    // Закрытие визитки блюда
    document.getElementById("closeDishDetailBtn").addEventListener("click", () => {
      document.getElementById("dishDetailBackdrop").hidden = true;
      activeVisitkaProductId = null;
    });
    document.getElementById("dishDetailBackdrop").addEventListener("click", (e) => {
      if (e.target === document.getElementById("dishDetailBackdrop")) {
        document.getElementById("dishDetailBackdrop").hidden = true;
        activeVisitkaProductId = null;
      }
    });

    // Комментарии
    document.getElementById("closeCommentsModalBtn").addEventListener("click", () => {
      document.getElementById("commentsModalBackdrop").hidden = true;
    });

    document.querySelectorAll("#commentStarPicker .star-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedCommentRating = Number(btn.getAttribute("data-star")) || 5;
        document.querySelectorAll("#commentStarPicker .star-btn").forEach((b) => {
          b.classList.toggle("active", Number(b.getAttribute("data-star")) <= selectedCommentRating);
        });
      });
    });

    document.getElementById("addCommentForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!currentUser) {
        openAuthModal(false);
        return;
      }
      const productId = Number(document.getElementById("commentProductId").value);
      const text = document.getElementById("commentTextInput").value.trim();
      if (!text || !productId) return;

      try {
        let data = null;
        if (getCloudUrl()) {
          data = await cloudCall("add_comment", {
            productId,
            rating: selectedCommentRating,
            text,
            ...botGuardFields(document.getElementById("addCommentForm"), "comment")
          });
        } else {
          const resp = await fetch("/api/comments", {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({
              productId,
              rating: selectedCommentRating,
              text,
              ...botGuardFields(document.getElementById("addCommentForm"), "comment")
            })
          });
          data = await resp.json();
        }
        if (!data.ok) {
          showToast(data.error || "Не удалось отправить отзыв");
          return;
        }
        commentsList.unshift(data.comment);
        document.getElementById("commentTextInput").value = "";
        renderDishCommentsList(productId);
        renderSushiBelt();
        renderCatalog();
        showToast("Ваш комментарий опубликован!");
      } catch (err) {
        showToast("Ошибка соединения с сервером");
      }
    });

    // Быстрое добавление и редактирование блюда
    const baseInp = document.getElementById("editProdBasePrice");
    const pctInp = document.getElementById("editProdDiscountPct");
    const finalInp = document.getElementById("editProdPrice");

    function recalcModalDiscount() {
      const base = Math.max(0, Number(baseInp.value) || 0);
      const pct = Math.min(95, Math.max(0, Number(pctInp.value) || 0));
      if (base > 0) finalInp.value = Math.round((base * (100 - pct)) / 100);
    }
    baseInp.addEventListener("input", recalcModalDiscount);
    pctInp.addEventListener("input", recalcModalDiscount);

    document.querySelectorAll("#modalDiscountChips [data-disc-pct]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const pct = Number(chip.getAttribute("data-disc-pct")) || 0;
        if (!Number(baseInp.value) && Number(finalInp.value)) baseInp.value = finalInp.value;
        pctInp.value = pct;
        if (pct === 0 && Number(baseInp.value)) {
          finalInp.value = baseInp.value;
          baseInp.value = "";
        } else {
          recalcModalDiscount();
        }
      });
    });

    document.querySelectorAll("#modalQuickWeightChips [data-modal-weight]").forEach((chip) => {
      chip.addEventListener("click", () => {
        document.getElementById("editProdWeight").value = chip.getAttribute("data-modal-weight");
      });
    });

    const dropzone = document.getElementById("modalPhotoDropzone");
    const modalFileInp = document.getElementById("editProdImageFile");
    dropzone.addEventListener("click", () => modalFileInp.click());
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("dragover");
    });
    dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
    dropzone.addEventListener("drop", async (e) => {
      e.preventDefault();
      dropzone.classList.remove("dragover");
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      try {
        modalDroppedDataUrl = await readAndResizeImage(f);
        setModalPhotoPreview(modalDroppedDataUrl);
      } catch (err) {
        showToast("Не удалось прочитать фото");
      }
    });

    modalFileInp.addEventListener("change", async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        modalDroppedDataUrl = await readAndResizeImage(f);
        setModalPhotoPreview(modalDroppedDataUrl);
      } catch (err) {
        showToast("Не удалось прочитать фото");
      }
    });

    document.getElementById("quickPhotoInput").addEventListener("change", async (e) => {
      if (!isAdmin()) return;
      const file = e.target.files && e.target.files[0];
      if (!file || !quickPhotoTargetId) return;
      try {
        const dataUrl = await readAndResizeImage(file);
        const prod = catalogData.products.find((p) => p.id === quickPhotoTargetId);
        if (prod) {
          prod.image = dataUrl;
          persistCatalog("Фото обновлено для «" + prod.name + "»");
          renderCatalog();
        }
      } catch (err) {
        showToast("Не удалось прочитать изображение");
      }
    });

    document.getElementById("quickAddDishTopBtn").addEventListener("click", () => openProductModal(null));
    document.getElementById("addProductBtn").addEventListener("click", () => openProductModal(null));
    document.getElementById("cancelProductModalBtn").addEventListener("click", () => {
      document.getElementById("productModalBackdrop").hidden = true;
    });

    document.getElementById("productForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!isAdmin()) return;

      const idRaw = document.getElementById("editProdId").value;
      const name = document.getElementById("editProdName").value.trim();
      const categoryId = document.getElementById("editProdCategory").value;
      const weight = document.getElementById("editProdWeight").value.trim();
      const price = Math.max(0, Number(finalInp.value) || 0);
      const baseVal = Number(baseInp.value) || 0;
      const oldPrice = baseVal > price ? baseVal : null;
      const stockRaw = document.getElementById("editProdStockLimit").value.trim();
      const stockLimit = stockRaw === "" ? null : Math.max(0, parseInt(stockRaw, 10) || 0);
      const maxRaw = document.getElementById("editProdMaxPerOrder").value.trim();
      const maxPerOrder = maxRaw === "" ? null : Math.max(1, parseInt(maxRaw, 10) || 1);
      const description = document.getElementById("editProdDesc").value.trim();
      const imageUrl = document.getElementById("editProdImageUrl").value.trim();
      const available = document.getElementById("editProdAvailable").checked;
      const hidden = document.getElementById("editProdHidden").checked;

      const finalImage = modalDroppedDataUrl || imageUrl;

      if (idRaw) {
        const prod = catalogData.products.find((p) => p.id === Number(idRaw));
        if (prod) {
          prod.name = name;
          prod.categoryId = categoryId;
          prod.weight = weight;
          prod.price = price;
          prod.oldPrice = oldPrice;
          prod.stockLimit = stockLimit;
          prod.maxPerOrder = maxPerOrder;
          prod.description = description;
          if (modalDroppedDataUrl || imageUrl) prod.image = finalImage;
          prod.available = available;
          prod.hidden = hidden;
          persistCatalog("Сохранено: " + name);
        }
      } else {
        catalogData.products.unshift({
          id: Date.now(),
          categoryId,
          name,
          price,
          oldPrice,
          weight,
          stockLimit,
          maxPerOrder,
          description,
          available,
          hidden,
          image: finalImage || ""
        });
        persistCatalog("Добавлено новое блюдо: " + name);
      }

      document.getElementById("productModalBackdrop").hidden = true;
      renderCategoryTabs();
      renderCatalog();
      renderSushiBelt();
      updateCartUI();
    });

    // Конструктор акций и персонального таргетинга
    document.getElementById("openPromosManagerBtn").addEventListener("click", openPromosModal);
    document.getElementById("closePromosModalBtn").addEventListener("click", () => {
      document.getElementById("promosModalBackdrop").hidden = true;
    });

    document.getElementById("promoAudienceSelect").addEventListener("change", (e) => {
      const isPersonal = e.target.value === "selected_users";
      document.getElementById("promoRecipientsGroup").hidden = !isPersonal;
      document.getElementById("promoQuickUsersChips").hidden = !isPersonal;
    });

    document.getElementById("promoTriggerSelect").addEventListener("change", (e) => {
      document.getElementById("promoCodeFieldGroup").hidden = e.target.value !== "promocode";
    });
    document.getElementById("promoScopeSelect").addEventListener("change", (e) => {
      document.getElementById("promoTargetCatGroup").hidden = e.target.value !== "category";
      document.getElementById("promoTargetProdsGroup").hidden = e.target.value !== "products";
    });
    document.getElementById("promoRewardTypeSelect").addEventListener("change", (e) => {
      const t = e.target.value;
      const valGroup = document.getElementById("promoRewardValueGroup");
      const giftGroup = document.getElementById("promoGiftNameGroup");
      const lbl = document.getElementById("promoRewardValLabel");
      const inp = document.getElementById("promoRewardValInput");
      if (t === "gift") {
        valGroup.hidden = true;
        giftGroup.hidden = false;
      } else {
        valGroup.hidden = false;
        giftGroup.hidden = true;
        lbl.textContent = t === "fixed_rub" ? "Размер скидки (₽) *" : "Процент скидки (%) *";
        inp.value = t === "fixed_rub" ? "500" : "10";
      }
    });

    document.getElementById("promoForm").addEventListener("submit", (e) => {
      e.preventDefault();
      if (!isAdmin()) return;
      const title = document.getElementById("promoTitleInput").value.trim();
      const description = document.getElementById("promoDescInput").value.trim();
      const audience = document.getElementById("promoAudienceSelect").value;
      const allowedTelegrams = document
        .getElementById("promoAllowedTgInput")
        .value.split(",")
        .map((x) => x.trim().replace(/^@/, ""))
        .filter(Boolean);

      if (audience === "selected_users" && allowedTelegrams.length === 0) {
        showToast("Укажите хотя бы один @telegram получателя акции");
        return;
      }

      const trigger = document.getElementById("promoTriggerSelect").value;
      const code = document.getElementById("promoCodeCreateInput").value.trim().toUpperCase();
      const minOrderSum = Math.max(0, Number(document.getElementById("promoMinSumInput").value) || 0);
      const scope = document.getElementById("promoScopeSelect").value;
      const targetCategoryId = document.getElementById("promoTargetCatSelect").value;
      const targetProductIds = Array.from(document.querySelectorAll(".promo-prod-chk:checked")).map(
        (c) => Number(c.value)
      );
      const rewardType = document.getElementById("promoRewardTypeSelect").value;
      const val = Math.max(0, Number(document.getElementById("promoRewardValInput").value) || 0);
      const giftName = document.getElementById("promoGiftNameInput").value.trim();

      catalogData.promotions.unshift({
        id: "promo_" + Date.now(),
        title,
        description,
        audience,
        allowedTelegrams: audience === "selected_users" ? allowedTelegrams : [],
        trigger,
        code: trigger === "promocode" ? code : "",
        scope,
        targetCategoryId: scope === "category" ? targetCategoryId : "",
        targetProductIds: scope === "products" ? targetProductIds : [],
        minOrderSum,
        rewardType,
        discountAmount: rewardType === "fixed_rub" ? val : 0,
        discountPercent: rewardType === "percent" ? Math.min(95, val) : 0,
        giftName: rewardType === "gift" ? giftName : "",
        active: true
      });

      document.getElementById("promoTitleInput").value = "";
      document.getElementById("promoDescInput").value = "";
      document.getElementById("promoAllowedTgInput").value = "";
      persistCatalog("Акция сохранена!");
      renderPromosAdminList();
      renderPromosStrip();
      updateCartUI();
    });

    document.getElementById("addCategoryBtn").addEventListener("click", () => {
      if (!isAdmin()) return;
      const name = prompt("Название новой категории (например, Выпечка или Десерты):");
      if (!name || !name.trim()) return;
      const clean = name.trim();
      catalogData.categories.push({
        id: "cat_" + Date.now(),
        name: clean,
        subtitle: "Домашние блюда категории «" + clean + "»",
        badge: clean,
        image: ""
      });
      persistCatalog("Добавлена категория «" + clean + "»");
      renderCategoryTabs();
      renderCatalog();
    });

    document.getElementById("exportCatalogBtn").addEventListener("click", () => {
      if (!isAdmin()) return;
      const content = buildCatalogJsFileContent();
      const blob = new Blob([content], { type: "application/javascript;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "catalog.js";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast("Скачан обновлённый catalog.js");
    });

    // Оформление заказа
    document.getElementById("checkoutForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const calc = calculateCartTotals();
      if (calc.activeLines.length === 0) return;

      const name = document.getElementById("customerName").value.trim();
      const phone = document.getElementById("customerPhone").value.trim();
      const tg = document.getElementById("customerTg").value.trim();
      const friday = document.getElementById("pickupFridaySelect").value;
      const windowTime = document.getElementById("pickupTimeWindow").value;
      const comment = document.getElementById("customerComment").value.trim();

      const lines = calc.activeLines.map(
        ({ prod, qty, lineSum }, idx) =>
          idx + 1 + ". " + prod.name + " — " + formatMultipliedWeight(prod.weight, qty) + " = " + formatMoney(lineSum)
      );
      for (const gift of calc.promoEval.gifts) {
        lines.push("🎁 Подарок по акции: " + gift + " = 0 ₽");
      }

      const stockSnapshot = calc.activeLines.map((l) => ({
        prod: l.prod,
        stockLimit: l.prod.stockLimit,
        available: l.prod.available
      }));
      let stockChanged = false;
      for (const { prod, qty } of calc.activeLines) {
        if (prod.stockLimit !== null && prod.stockLimit !== undefined && prod.stockLimit !== "") {
          prod.stockLimit = Math.max(0, Number(prod.stockLimit) - qty);
          if (prod.stockLimit === 0) prod.available = false;
          stockChanged = true;
        }
      }

      const orderId = String(Math.floor(10000 + Math.random() * 90000));
      const deliveryText =
        deliveryMethod === "pickup"
          ? "Самовывоз (" + catalogData.store.pickupAddress + ")"
          : "Курьер покупателя (к адресу: " + catalogData.store.pickupAddress + ")";

      const promoSummary =
        calc.promoEval.appliedList.length > 0
          ? "\n🎁 Скидки и акции: " +
            calc.promoEval.appliedList.map((a) => a.title + " (" + a.text + ")").join(", ")
          : "";

      const orderText =
        "🧾 Заказ #" +
        orderId +
        " — «" +
        catalogData.store.name +
        "»\n\n" +
        lines.join("\n") +
        promoSummary +
        "\n\n💳 Итого к оплате: " +
        formatMoney(calc.finalTotal) +
        "\n📅 Дата выдачи: " +
        friday +
        " (" +
        windowTime +
        ")\n🚚 Получение: " +
        deliveryText +
        "\n👤 Покупатель: " +
        name +
        "\n📞 Телефон: " +
        phone +
        (tg ? "\n✈️ Telegram: " + tg : "") +
        (comment ? "\n💬 Комментарий: " + comment : "");

      if (getCloudUrl() || serverReachable) {
        let orderOk = false;
        let orderErr = "";
        try {
          let d = {};
          if (getCloudUrl()) {
            d = await cloudCall("create_order", {
              orderId,
              customer: { name, phone, tg, friday, windowTime, deliveryMethod, comment },
              items: calc.activeLines.map((l) => ({ id: l.prod.id, name: l.prod.name, qty: l.qty, sum: l.lineSum })),
              total: calc.finalTotal,
              updatedCatalog: stockChanged ? catalogData : null,
              ...botGuardFields(document.getElementById("checkoutForm"), "cart")
            });
            orderOk = Boolean(d && d.ok);
          } else {
            const resp = await fetch("/api/orders", {
              method: "POST",
              headers: authHeaders(),
              body: JSON.stringify({
                orderId,
                customer: { name, phone, tg, friday, windowTime, deliveryMethod, comment },
                items: calc.activeLines.map((l) => ({ id: l.prod.id, name: l.prod.name, qty: l.qty, sum: l.lineSum })),
                total: calc.finalTotal,
                updatedCatalogContent: stockChanged ? buildCatalogJsFileContent() : null,
                ...botGuardFields(document.getElementById("checkoutForm"), "cart")
              })
            });
            d = await resp.json().catch(() => ({}));
            orderOk = resp.ok && d.ok !== false;
          }
          orderErr = d.error || "";
          if (orderOk && !currentUser && d.autoToken && d.autoUser) {
            setAuthenticatedSession(d.autoToken, d.autoUser);
          }
        } catch (err) {
          orderErr = "Нет связи с сервером";
        }
        if (!orderOk) {
          stockSnapshot.forEach((sn) => {
            sn.prod.stockLimit = sn.stockLimit;
            sn.prod.available = sn.available;
          });
          showToast(orderErr || "Не удалось оформить заказ, попробуйте ещё раз");
          return;
        }
      }

      document.getElementById("orderPreviewText").textContent = orderText;

      const payBtn = document.getElementById("payCardYoomoneyBtn");
      if (catalogData.store.enableDirectYoomoney !== false && catalogData.store.yoomoneyReceiver) {
        const labelEnc = encodeURIComponent("Оплата заказа [ID " + orderId + "]");
        const yooUrl =
          "https://yoomoney.ru/quickpay/confirm?receiver=" +
          encodeURIComponent(catalogData.store.yoomoneyReceiver) +
          "&quickpay-form=button&paymentType=AC&sum=" +
          Math.max(2, Math.round(calc.finalTotal)) +
          "&label=" +
          labelEnc;
        payBtn.href = yooUrl;
        payBtn.textContent = "💳 Оплатить картой онлайн (" + formatMoney(calc.finalTotal) + ")";
        payBtn.hidden = false;
      } else {
        payBtn.hidden = true;
      }

      // Реквизиты для перевода по СБП (показываются, только если админ указал телефон в настройках)
      const sbpBlock = document.getElementById("sbpPayBlock");
      const st = catalogData.store;
      if (st.sbpPhone) {
        document.getElementById("sbpPayDetails").innerHTML =
          "Сумма: <strong>" + formatMoney(calc.finalTotal) + "</strong>" +
          "<br/>Телефон: <strong>" + escapeHtml(st.sbpPhone) + "</strong>" +
          (st.sbpBank ? "<br/>Банк: <strong>" + escapeHtml(st.sbpBank) + "</strong>" : "") +
          (st.sbpRecipient ? "<br/>Получатель: <strong>" + escapeHtml(st.sbpRecipient) + "</strong>" : "") +
          "<br/>В комментарии к переводу укажите: <strong>Заказ #" + escapeHtml(orderId) + "</strong>";
        sbpBlock.hidden = false;
      } else {
        sbpBlock.hidden = true;
      }

      cart = {};
      saveCart();
      updateCartUI();
      renderCatalog();

      cartBackdrop.hidden = true;
      document.getElementById("orderDoneBackdrop").hidden = false;
    });

    document.getElementById("copySbpPhoneBtn").addEventListener("click", () => {
      const phone = catalogData.store.sbpPhone || "";
      if (phone && navigator.clipboard) {
        navigator.clipboard.writeText(phone).then(() => showToast("Номер скопирован"));
      }
    });

    document.getElementById("copyOrderTextBtn").addEventListener("click", () => {
      const txt = document.getElementById("orderPreviewText").textContent;
      if (navigator.clipboard) {
        navigator.clipboard.writeText(txt).then(() => showToast("Чек заказа скопирован!"));
      }
    });

    document.getElementById("closeOrderDoneBtn").addEventListener("click", () => {
      document.getElementById("orderDoneBackdrop").hidden = true;
    });
  }

  function renderAll() {
    renderStoreTexts();
    renderAuthHeader();
    renderSushiBelt();
    renderPromosStrip();
    renderAdsStrip();
    renderCategoryTabs();
    renderCatalog();
    updateCartUI();
  }

  initEvents();
  renderAll();
  initServerState();
})();
