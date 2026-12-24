// Sayfa çevirme sesi: 1,1 sn animasyonla eşzamanlı (hışırtı + yumuşak iniş).
// Gönderilen sesin dalga, filtre ve zarfı korunur. Ortak ses motoru sessize almayı yönetir.
function sayfaSesi() {
  return window.SESLER?.playPageSound?.((c, master, track) => {
    const sure = 1.1, t = c.currentTime;
    const b = c.createBuffer(1, Math.ceil(c.sampleRate * sure), c.sampleRate), d = b.getChannelData(0);
    let tane = 1;
    for (let i = 0; i < d.length; i++) {
      if (i % 300 === 0) tane = 0.35 + Math.random() * 0.65; // kâğıdın pütürü
      d[i] = (Math.random() * 2 - 1) * tane;
    }
    const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = b; f.type = "bandpass"; f.Q.value = 0.8;
    f.frequency.setValueAtTime(900, t);
    f.frequency.exponentialRampToValueAtTime(4200, t + 0.6);
    f.frequency.exponentialRampToValueAtTime(700, t + sure);
    g.gain.setValueAtTime(0.001, t);
    g.gain.exponentialRampToValueAtTime(0.12, t + 0.25);
    g.gain.exponentialRampToValueAtTime(0.45, t + 0.58);
    g.gain.exponentialRampToValueAtTime(0.05, t + 0.82);
    g.gain.exponentialRampToValueAtTime(0.3, t + 0.9);  // yaprağın konması
    g.gain.exponentialRampToValueAtTime(0.001, t + sure);
    s.connect(f); f.connect(g); g.connect(master);
    track(s, f, g);
    s.start(t);
    return s;
  });
}

function sayfaCevir(eski, yeni) {
  const tema = document.getElementById("notebook-theme")
  const menuStilleri = Array.from(document.styleSheets).filter(s =>
    s.ownerNode !== tema && (!s.href || new URL(s.href).origin === location.origin))
  const bitir = () => {
    yeni.inert = false
    scrollTo(0, 0)
  }
  const goster = () => {
    eski.hidden = true
    menuStilleri.forEach(s => { s.disabled = true })
    tema.media = "all"
    yeni.hidden = false
    yeni.inert = true
    scrollTo(0, 0)
  }
  if (!yeni.animate) { goster(); bitir(); return }
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    goster()
    yeni.animate([{ opacity: 0 }, { opacity: 1 }], 200).finished.then(bitir, bitir)
    return
  }
  const kutu = eski.getBoundingClientRect();
  const sahne = document.createElement("div");
  sahne.style.cssText = "position:fixed;inset:0;z-index:1000;perspective:1800px;pointer-events:none";
  const yaprak = document.createElement("div");
  yaprak.style.cssText = "position:absolute;inset:0;overflow:hidden;transform-origin:left center;" +
    "background:#FBFAF4 repeating-linear-gradient(transparent 0 31px,#CBD8F0 31px 32px)";
  const kopya = eski.cloneNode(true);
  const yazilan = eski.querySelectorAll("input,select");
  kopya.querySelectorAll("input,select").forEach((e, i) => e.value = yazilan[i].value);
  kopya.style.cssText += `;position:absolute;margin:0;top:${kutu.top}px;left:${kutu.left}px;width:${kutu.width}px`;
  const golge = document.createElement("div");
  golge.style.cssText = "position:absolute;inset:0;background:linear-gradient(90deg,transparent 40%,#1C2F6B66);opacity:0";
  // Menü kopyasını lobi temasından ayır. Asıl menünün stilleri geçişte kapanır.
  sahne.inert = true
  const katman = yaprak.attachShadow({mode:"closed"})
  const stil = document.createElement("style")
  stil.textContent = menuStilleri.map(s => {
    try { return Array.from(s.cssRules, r => r.cssText).join("\n") } catch { return "" }
  }).join("\n").replaceAll(":root",":host") + "\n:host{font-size:18px;line-height:1.3}"
  katman.append(stil, kopya, golge)
  sahne.append(yaprak); document.body.append(sahne);
  goster();
  yaprak.style.willChange = "transform";
  yaprak.style.backfaceVisibility = "hidden";
  // Ölçeklenen kapsayıcı sabit başlatma düğmesinin referans alanı olur.
  const oncekiStil = yeni.style.cssText
  yeni.style.cssText += ";position:fixed;inset:0;padding:inherit;overflow:hidden"
  const ayar = { duration: 1100, easing: "cubic-bezier(.65,0,.35,1)", fill: "both" };
  const hareketler = [
    yaprak.animate([{ transform: "rotateY(0deg)" }, { transform: "rotateY(-105deg)" }], ayar),
    golge.animate([{ opacity: 0 }, { opacity: .8 }], ayar),
    yeni.animate([{ opacity: .4, transform: "scale(.97)" }, { opacity: 1, transform: "scale(1)" }],
      { duration: 1100, easing: ayar.easing })
  ];
  // Kopya ekrana çizilmeden başlamasın (ilk karede takılmayı önler)
  hareketler.forEach(h => h.pause());
  requestAnimationFrame(() => requestAnimationFrame(() => {
    sayfaSesi();
    hareketler.forEach(h => h.play());
  }));
  const temizle = () => {
    sahne.remove()
    yeni.style.cssText = oncekiStil
    bitir()
  }
  Promise.allSettled(hareketler.map(h => h.finished)).then(temizle)
}

window.sayfaCevir = sayfaCevir;
