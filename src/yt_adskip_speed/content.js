(() => {
  'use strict';

  const SPEED_STEPS = [
    0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2,
    2.5, 3, 4, 5, 6, 8, 10, 12, 14, 16
  ];
  const QUICK_PRESETS = [1, 1.5, 2, 4, 16];
  const MIN_SPEED = 0.25;
  const MAX_SPEED = 16;

  const DEFAULT_SETTINGS = {
    adSkipEnabled: true,
    speedBarEnabled: true,
    rememberSpeed: true,
    savedSpeed: 1,
    adsSkippedCount: 0
  };

  let settings = { ...DEFAULT_SETTINGS };
  let userSpeed = 1;

  // Trạng thái xử lý quảng cáo
  let isHandlingAd = false;
  let wasMutedBeforeAd = false;
  let lastAdCountedAt = 0;

  // Tham chiếu DOM
  let speedBarEl = null;
  let currentPlayerEl = null;
  let boundVideoEl = null;
  let internalRateUpdate = false;

  /* =========================================================
     1. QUẢN LÝ CÀI ĐẶT (chrome.storage.sync / local)
     ========================================================= */
  function applySettingsToRoot() {
    const root = document.documentElement;
    if (!root) return;
    root.classList.toggle('yt-adskip-enabled', Boolean(settings.adSkipEnabled));
    root.classList.toggle('yt-speedbar-hidden', !settings.speedBarEnabled);
    if (settings.adSkipEnabled) {
      delete root.dataset.ytAdskipDisabled;
    } else {
      root.dataset.ytAdskipDisabled = '1';
    }
  }

  function loadSettings() {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      chrome.storage.local.get(DEFAULT_SETTINGS, (res) => {
        settings = { ...DEFAULT_SETTINGS, ...res };
        if (settings.rememberSpeed && isValidSpeed(settings.savedSpeed)) {
          userSpeed = clampSpeed(settings.savedSpeed);
        } else {
          userSpeed = 1;
        }
        applySettingsToRoot();
        syncSpeedToVideo();
        updateSpeedBarUI();
      });

      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        for (const [key, { newValue }] of Object.entries(changes)) {
          settings[key] = newValue;
        }
        if (changes.savedSpeed && settings.rememberSpeed && isValidSpeed(changes.savedSpeed.newValue)) {
          userSpeed = clampSpeed(changes.savedSpeed.newValue);
          syncSpeedToVideo();
          updateSpeedBarUI();
        }
        applySettingsToRoot();
      });
    } else {
      applySettingsToRoot();
    }
  }

  function saveSetting(partial) {
    Object.assign(settings, partial);
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set(partial);
    }
  }

  /* =========================================================
     2. HÀM TIỆN ÍCH TỐC ĐỘ (0.25x -> 16x)
     ========================================================= */
  function isValidSpeed(v) {
    return typeof v === 'number' && Number.isFinite(v) && v >= MIN_SPEED && v <= MAX_SPEED;
  }

  function clampSpeed(v) {
    const rounded = Math.round(v * 100) / 100;
    return Math.min(MAX_SPEED, Math.max(MIN_SPEED, rounded));
  }

  function formatSpeed(v) {
    if (Number.isInteger(v)) return `${v}x`;
    const str = v.toFixed(2).replace(/0$/, '');
    return `${str}x`;
  }

  function findClosestStepIndex(speed) {
    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < SPEED_STEPS.length; i++) {
      const diff = Math.abs(SPEED_STEPS[i] - speed);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  function getNextStepSpeed(current, direction) {
    const eps = 0.001;
    if (direction > 0) {
      for (const s of SPEED_STEPS) {
        if (s > current + eps) return s;
      }
      return MAX_SPEED;
    } else {
      for (let i = SPEED_STEPS.length - 1; i >= 0; i--) {
        if (SPEED_STEPS[i] < current - eps) return SPEED_STEPS[i];
      }
      return MIN_SPEED;
    }
  }

  function getPlayer() {
    return document.querySelector('#movie_player.html5-video-player') ||
           document.querySelector('.html5-video-player');
  }

  function getVideo(player = getPlayer()) {
    if (!player) return null;
    return player.querySelector('video.html5-main-video') || player.querySelector('video');
  }

  function isAdPlaying(player = getPlayer()) {
    if (!player) return false;
    return (
      player.classList.contains('ad-showing') ||
      player.classList.contains('ad-interrupting') ||
      Boolean(
        player.querySelector(
          '.ytp-ad-player-overlay, .ytp-ad-player-overlay-layout, .ytp-ad-simple-ad-badge, .ytp-ad-badge, .ytp-ad-skip-button-modern, .ytp-skip-ad-button'
        )
      )
    );
  }

  function setUserSpeed(newSpeed, persist = true) {
    userSpeed = clampSpeed(newSpeed);
    if (persist && settings.rememberSpeed) {
      saveSetting({ savedSpeed: userSpeed });
    }
    syncSpeedToVideo();
    updateSpeedBarUI();
  }

  function syncSpeedToVideo() {
    const player = getPlayer();
    const video = getVideo(player);
    if (!video || isAdPlaying(player)) return;

    if (Math.abs(video.playbackRate - userSpeed) > 0.001) {
      internalRateUpdate = true;
      try {
        video.playbackRate = userSpeed;
      } catch (_) {
        // Bỏ qua nếu trình duyệt chặn tạm thời
      }
      setTimeout(() => {
        internalRateUpdate = false;
      }, 50);
    }
  }

  /* =========================================================
     3. CHẶN & TỰ ĐỘNG BỎ QUA QUẢNG CÁO YOUTUBE
     ========================================================= */
  const SKIP_BUTTON_SELECTORS = [
    'button.ytp-skip-ad-button',
    '.ytp-skip-ad-button',
    '.ytp-ad-skip-button',
    '.ytp-ad-skip-button-modern',
    'button[id^="skip-button"]',
    '[id^="skip-button"] button',
    '.ytp-ad-skip-button-container button',
    '.ytp-ad-skip-button-slot button',
    '.ytp-skip-ad button',
    '[class*="skip-ad-button"]',
    '[class*="ad-skip-button"]',
    '.videoAdUiSkipButton',
    '.ytp-ad-overlay-close-button'
  ];

  function isElementClickable(el) {
    if (!el || !el.isConnected) return false;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.pointerEvents === 'none' ||
      parseFloat(style.opacity) === 0
    ) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function simulateRealClick(el) {
    try {
      const rect = el.getBoundingClientRect();
      const clientX = rect.left + rect.width / 2;
      const clientY = rect.top + rect.height / 2;
      const common = {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        clientX,
        clientY,
        button: 0,
        buttons: 1
      };

      if (typeof PointerEvent === 'function') {
        el.dispatchEvent(new PointerEvent('pointerover', { ...common, pointerId: 1, pointerType: 'mouse' }));
        el.dispatchEvent(new PointerEvent('pointerenter', { ...common, bubbles: false, pointerId: 1, pointerType: 'mouse' }));
        el.dispatchEvent(new PointerEvent('pointerdown', { ...common, pointerId: 1, pointerType: 'mouse' }));
      }
      el.dispatchEvent(new MouseEvent('mouseover', common));
      el.dispatchEvent(new MouseEvent('mousedown', common));
      if (typeof PointerEvent === 'function') {
        el.dispatchEvent(new PointerEvent('pointerup', { ...common, buttons: 0, pointerId: 1, pointerType: 'mouse' }));
      }
      el.dispatchEvent(new MouseEvent('mouseup', { ...common, buttons: 0 }));
      el.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0 }));
      el.click();
    } catch (_) {
      try { el.click(); } catch (_) {}
    }
  }

  function findSkipButtons() {
    const found = new Set();

    // 1. Tìm theo selector chuẩn của YouTube
    for (const selector of SKIP_BUTTON_SELECTORS) {
      const nodes = document.querySelectorAll(selector);
      for (const node of nodes) {
        const target = node.closest('button') || node;
        if (isElementClickable(target)) {
          found.add(target);
        }
      }
    }

    // 2. Dự phòng: quét nút trong player theo chữ "Bỏ qua" / "Skip"
    const player = getPlayer();
    if (player) {
      const candidates = player.querySelectorAll('button, [role="button"]');
      for (const btn of candidates) {
        if (
          btn.closest('#yt-speed-bar') ||
          btn.classList.contains('ytp-next-button') ||
          btn.classList.contains('ytp-prev-button')
        ) {
          continue;
        }
        const text = (btn.textContent || '').trim();
        const aria = (btn.getAttribute('aria-label') || '').trim();
        const label = `${text} ${aria}`;
        if (/(bỏ qua|skip\s*ad|skip\s*ads|^skip$)/i.test(label) && isElementClickable(btn)) {
          found.add(btn);
        }
      }
    }

    return Array.from(found);
  }

  function clickSkipButtons() {
    const buttons = findSkipButtons();
    let clicked = false;
    for (const btn of buttons) {
      simulateRealClick(btn);
      clicked = true;
    }
    return clicked;
  }

  function dismissAntiAdblockPopup() {
    const enforcement = document.querySelector('ytd-enforcement-message-view-model');
    if (enforcement) {
      const dialog = enforcement.closest('tp-yt-paper-dialog');
      if (dialog) {
        const dismissBtn = dialog.querySelector('#dismiss-button button, button[aria-label="Close"]');
        if (dismissBtn) dismissBtn.click();
        dialog.remove();
      }
      const backdrop = document.querySelector('tp-yt-iron-overlay-backdrop');
      if (backdrop) backdrop.remove();

      const video = getVideo();
      if (video && video.paused) {
        video.play().catch(() => {});
      }
    }
  }

  function incrementSkippedCount() {
    const now = Date.now();
    if (now - lastAdCountedAt < 2500) return;
    lastAdCountedAt = now;
    saveSetting({ adsSkippedCount: (settings.adsSkippedCount || 0) + 1 });
  }

  function handleAds() {
    if (!settings.adSkipEnabled) {
      if (isHandlingAd) {
        restoreAfterAd();
      }
      return;
    }

    dismissAntiAdblockPopup();

    const player = getPlayer();
    const video = getVideo(player);
    if (!player || !video) return;

    const adActive = isAdPlaying(player);

    // Luôn kiểm tra & bấm nút Bỏ qua quảng cáo kể cả khi YouTube đổi class của player
    const clickedSkip = clickSkipButtons();
    if (clickedSkip) {
      incrementSkippedCount();
    }

    if (adActive) {
      if (!isHandlingAd) {
        isHandlingAd = true;
        wasMutedBeforeAd = video.muted;
      }

      // Tắt tiếng quảng cáo
      if (!video.muted) {
        video.muted = true;
      }

      // Tua quảng cáo ở tốc độ 16x và nhảy sát cuối (chừa 0.25s để tự phát hết trong ~15ms,
      // tránh lỗi kẹt màn hình đen ở 0:30 / 0:30 với nút phát lại)
      try {
        if (video.playbackRate < 16) {
          internalRateUpdate = true;
          video.playbackRate = 16;
          setTimeout(() => { internalRateUpdate = false; }, 30);
        }
        if (Number.isFinite(video.duration) && video.duration > 0.6) {
          const targetTime = video.duration - 0.25;
          if (video.currentTime < targetTime - 0.25) {
            video.currentTime = targetTime;
          }
        }
        if (video.paused && !video.ended) {
          video.play().catch(() => {});
        }
      } catch (_) {}

      if (Number.isFinite(video.duration) && video.duration > 0) {
        incrementSkippedCount();
      }
    } else if (isHandlingAd) {
      restoreAfterAd();
    }
  }

  function restoreAfterAd() {
    isHandlingAd = false;
    const video = getVideo();
    if (!video) return;

    video.muted = wasMutedBeforeAd;
    syncSpeedToVideo();
  }

  /* =========================================================
     4. THANH CHỈNH TỐC ĐỘ GÓC TRÊN BÊN PHẢI VIDEO
     ========================================================= */
  function createSpeedBar() {
    const bar = document.createElement('div');
    bar.id = 'yt-speed-bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Thanh chỉnh tốc độ video');

    // Nút giảm tốc độ
    const minusBtn = document.createElement('button');
    minusBtn.type = 'button';
    minusBtn.className = 'ytsb-btn ytsb-step';
    minusBtn.textContent = '−';
    minusBtn.title = 'Giảm tốc độ';
    minusBtn.addEventListener('click', () => {
      setUserSpeed(getNextStepSpeed(userSpeed, -1));
    });

    // Thanh kéo tốc độ (0.25x -> 16x theo nấc thông minh)
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'ytsb-slider';
    slider.min = '0';
    slider.max = String(SPEED_STEPS.length - 1);
    slider.step = '1';
    slider.value = String(findClosestStepIndex(userSpeed));
    slider.title = 'Kéo để chỉnh tốc độ (0.25x - 16x)';
    slider.addEventListener('input', () => {
      const idx = Number(slider.value);
      const speed = SPEED_STEPS[idx] ?? 1;
      setUserSpeed(speed);
    });

    // Nút tăng tốc độ
    const plusBtn = document.createElement('button');
    plusBtn.type = 'button';
    plusBtn.className = 'ytsb-btn ytsb-step';
    plusBtn.textContent = '+';
    plusBtn.title = 'Tăng tốc độ (tối đa 16x)';
    plusBtn.addEventListener('click', () => {
      setUserSpeed(getNextStepSpeed(userSpeed, 1));
    });

    // Hiển thị tốc độ hiện tại (bấm để đặt lại 1x)
    const valueBtn = document.createElement('button');
    valueBtn.type = 'button';
    valueBtn.className = 'ytsb-value';
    valueBtn.textContent = formatSpeed(userSpeed);
    valueBtn.title = 'Bấm để đặt lại 1x';
    valueBtn.addEventListener('click', () => {
      setUserSpeed(1);
    });

    const divider = document.createElement('span');
    divider.className = 'ytsb-divider';

    bar.append(minusBtn, slider, plusBtn, valueBtn, divider);

    // Các nút chọn nhanh (1x, 1.5x, 2x, 4x, 16x)
    for (const preset of QUICK_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ytsb-btn ytsb-preset';
      btn.dataset.speed = String(preset);
      btn.textContent = formatSpeed(preset);
      btn.title = `Đặt tốc độ ${formatSpeed(preset)}`;
      btn.addEventListener('click', () => {
        setUserSpeed(preset);
      });
      bar.appendChild(btn);
    }

    // Chặn sự kiện lan ra player (tránh bấm nhầm thành pause/fullscreen)
    const stopEvents = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'keydown'];
    for (const evtName of stopEvents) {
      bar.addEventListener(evtName, (e) => {
        e.stopPropagation();
      });
    }

    // Lăn chuột trên thanh tốc độ để tăng/giảm nhanh
    bar.addEventListener('wheel', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const dir = e.deltaY < 0 ? 1 : -1;
      setUserSpeed(getNextStepSpeed(userSpeed, dir));
    }, { passive: false });

    return bar;
  }

  function updateSpeedBarUI() {
    if (!speedBarEl) return;

    const valueBtn = speedBarEl.querySelector('.ytsb-value');
    if (valueBtn) {
      valueBtn.textContent = formatSpeed(userSpeed);
    }

    const slider = speedBarEl.querySelector('.ytsb-slider');
    if (slider) {
      const idx = findClosestStepIndex(userSpeed);
      slider.value = String(idx);
      const pct = (idx / (SPEED_STEPS.length - 1)) * 100;
      slider.style.background = `linear-gradient(to right, #ff0033 0%, #ff0033 ${pct}%, rgba(255,255,255,0.28) ${pct}%, rgba(255,255,255,0.28) 100%)`;
    }

    const presets = speedBarEl.querySelectorAll('.ytsb-preset');
    for (const btn of presets) {
      const p = Number(btn.dataset.speed);
      btn.classList.toggle('active', Math.abs(p - userSpeed) < 0.001);
    }
  }

  function bindVideoEvents(video) {
    if (!video || boundVideoEl === video) return;
    boundVideoEl = video;

    // Đồng bộ nếu người dùng chỉnh tốc độ bằng menu gốc của YouTube hoặc phím tắt Shift + >/<
    video.addEventListener('ratechange', () => {
      if (internalRateUpdate || isHandlingAd || isAdPlaying()) return;
      const rate = video.playbackRate;
      if (isValidSpeed(rate) && Math.abs(rate - userSpeed) > 0.001) {
        userSpeed = clampSpeed(rate);
        if (settings.rememberSpeed) {
          saveSetting({ savedSpeed: userSpeed });
        }
        updateSpeedBarUI();
      }
    });

    // Áp dụng lại tốc độ khi video mới tải hoặc bắt đầu phát
    const reapply = () => {
      if (!isAdPlaying()) {
        syncSpeedToVideo();
      }
    };
    video.addEventListener('loadedmetadata', reapply);
    video.addEventListener('playing', reapply);
  }

  function ensureSpeedBarMounted() {
    const player = getPlayer();
    if (!player) return;

    // Không gắn vào trình phát Shorts
    if (player.closest('ytd-shorts')) return;

    const video = getVideo(player);
    if (video) {
      bindVideoEvents(video);
    }

    if (!speedBarEl) {
      speedBarEl = createSpeedBar();
    }

    if (currentPlayerEl !== player || !player.contains(speedBarEl)) {
      currentPlayerEl = player;
      player.appendChild(speedBarEl);
      updateSpeedBarUI();
      syncSpeedToVideo();
    }
  }

  /* =========================================================
     5. KHỞI CHẠY & THEO DÕI DOM (SPA NAVIGATION CỦA YOUTUBE)
     ========================================================= */
  function init() {
    loadSettings();

    const tick = () => {
      ensureSpeedBarMounted();
      handleAds();
    };

    // Chạy kiểm tra định kỳ nhanh để bắt quảng cáo tức thì
    setInterval(tick, 250);

    // Quan sát thay đổi DOM (gom theo animation frame để không tốn CPU)
    let rafScheduled = false;
    const observer = new MutationObserver(() => {
      if (rafScheduled) return;
      rafScheduled = true;
      requestAnimationFrame(() => {
        rafScheduled = false;
        ensureSpeedBarMounted();
        handleAds();
      });
    });

    const startObserving = () => {
      if (!document.body) {
        requestAnimationFrame(startObserving);
        return;
      }
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class']
      });
      tick();
    };

    startObserving();

    // Sự kiện chuyển trang nội bộ của YouTube
    window.addEventListener('yt-navigate-finish', () => {
      setTimeout(() => {
        ensureSpeedBarMounted();
        if (!settings.rememberSpeed) {
          userSpeed = 1;
        }
        syncSpeedToVideo();
        updateSpeedBarUI();
      }, 200);
    });
  }

  init();
})();
