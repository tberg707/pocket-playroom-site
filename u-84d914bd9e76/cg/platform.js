/*
 * Pocket Playroom platform layer, shared by every game.
 * Wraps in-app purchases (cordova-plugin-purchase, talks straight to Apple / Google,
 * no third-party servers) and ads (AdMob, Orbit Hop only), plus local storage.
 * Web portal builds (cfg.portal): 'crazygames' uses the CrazyGames SDK for ads, saves and
 * gameplay events; 'itch' is a plain web build (kids' games fully unlocked, sold on itch.io).
 * In a normal browser with no portal everything runs in demo mode so the games stay playable.
 * Config comes from store-config.js (window.PP_CONFIG), written by scripts/build.mjs.
 */
(function () {
  'use strict';
  var cfg = window.PP_CONFIG || {};
  var Cap = window.Capacitor;
  var native = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
  var os = native ? Cap.getPlatform() : 'web'; // 'ios' | 'android' | 'web'
  var target = !native ? 'web' : os === 'ios' ? 'apple' : cfg.store === 'amazon' ? 'amazon' : 'google';
  var portal = native ? null : cfg.portal || null;

  /* ---------- CrazyGames SDK (only when the build injected it) ---------- */
  var CG = null; // set once the SDK has initialised on a CrazyGames domain
  var ready = Promise.resolve();
  if (portal === 'crazygames' && window.CrazyGames && window.CrazyGames.SDK) {
    var sdk = window.CrazyGames.SDK;
    ready = sdk.init().then(function () {
      if (sdk.environment === 'crazygames' || sdk.environment === 'local') { CG = sdk; try { CG.game.loadingStop(); } catch (e) {} }
    }).catch(function () {});
    try { sdk.game && sdk.game.loadingStart && sdk.game.loadingStart(); } catch (e) {}
  }

  var storage = {
    get: function (k, d) {
      try {
        var raw = CG ? CG.data.getItem(k) : localStorage.getItem(k);
        var v = JSON.parse(raw); return v == null ? d : v;
      } catch (e) { return d; }
    },
    set: function (k, v) {
      try { if (CG) CG.data.setItem(k, JSON.stringify(v)); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
    }
  };

  /* Sound is muted while an ad plays. kit.js checks PP.muted before playing a tone. */
  var api = { muted: false };
  function adStart() { api.muted = true; }
  function adEnd() { api.muted = false; }

  var listeners = [];
  function changed() { listeners.forEach(function (fn) { try { fn(); } catch (e) {} }); }

  /* ---------- small full-screen message used by demo mode ---------- */
  function notice(html, ms) {
    return new Promise(function (resolve) {
      var o = document.createElement('div');
      o.style.cssText = 'position:fixed;inset:0;z-index:99;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;background:rgba(16,40,59,.88);color:#fff;font:600 20px "Baloo 2",system-ui,sans-serif;text-align:center;padding:24px';
      o.innerHTML = html;
      document.body.appendChild(o);
      setTimeout(function () { o.remove(); resolve(); }, ms || 1800);
    });
  }

  /* ---------- In-app purchase: one non-consumable per app ---------- */
  var ownedKey = 'pp_owned_' + (cfg.productId || 'none');
  var iapStore = null, pending = null;
  var iap = {
    // Amazon builds of the kids' games are sold as paid apps, so everything is unlocked.
    available: !!cfg.productId && !portal && (target === 'apple' || target === 'google' || target === 'web'),
    owned: function () {
      if (target === 'amazon' && cfg.amazonPaidUpfront) return true;
      if (portal && cfg.unlockAll) return true;
      return !!storage.get(ownedKey, false);
    },
    price: function () {
      var p = iapStore && iapStore.get(cfg.productId);
      return (p && p.pricing && p.pricing.price) || cfg.price || '';
    },
    onChange: function (fn) { listeners.push(fn); },
    init: function () {
      if (!native || !iap.available || !window.CdvPurchase) return;
      var C = window.CdvPurchase;
      iapStore = C.store;
      var platform = target === 'apple' ? C.Platform.APPLE_APPSTORE : C.Platform.GOOGLE_PLAY;
      iapStore.register([{ id: cfg.productId, type: C.ProductType.NON_CONSUMABLE, platform: platform }]);
      iapStore.when()
        .approved(function (t) { t.verify(); })
        .verified(function (r) { r.finish(); })
        .receiptUpdated(function () {
          if (iapStore.owned(cfg.productId) && !iap.owned()) { storage.set(ownedKey, true); changed(); }
          if (pending && iap.owned()) { pending(true); pending = null; }
        });
      iapStore.error(function () { if (pending) { pending(false); pending = null; } });
      iapStore.initialize([platform]);
    },
    buy: function () {
      if (iap.owned()) return Promise.resolve(true);
      if (!native) {
        storage.set(ownedKey, true); changed();
        return notice('Demo mode: purchase simulated.<br><small>In the store app this opens the real purchase sheet.</small>').then(function () { return true; });
      }
      var product = iapStore && iapStore.get(cfg.productId);
      var offer = product && product.getOffer();
      if (!offer) return notice('The store is not ready yet. Please try again in a moment.').then(function () { return false; });
      return new Promise(function (resolve) {
        pending = resolve;
        offer.order().then(function (err) { if (err && pending) { pending(false); pending = null; } });
        setTimeout(function () { if (pending) { pending(iap.owned()); pending = null; } }, 120000);
      });
    },
    restore: function () {
      if (!native || !iapStore) return notice(iap.owned() ? 'Purchase restored.' : 'Nothing to restore.').then(function () { return iap.owned(); });
      return iapStore.restorePurchases().then(function () {
        if (iapStore.owned(cfg.productId)) { storage.set(ownedKey, true); changed(); }
        return notice(iap.owned() ? 'Purchase restored.' : 'No earlier purchase found for this account.').then(function () { return iap.owned(); });
      });
    }
  };

  /* ---------- Ads (only for apps whose config has an "ads" block) ---------- */
  var AdMob = native && Cap.Plugins ? Cap.Plugins.AdMob : null;
  var adsReady = false, lastMidgame = Date.now();
  function adIds() { return (cfg.ads && cfg.ads[os]) || {}; }
  var ads = {
    enabled: function () {
      if (portal === 'crazygames') return !!cfg.ads;
      if (portal) return false;
      return !!cfg.ads && !iap.owned();
    },
    init: function () {
      if (!ads.enabled() || !AdMob) return Promise.resolve();
      return Promise.resolve()
        .then(function () { return AdMob.requestConsentInfo(); }) // Google UMP (EU / UK / US states)
        .then(function (ci) { if (ci && ci.isConsentFormAvailable && ci.status === 'REQUIRED') return AdMob.showConsentForm(); })
        .catch(function () {})
        .then(function () {
          if (os !== 'ios') return;
          return AdMob.trackingAuthorizationStatus().then(function (s) {
            if (s && s.status === 'notDetermined') return AdMob.requestTrackingAuthorization();
          });
        })
        .catch(function () {})
        .then(function () {
          return AdMob.initialize({ tagForChildDirectedTreatment: false, tagForUnderAgeOfConsent: false, maxAdContentRating: 'General' });
        })
        .then(function () { adsReady = true; })
        .catch(function () {});
    },
    interstitial: function () {
      if (!ads.enabled()) return Promise.resolve();
      if (portal === 'crazygames') {
        if (!CG || Date.now() - lastMidgame < 180000) return Promise.resolve();
        lastMidgame = Date.now();
        return new Promise(function (resolve) {
          CG.ad.requestAd('midgame', { adStarted: adStart, adFinished: function () { adEnd(); resolve(); }, adError: function () { adEnd(); resolve(); } });
        });
      }
      if (!native) return notice('Interstitial ad would show here.', 1400);
      if (!adsReady || !adIds().interstitial) return Promise.resolve();
      return AdMob.prepareInterstitial({ adId: adIds().interstitial, isTesting: !!cfg.adsTesting })
        .then(function () { return AdMob.showInterstitial(); })
        .catch(function () {});
    },
    // Resolves true when the player earned the reward.
    rewarded: function () {
      if (portal === 'crazygames') {
        if (!CG) return Promise.resolve(false);
        return new Promise(function (resolve) {
          CG.ad.requestAd('rewarded', { adStarted: adStart, adFinished: function () { adEnd(); resolve(true); }, adError: function () { adEnd(); resolve(false); } });
        });
      }
      if (!native) return notice('Rewarded video ad plays here.', 2500).then(function () { return true; });
      if (!adsReady || !adIds().rewarded) return Promise.resolve(false);
      return AdMob.prepareRewardVideoAd({ adId: adIds().rewarded, isTesting: !!cfg.adsTesting })
        .then(function () { return AdMob.showRewardVideoAd(); })
        .then(function (item) { return !!item; })
        .catch(function () { return false; });
    }
  };

  /* Gameplay events for web portals (no-ops elsewhere). */
  var game = {
    start: function () { try { CG && CG.game.gameplayStart(); } catch (e) {} },
    stop: function () { try { CG && CG.game.gameplayStop(); } catch (e) {} },
    happy: function () { try { CG && CG.game.happytime(); } catch (e) {} }
  };

  api.native = native; api.os = os; api.target = target; api.portal = portal; api.config = cfg;
  api.storage = storage; api.iap = iap; api.ads = ads; api.game = game; api.ready = ready;
  window.PP = api;
  var booted = false;
  function boot() { if (booted) return; booted = true; iap.init(); ads.init(); }
  if (native) document.addEventListener('deviceready', boot, false); else boot();
  // Capacitor fires deviceready only when Cordova plugins are present; make sure we start anyway.
  if (native) setTimeout(boot, 3000);
})();
