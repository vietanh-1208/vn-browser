(() => {
  'use strict';

  function isEnabled() {
    const root = document.documentElement;
    return !root || root.dataset.ytAdskipDisabled !== '1';
  }

  function stripAds(obj, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 8) return obj;

    if (Array.isArray(obj)) {
      for (let i = obj.length - 1; i >= 0; i--) {
        const item = obj[i];
        if (item && typeof item === 'object') {
          if (
            item.adSlotRenderer ||
            item.promotedSparklesWebRenderer ||
            item.promotedVideoRenderer ||
            item.displayAdRenderer ||
            item.compactPromotedVideoRenderer ||
            item.inFeedAdLayoutRenderer
          ) {
            obj.splice(i, 1);
            continue;
          }
          stripAds(item, depth + 1);
        }
      }
      return obj;
    }

    // PHẢI dùng delete (không gán = []) vì trong JS mảng rỗng [] là truthy
    if ('adPlacements' in obj) delete obj.adPlacements;
    if ('playerAds' in obj) delete obj.playerAds;
    if ('adSlots' in obj) delete obj.adSlots;
    if ('adBreakParams' in obj) delete obj.adBreakParams;
    if ('adBreakHeartbeatParams' in obj) delete obj.adBreakHeartbeatParams;

    if (obj.auxiliaryUi?.messageRenderers?.bkaEnforcementMessageViewDialogRenderer) {
      delete obj.auxiliaryUi.messageRenderers.bkaEnforcementMessageViewDialogRenderer;
    }

    if (obj.playerResponse && typeof obj.playerResponse === 'object') {
      stripAds(obj.playerResponse, depth + 1);
    }

    if (obj.args && typeof obj.args === 'object') {
      if (obj.args.raw_player_response && typeof obj.args.raw_player_response === 'object') {
        stripAds(obj.args.raw_player_response, depth + 1);
      }
      if (typeof obj.args.player_response === 'string' && obj.args.player_response.includes('adPlacements')) {
        try {
          const parsed = origJsonParse(obj.args.player_response);
          stripAds(parsed, depth + 1);
          obj.args.player_response = JSON.stringify(parsed);
        } catch (_) {}
      }
    }

    return obj;
  }

  function hasAdKeys(obj) {
    return Boolean(
      obj &&
      typeof obj === 'object' &&
      (
        'adPlacements' in obj ||
        'playerAds' in obj ||
        'adSlots' in obj ||
        'adBreakParams' in obj ||
        'adBreakHeartbeatParams' in obj ||
        (obj.playerResponse && typeof obj.playerResponse === 'object') ||
        obj.auxiliaryUi?.messageRenderers?.bkaEnforcementMessageViewDialogRenderer
      )
    );
  }

  function isAdBreakUrl(url) {
    return (
      url.includes('/youtubei/v1/ad_break') ||
      url.includes('/get_midroll_info')
    );
  }

  function isPlayerDataUrl(url) {
    return (
      url.includes('/youtubei/v1/player') ||
      url.includes('/youtubei/v1/next') ||
      url.includes('/youtubei/v1/get_watch')
    );
  }

  const origJsonParse = JSON.parse;

  // 1. Chặn quảng cáo từ ytInitialPlayerResponse lúc mới mở trang
  let initialPlayerResponse;
  try {
    Object.defineProperty(window, 'ytInitialPlayerResponse', {
      configurable: true,
      get() {
        return initialPlayerResponse;
      },
      set(val) {
        initialPlayerResponse = isEnabled() ? stripAds(val) : val;
      }
    });
  } catch (_) {}

  // 2. Chặn quảng cáo trong ytplayer.config nếu YouTube gán qua ytplayer
  let ytplayerRef;
  try {
    Object.defineProperty(window, 'ytplayer', {
      configurable: true,
      get() {
        return ytplayerRef;
      },
      set(val) {
        ytplayerRef = val;
        if (isEnabled() && val && typeof val === 'object') {
          if (val.config) stripAds(val.config);
        }
      }
    });
  } catch (_) {}

  // 3. Chặn fetch: trả về rỗng tức thì (0ms) cho ad_break, lọc sạch quảng cáo cho player/next
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = async function (...args) {
      const reqUrl = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';

      if (isEnabled() && isAdBreakUrl(reqUrl)) {
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      const response = await origFetch.apply(this, args);

      try {
        if (isEnabled() && isPlayerDataUrl(reqUrl)) {
          const clone = response.clone();
          const text = await clone.text();
          if (text && (text.includes('adPlacements') || text.includes('playerAds') || text.includes('adSlots'))) {
            const data = origJsonParse(text);
            stripAds(data);
            return new Response(JSON.stringify(data), {
              status: response.status,
              statusText: response.statusText,
              headers: response.headers
            });
          }
        }
      } catch (_) {}

      return response;
    };
  }

  // 4. Dự phòng lọc ở Response.prototype.json
  const origResponseJson = Response.prototype.json;
  Response.prototype.json = async function () {
    const data = await origResponseJson.apply(this, arguments);
    try {
      if (isEnabled() && hasAdKeys(data)) {
        stripAds(data);
      }
    } catch (_) {}
    return data;
  };

  // 5. Chặn & lọc XMLHttpRequest
  const origXhrOpen = XMLHttpRequest.prototype.open;
  const origXhrSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    this._ytUrl = typeof url === 'string' ? url : String(url || '');
    return origXhrOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function () {
    const url = this._ytUrl || '';

    if (isEnabled() && isAdBreakUrl(url)) {
      Object.defineProperty(this, 'status', { configurable: true, value: 200 });
      Object.defineProperty(this, 'readyState', { configurable: true, value: 4 });
      Object.defineProperty(this, 'responseText', { configurable: true, value: '{}' });
      Object.defineProperty(this, 'response', { configurable: true, value: '{}' });
      setTimeout(() => {
        this.dispatchEvent(new Event('readystatechange'));
        this.dispatchEvent(new Event('load'));
        this.dispatchEvent(new Event('loadend'));
      }, 0);
      return;
    }

    if (isEnabled() && isPlayerDataUrl(url)) {
      this.addEventListener('readystatechange', function () {
        if (this.readyState === 4 && this.status === 200) {
          try {
            if (
              typeof this.responseText === 'string' &&
              (this.responseText.includes('adPlacements') || this.responseText.includes('playerAds') || this.responseText.includes('adSlots'))
            ) {
              const parsed = origJsonParse(this.responseText);
              stripAds(parsed);
              const cleaned = JSON.stringify(parsed);
              Object.defineProperty(this, 'responseText', { configurable: true, value: cleaned });
              Object.defineProperty(this, 'response', { configurable: true, value: cleaned });
            }
          } catch (_) {}
        }
      });
    }

    return origXhrSend.apply(this, arguments);
  };

  // 6. Lọc JSON.parse cho dữ liệu player nhúng trong trang
  JSON.parse = function (text, reviver) {
    const parsed = origJsonParse.call(this, text, reviver);
    try {
      if (isEnabled() && hasAdKeys(parsed)) {
        stripAds(parsed);
      }
    } catch (_) {}
    return parsed;
  };
})();
