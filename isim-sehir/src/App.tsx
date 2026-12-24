import { useEffect, useRef, useState } from "react"
import { ArrowRight, Gamepad2, Users, Copy, Check, X } from "lucide-react"

declare global { interface Window { prepareRoom?: (params: URLSearchParams) => Promise<void>; SESLER?: { gonder?: () => void; hata: () => void; sync: () => void } } }

const avatars = [
  {"name": "Kedi", "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" role=\"img\" aria-label=\"Kedi\"><circle cx=\"32\" cy=\"32\" r=\"29\" fill=\"#F6D98A\" stroke=\"#1C2F6B\" stroke-width=\"3\"/><g fill=\"none\" stroke=\"#1C2F6B\" stroke-width=\"3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path fill=\"#FFFFFF\" d=\"M17 17l9 7q6-2 12 0l9-7v19q-2 12-15 12T17 36z\"/><circle cx=\"26\" cy=\"33\" r=\"2.6\" fill=\"#1C2F6B\" stroke=\"none\"/><circle cx=\"38\" cy=\"33\" r=\"2.6\" fill=\"#1C2F6B\" stroke=\"none\"/><path d=\"M29 40q3 3 6 0M9 36l9 1M55 36l-9 1\"/></g></svg>"},
  {"name": "Baykuş", "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" role=\"img\" aria-label=\"Baykuş\"><circle cx=\"32\" cy=\"32\" r=\"29\" fill=\"#C9B8F0\" stroke=\"#1C2F6B\" stroke-width=\"3\"/><g fill=\"none\" stroke=\"#1C2F6B\" stroke-width=\"3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path fill=\"#FFFFFF\" d=\"M18 16q14 8 28 0v22q-2 12-14 12T18 38z\"/><circle cx=\"26\" cy=\"30\" r=\"6\"/><circle cx=\"38\" cy=\"30\" r=\"6\"/><circle cx=\"26\" cy=\"30\" r=\"2.6\" fill=\"#1C2F6B\" stroke=\"none\"/><circle cx=\"38\" cy=\"30\" r=\"2.6\" fill=\"#1C2F6B\" stroke=\"none\"/><path d=\"M29 39l3 4 3-4\"/></g></svg>"},
  {"name": "Balık", "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" role=\"img\" aria-label=\"Balık\"><circle cx=\"32\" cy=\"32\" r=\"29\" fill=\"#A9D8EC\" stroke=\"#1C2F6B\" stroke-width=\"3\"/><g fill=\"none\" stroke=\"#1C2F6B\" stroke-width=\"3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path fill=\"#FFFFFF\" d=\"M13 32q13-18 30 0-17 18-30 0zM43 32l10-9v18z\"/><circle cx=\"23\" cy=\"29\" r=\"2.6\" fill=\"#1C2F6B\" stroke=\"none\"/><path d=\"M31 25q5 7 0 14\"/></g></svg>"},
  {"name": "Kaktüs", "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" role=\"img\" aria-label=\"Kaktüs\"><circle cx=\"32\" cy=\"32\" r=\"29\" fill=\"#BFE3C3\" stroke=\"#1C2F6B\" stroke-width=\"3\"/><g fill=\"none\" stroke=\"#1C2F6B\" stroke-width=\"3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path fill=\"#6FB583\" d=\"M27 43V18q5-7 10 0v25z\"/><path d=\"M27 33q-10 0-10-10M37 29q10 0 10-9\"/><path fill=\"#E58A5F\" d=\"M21 43h22l-4 11H25z\"/></g></svg>"},
  {"name": "Roket", "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" role=\"img\" aria-label=\"Roket\"><circle cx=\"32\" cy=\"32\" r=\"29\" fill=\"#F5B7AE\" stroke=\"#1C2F6B\" stroke-width=\"3\"/><g fill=\"none\" stroke=\"#1C2F6B\" stroke-width=\"3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path fill=\"#FFFFFF\" d=\"M32 11q14 13 8 33H24q-6-20 8-33z\"/><circle cx=\"32\" cy=\"27\" r=\"5\"/><path d=\"M24 35l-8 12 9-2M40 35l8 12-9-2M29 50v5M35 50v5\"/></g></svg>"},
  {"name": "Hayalet", "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" role=\"img\" aria-label=\"Hayalet\"><circle cx=\"32\" cy=\"32\" r=\"29\" fill=\"#B9C6E8\" stroke=\"#1C2F6B\" stroke-width=\"3\"/><g fill=\"none\" stroke=\"#1C2F6B\" stroke-width=\"3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path fill=\"#FFFFFF\" d=\"M17 50V30q1-17 15-17t15 17v20l-7-5-8 6-8-6z\"/><circle cx=\"26\" cy=\"29\" r=\"2.6\" fill=\"#1C2F6B\" stroke=\"none\"/><circle cx=\"38\" cy=\"29\" r=\"2.6\" fill=\"#1C2F6B\" stroke=\"none\"/><ellipse cx=\"32\" cy=\"38\" rx=\"3\" ry=\"4\"/></g></svg>"},
  {"name": "Çay", "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" role=\"img\" aria-label=\"Çay\"><circle cx=\"32\" cy=\"32\" r=\"29\" fill=\"#F8CFA0\" stroke=\"#1C2F6B\" stroke-width=\"3\"/><g fill=\"none\" stroke=\"#1C2F6B\" stroke-width=\"3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path fill=\"#C2472F\" d=\"M22 24h20q-8 10 0 22H22q8-12 0-22z\"/><path d=\"M15 50h34M28 18q-4-4 0-8M37 18q-4-4 0-8\"/></g></svg>"},
  {"name": "Kalem", "svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\" role=\"img\" aria-label=\"Kalem\"><circle cx=\"32\" cy=\"32\" r=\"29\" fill=\"#F4E27A\" stroke=\"#1C2F6B\" stroke-width=\"3\"/><g fill=\"none\" stroke=\"#1C2F6B\" stroke-width=\"3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path fill=\"#FFFFFF\" d=\"M18 46l3-11 22-22 9 9-22 22z\"/><path d=\"M37 19l9 9M21 35l9 9\"/><circle cx=\"19\" cy=\"45\" r=\"2.6\" fill=\"#1C2F6B\" stroke=\"none\"/></g></svg>"}
]
function roomParams(mode: "create" | "join", name: string, code?: string, avatarIndex = 0, settings?: {duration:string;wheel:string;playerLimit:string;roundLimit:string}) {
  const params = new URLSearchParams({ mode, name: name.trim() || "Oyuncu", avatar: String(avatarIndex) })
  if (mode === "join" && code) params.set("code", code.replace(/\s/g, ""))
  if (mode === "create" && settings) Object.entries(settings).forEach(([key,value]) => params.set(key,value))
  return params
}

function sayfaCevir(eski: HTMLElement, yeni: HTMLElement) {
  const tema = document.getElementById("notebook-theme") as HTMLStyleElement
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
    try { window.SESLER?.gonder?.() } catch { /* Ses isteğe bağlı. */ }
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
  const kopya = eski.cloneNode(true) as HTMLElement;
  const yazilan = eski.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input,select");
  kopya.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input,select").forEach((e, i) => e.value = yazilan[i].value);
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
  const ayar: KeyframeAnimationOptions = { duration: 1100, easing: "cubic-bezier(.65,0,.35,1)", fill: "both" };
  const hareketler = [
    yaprak.animate([{ transform: "rotateY(0deg)" }, { transform: "rotateY(-105deg)" }], ayar),
    golge.animate([{ opacity: 0 }, { opacity: .8 }], ayar),
    yeni.animate([{ opacity: .4, transform: "scale(.97)" }, { opacity: 1, transform: "scale(1)" }],
      { duration: 1100, easing: ayar.easing })
  ];
  // Kopya ekrana çizilmeden başlamasın (ilk karede takılmayı önler)
  hareketler.forEach(h => h.pause());
  requestAnimationFrame(() => requestAnimationFrame(() => hareketler.forEach(h => h.play())));
  const temizle = () => {
    sahne.remove()
    yeni.style.cssText = oncekiStil
    bitir()
  }
  Promise.allSettled(hareketler.map(h => h.finished)).then(temizle)
}

export default function App() {
  const [exitNotice, setExitNotice] = useState(() => {
    try { return sessionStorage.getItem("isimSehirExitNotice") || "" } catch { return "" }
  })
  useEffect(() => {
    if (!exitNotice) return
    try { sessionStorage.removeItem("isimSehirExitNotice") } catch {}
    const timer = window.setTimeout(() => setExitNotice(""), 5000)
    return () => window.clearTimeout(timer)
  }, [exitNotice])
  const [recentName] = useState(() => {
    try { return (localStorage.getItem("isimSehirName") || "").slice(0, 18) } catch { return "" }
  })
  const [hostName, setHostName] = useState(recentName)
  const [guestName, setGuestName] = useState(recentName)
  const [joinCode, setJoinCode] = useState(() => {
    try {
      const p = new URLSearchParams(window.location.search)
      return (p.get("code") || p.get("join") || p.get("oda") || "").replace(/\D/g, "").slice(0, 6)
    } catch { return "" }
  })
  const [joining, setJoining] = useState(() => joinCode.length > 0)
  const [avatar, setAvatar] = useState(() => {
    try {
      const n = Number(localStorage.getItem("isimSehirAvatar"))
      return Number.isFinite(n) ? ((Math.trunc(n) % avatars.length) + avatars.length) % avatars.length : 0
    } catch { return 0 }
  })
  const [error, setError] = useState("")
  const [duration, setDuration] = useState("120")
  const [wheel, setWheel] = useState("on")
  const [playerLimit, setPlayerLimit] = useState("4")
  const [roundLimit, setRoundLimit] = useState("5")

  const chooseName = (setter: (value: string) => void) => {
    if (recentName) setter(recentName)
  }

  const busy = useRef(false)
  const [pending,setPending] = useState<"create"|"join"|null>(null)
  const [errorMode,setErrorMode] = useState<"create"|"join">("join")
  const enterRoom = async (mode: "create"|"join", params: URLSearchParams) => {
    if (busy.current) return
    busy.current = true
    setError("")
    setErrorMode(mode)
    setPending(mode)
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    try {
      if (!window.prepareRoom) throw new Error("Oda yüklenemedi. Sayfayı yenile.")
      await window.prepareRoom(params)
    } catch (e) {
      busy.current = false
      setPending(null)
      setError(e instanceof Error ? e.message : "Odaya girilemedi. Tekrar dene.")
      window.SESLER?.hata()
      return
    }
    history.replaceState(null,"","/oyun")
    sayfaCevir(document.getElementById("root")!, document.getElementById("room-pages")!)
  }
  const create = () => enterRoom("create",roomParams("create", hostName, undefined, avatar, {duration,wheel,playerLimit,roundLimit}))

  const join = () => {
    if (busy.current) return
    setErrorMode("join")
    const code = joinCode.trim()
    if (!/^\d{6}$/.test(code)) {
      setError("6 haneli oda kodunu gir.")
      window.SESLER?.hata()
      return
    }
    enterRoom("join",roomParams("join", guestName, code, avatar))
  }

  const avatarPicker = () => (
    <>
      <div className="paper-row"><span>Avatarını seç</span><span aria-live="polite">{avatars[avatar]?.name}</span></div>
      <div className="notebook-avatars">
        {avatars.map((item,i)=>(
          <button key={i} type="button" aria-label={item.name} aria-pressed={avatar===i} title={item.name}
            onClick={()=>{setAvatar(i);try{localStorage.setItem("isimSehirAvatar",String(i))}catch{}}}
            dangerouslySetInnerHTML={{__html:item.svg}}/>
        ))}
      </div>
    </>
  )

  return (
    <main className="notebook-menu" inert={!!pending} aria-busy={!!pending}>
      <header className="notebook-heading">
        <h1>İsim Şehir</h1>
        <button type="button" className="recent-name" data-sound-toggle ref={el=>{if(el)window.SESLER?.sync()}} aria-label="Sesi Kapat"><svg className="sound-ink" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#1C2F6B" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 9h4l5-4v14l-5-4H3zM15 9q3 3 0 6M18 6q6 6 0 12"/></svg></button>
        <p role="status">{exitNotice || "Kelime bul, puan topla, arkadaşlarınla yarış."}</p>
        <div className="letter-tiles" aria-hidden="true"><span>A</span><span>K</span><span>?</span></div>
      </header>
      <nav className="notebook-tabs" aria-label="Oda işlemleri">
        {["Oda Kur","Odaya Katıl"].map((label,i)=>(
          <button key={label} type="button" aria-pressed={joining===Boolean(i)} onClick={()=>setJoining(Boolean(i))}>{label}</button>
        ))}
      </nav>
      <section className="notebook-grid">
        <div className={"paper-card create-card "+(joining?"mobile-hidden":"")}>
          <div className="paper-heading"><h2><Gamepad2 size={23}/> Oda Kur</h2>
            {recentName && <button className="recent-name" onClick={()=>chooseName(setHostName)}>Son ad: {recentName}</button>}
          </div>
          <label htmlFor="notebook-host">Oyuncu adı</label>
          <input id="notebook-host" value={hostName} onChange={e=>setHostName(e.target.value)} onKeyDown={e=>e.key==="Enter"&&create()} maxLength={18} placeholder="Adını yaz"/>
          {avatarPicker()}
          <div className="notebook-settings">
            {[
              ["Tur süresi", duration, setDuration, [["30","30 sn"],["60","60 sn"],["90","90 sn"],["120","120 sn"],["180","180 sn"]]],
              ["Çark", wheel, setWheel, [["on","Açık"],["off","Kapalı"]]],
              ["Oyuncu", playerLimit, setPlayerLimit, [["2","2 Oyuncu"],["3","3 Oyuncu"],["4","4 Oyuncu"],["5","5 Oyuncu"],["6","6 Oyuncu"],["7","7 Oyuncu"],["8","8 Oyuncu"],["9","9 Oyuncu"],["10","10 Oyuncu"]]],
              ["Tur sayısı", roundLimit, setRoundLimit, [["3","3 Tur"],["5","5 Tur"],["10","10 Tur"]]],
            ].map(([label,value,setter,options])=>(
              <label key={label as string}>{label as string}
                <select value={value as string} onChange={e=>(setter as (v:string)=>void)(e.target.value)}>
                  {(options as string[][]).map(([v,t])=><option key={v} value={v}>{t}</option>)}
                </select>
              </label>
            ))}
          </div>
          {error && errorMode==="create" && <p role="alert" className="paper-error">{error}</p>}
          <button className="paper-button primary" disabled={!!pending} onClick={create}>{pending==="create" ? "Oda hazırlanıyor..." : <>Oda Oluştur <ArrowRight size={19}/></>}</button>
        </div>
        <div className={"join-column "+(!joining?"mobile-hidden":"")}>
          <div className="paper-card">
            <div className="paper-heading"><h2><Users size={23}/> Odaya Katıl</h2>
              {recentName && <button className="recent-name" onClick={()=>chooseName(setGuestName)}>Son ad: {recentName}</button>}
            </div>
            <label htmlFor="notebook-guest">Oyuncu adı</label>
            <input id="notebook-guest" value={guestName} onChange={e=>setGuestName(e.target.value)} maxLength={18} placeholder="Adını yaz"/>
            <label htmlFor="notebook-code">Oda kodu</label>
            <input id="notebook-code" className="code-field" value={joinCode} onChange={e=>setJoinCode(e.target.value.replace(/\D/g,"").slice(0,6))}
              onKeyDown={e=>e.key==="Enter"&&join()} inputMode="numeric" placeholder="6 haneli kod"/>
            {avatarPicker()}
            {error && errorMode==="join" && <p role="alert" className="paper-error">{error}</p>}
            <button className="paper-button" disabled={!!pending} onClick={join}>{pending==="join" ? "Oda hazırlanıyor..." : <>Odaya Katıl <ArrowRight size={19}/></>}</button>
          </div>
          <aside className="paper-card scoring-card">
            <h2>Puanlama</h2>
            {[
              {Icon:Check,label:"Benzersiz doğru cevap",score:"10 puan",color:"correct"},
              {Icon:Copy,label:"Aynı cevap",score:"10 puan paylaşılır",color:"shared"},
              {Icon:X,label:"Boş veya geçersiz",score:"0 puan",color:"wrong"},
            ].map(({Icon,label,score,color})=>(
              <div key={label} className="scoring-row"><Icon size={18} className={color}/><span>{label}</span><strong className={color}>{score}</strong></div>
            ))}
          </aside>
        </div>
      </section>
    </main>
  )
}
