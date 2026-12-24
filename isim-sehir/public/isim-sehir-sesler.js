// Defter temalı sesler (Web Audio, dosya gerekmez). Kullanım: SESLER.sayfa()
window.SESLER = (() => {
  let ctx, master, unlocked = false, muted = false, lastWheel = -Infinity, primedContext = null;
  const active = new Set();
  let pageSource = null;
  // iOS can report a running AudioContext even when its output is frozen
  // after backgrounding. Rebuild exactly once on the next trusted gesture.
  const nav = window.navigator;
  const isIOS = /iPad|iPhone|iPod/.test(nav?.userAgent || "") ||
    (nav?.platform === "MacIntel" && nav?.maxTouchPoints > 1);
  let rearmOnGesture = false;
  const stopActive = () => {
    for (const source of active) {
      try { source.stop(); } catch {}
      try { source.disconnect(); } catch {}
    }
    active.clear();
  };
  try { muted = localStorage.getItem("isimSehirMuted") === "true"; } catch {}
  // Only request exclusive playback when the player explicitly enables sound.
  let requestedPlayback = false;
  const playback = enabled => {
    try {
      if (!window.navigator?.audioSession) return;
      if (enabled || requestedPlayback) window.navigator.audioSession.type = enabled ? "playback" : "auto";
      requestedPlayback = enabled;
    } catch {}
  };
  const unlock = (trustedGesture = false) => {
    if (muted) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (isIOS && rearmOnGesture && trustedGesture) {
        rearmOnGesture = false;
        const previous = ctx;
        stopActive();
        try { master?.disconnect(); } catch {}
        ctx = master = primedContext = null;
        try { if (previous && previous.state !== "closed") Promise.resolve(previous.close()).catch(() => {}); } catch {}
        if (requestedPlayback) playback(true);
      }
      if (!ctx || ctx.state === "closed") {
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = 0.65;
        master.connect(ctx.destination);
      }
      unlocked = true;
      // iOS Safari may require a real source started within the trusted touch.
      if (primedContext !== ctx || ctx.state === "interrupted" || ctx.state === "suspended") {
        const silent = ctx.createBufferSource();
        silent.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
        silent.connect(master);
        silent.onended = () => { try { silent.disconnect(); } catch {} };
        silent.start(0);
        primedContext = ctx;
      }
      if (ctx.state !== "running") Promise.resolve(ctx.resume()).catch(() => {});
    } catch {}
  };
  const ac = () => ctx;
  const track = (source, ...nodes) => {
    active.add(source);
    source.onended = () => {
      active.delete(source);
      for (const node of [source, ...nodes]) { try { node.disconnect(); } catch {} }
    };
  };
  const sync = () => {
    document.querySelectorAll("[data-sound-toggle]").forEach(button => {
      if (button.classList.contains("menu-sound-toggle")) {
        button.innerHTML = '<svg class="sound-ink" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#1C2F6B" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9h4l5-4v14l-5-4H3z' + (muted ? 'M16 9l5 6M21 9l-5 6' : 'M15 9q3 3 0 6M18 6q6 6 0 12') + '"/></svg>';
      } else button.textContent = muted ? "🔇" : "🔊";
      button.classList.toggle("muted", muted);
      button.setAttribute("aria-label", muted ? "Sesi Aç" : "Sesi Kapat");
      button.title = muted ? "Sesi Aç" : "Sesi Kapat";
      button.setAttribute("aria-pressed", String(muted));
    });
  };
  const setMuted = value => {
    muted = Boolean(value);
    if (master) master.gain.setValueAtTime(muted ? 0 : 0.65, ctx.currentTime);
    if (muted) {
      playback(false);
      stopActive();
    }
    try { localStorage.setItem("isimSehirMuted", String(muted)); } catch {}
    sync();
  };
  const zarf = (c, t, sure, siddet) => {
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(siddet, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + sure);
    g.connect(master);
    return g;
  };
  // Süzülmüş gürültü: kâğıt ve kalem sesleri
  const hisirti = (gecikme, sure, f1, f2, siddet) => {
    const c = ac(), t = c.currentTime + gecikme;
    const b = c.createBuffer(1, Math.ceil(c.sampleRate * sure), c.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const s = c.createBufferSource(), f = c.createBiquadFilter();
    s.buffer = b; f.type = "bandpass"; f.Q.value = 1.2;
    f.frequency.setValueAtTime(f1, t);
    f.frequency.exponentialRampToValueAtTime(f2, t + sure);
    const g = zarf(c, t, sure, siddet);
    s.connect(f); f.connect(g); track(s, f, g); s.start(t);
  };
  const nota = (gecikme, hz, sure, siddet, tip = "sine") => {
    const c = ac(), t = c.currentTime + gecikme;
    const o = c.createOscillator();
    o.type = tip; o.frequency.value = hz;
    const g = zarf(c, t, sure, siddet);
    o.connect(g); track(o, g); o.start(t); o.stop(t + sure);
  };
  const zil = (g, hz) => { nota(g, hz, 0.7, 0.25); nota(g, hz * 2.76, 0.35, 0.08); };
  const effects = {
    dokun: () => hisirti(0, 0.05, 2500, 1800, 0.5),                    // kalem tıkı
    cark: () => nota(0, 1400, 0.03, 0.12, "triangle"),                 // çarkın her adımı
    harf: () => { nota(0, 140, 0.18, 0.6); hisirti(0, 0.08, 900, 400, 0.5); }, // damga
    gonder: () => hisirti(0, 0.35, 700, 4000, 0.5),                    // sayfa çevirme
    saat: () => nota(0, 900, 0.05, 0.18, "square"),                    // son saniyeler
    dur: () => { zil(0, 880); zil(0.18, 880); zil(0.36, 880); },       // okul zili
    puan: () => { zil(0, 660); zil(0.12, 880); zil(0.24, 1320); },
    hata: () => { hisirti(0, 0.12, 3000, 1500, 0.6); hisirti(0.13, 0.14, 1500, 3000, 0.6); }, // üstünü karalama
    katil: () => { nota(0, 520, 0.12, 0.2, "triangle"); nota(0.1, 780, 0.18, 0.2, "triangle"); }
  };
  const guarded = Object.fromEntries(Object.entries(effects).map(([name, effect]) => [name, () => {
    if (muted || !unlocked || !ctx || ctx.state === "closed" || document.visibilityState === "hidden" || active.has(pageSource)) return;
    if (name === "cark") {
      const now = performance.now();
      if (now - lastWheel < 28) return;
      lastWheel = now;
    }
    try { effect(); } catch {}
  }]));
  // The supplied page effect is exclusive while its source is active.
  // It uses the same master gain and tracked source list as all game sounds.
  const playPageSound = render => {
    if (muted || !unlocked || !ctx || ctx.state !== "running" || document.visibilityState === "hidden" || active.has(pageSource)) return false;
    stopActive();
    try { pageSource = render(ctx, master, track); return active.has(pageSource); }
    catch { return false; }
  };
  const api = { ...guarded, unlock, setMuted, sync, playPageSound, isMuted: () => muted };
  for (const event of ["pointerdown", "pointerup", "touchend", "keydown", "click"]) {
    document.addEventListener(event, e => {
      if (e.isTrusted) unlock(event !== "pointerdown" || e.pointerType === "mouse");
    }, true);
  }
  document.addEventListener("click", e => {
    const button = e.target.closest?.("button:not(:disabled)");
    if (!button) return;
    if (button.hasAttribute("data-sound-toggle")) {
      setMuted(!muted);
      if (!muted && e.isTrusted) {
        playback(true);
        unlock(true);
        guarded.dokun();
      }
    } else guarded.dokun();
  }, true);
  document.addEventListener("DOMContentLoaded", sync, { once: true });
  const background = () => {
    if (isIOS && unlocked && ctx) {
      rearmOnGesture = true;
      stopActive();
    }
  };
  const foreground = () => {
    if (document.visibilityState === "visible" && unlocked && !muted) unlock();
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") background();
    else foreground();
  });
  window.addEventListener("pagehide", background);
  window.addEventListener("pageshow", foreground);
  window.addEventListener("blur", background);
  window.addEventListener("focus", foreground);
  window.addEventListener("storage", e => {
    if (e.key === "isimSehirMuted") setMuted(e.newValue === "true");
  });
  return api;
})();
