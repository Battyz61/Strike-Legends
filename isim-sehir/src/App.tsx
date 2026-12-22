import { useState } from "react"
import { ArrowRight, Gamepad2, Users, Copy, Check, X } from "lucide-react"

const avatars = [
  { name: "Nova", bg: "#6d5dfc", fg: "#d9d5ff", shape: "M24 8a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm-11 28c1-7 5-10 11-10s10 3 11 10" },
  { name: "Pulse", bg: "#14b8a6", fg: "#bffcf2", shape: "M24 7l3 11 10 3-10 3-3 12-3-12-10-3 10-3z" },
  { name: "Vega", bg: "#f97316", fg: "#ffe0c2", shape: "M24 7l4 8 9 1-7 6 2 9-8-5-8 5 2-9-7-6 9-1z" },
  { name: "Orbit", bg: "#06b6d4", fg: "#c8f8ff", shape: "M24 7a17 17 0 1 0 0 34 17 17 0 0 0-0-34Zm0 7a10 10 0 1 1 0 20 10 10 0 0 1 0-20Z" },
  { name: "Flux", bg: "#e11d48", fg: "#ffd0db", shape: "M14 13h20l-3 22H17zM18 9h12M20 18h8M20 24h8" },
  { name: "Echo", bg: "#8b5cf6", fg: "#e9ddff", shape: "M11 24c0-8 6-14 13-14s13 6 13 14-6 14-13 14-13-6-13-14Zm7 0h12M24 17v14" },
  { name: "Lumen", bg: "#eab308", fg: "#fff2ad", shape: "M24 6l3 12 11 6-11 6-3 12-3-12-11-6 11-6z" },
  { name: "Astra", bg: "#3b82f6", fg: "#d9e9ff", shape: "M24 7l3 8 8 3-8 3-3 8-3-8-8-3 8-3z" },
]
function goToGame(mode: "create" | "join", name: string, code?: string, avatarIndex = 0, settings?: {duration:string;wheel:string;playerLimit:string;roundLimit:string}) {
  const params = new URLSearchParams({ mode, name: name.trim() || "Oyuncu", avatar: String(avatarIndex) })
  if (mode === "join" && code) params.set("code", code.replace(/\s/g, ""))
  if (mode === "create" && settings) Object.entries(settings).forEach(([key,value]) => params.set(key,value))
  window.location.href = new URL(`legacy.html?${params.toString()}`, window.location.href).href
}

export default function App() {
  const [recentName] = useState(() => {
    try { return (localStorage.getItem("isimSehirName") || "").slice(0, 18) } catch { return "" }
  })
  const [hostName, setHostName] = useState(recentName)
  const [guestName, setGuestName] = useState(recentName)
  const [joinCode, setJoinCode] = useState(() => {
    try {
      const p = new URLSearchParams(window.location.search)
      return (p.get("code") || p.get("join") || "").replace(/\D/g, "").slice(0, 6)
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

  const create = () => {
    setError("")
    goToGame("create", hostName, undefined, avatar, {duration,wheel,playerLimit,roundLimit})
  }

  const join = () => {
    const code = joinCode.trim()
    if (!/^\d{6}$/.test(code)) {
      setError("6 haneli oda kodunu gir.")
      return
    }
    goToGame("join", guestName, code, avatar)
  }

  return (
    <main className="notebook-menu">
      <header className="notebook-heading">
        <h1>İsim Şehir</h1>
        <p>Kelime bul, puan topla, arkadaşlarınla yarış.</p>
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
          <div className="paper-row"><span>Avatarını seç</span><span>{avatars[avatar]?.name}</span></div>
          <div className="notebook-avatars">
            {avatars.map((item,i)=>(
              <button key={item.name} type="button" aria-label={item.name} aria-pressed={avatar===i} title={item.name}
                onClick={()=>{setAvatar(i);try{localStorage.setItem("isimSehirAvatar",String(i))}catch{}}}>
                <svg viewBox="0 0 48 48" aria-hidden="true">
                  <circle cx="24" cy="24" r="22" fill={item.bg}/>
                  <path d={item.shape} fill="none" stroke={item.fg} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              </button>
            ))}
          </div>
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
          <button className="paper-button primary" onClick={create}>Oda Oluştur <ArrowRight size={19}/></button>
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
            {error&&<p role="alert" className="paper-error">{error}</p>}
            <button className="paper-button" onClick={join}>Odaya Katıl <ArrowRight size={19}/></button>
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
