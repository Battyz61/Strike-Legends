import { useMemo, useState } from "react"
import { ArrowRight, Gamepad2, Users, MoonStar, Copy, Check, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"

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
  const [hostName, setHostName] = useState("")
  const [guestName, setGuestName] = useState("")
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

  const recentName = useMemo(() => {
    try { return localStorage.getItem("isimSehirName") || "" } catch { return "" }
  }, [])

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
    <main className="istanbul-night relative min-h-screen overflow-hidden text-white selection:bg-violet-500/30">
      <style>{`.istanbul-night {
  isolation:isolate;
  display:grid;
  align-items:center;
  min-height:100svh;
  background:radial-gradient(ellipse at 74% 12%,#35306488,transparent 47%),linear-gradient(#080d22,#191b42 55%,#4b3c72 83%,#0a1025);
}
.istanbul-night > .z-10 {width:100%}
.istanbul-night::before,.istanbul-night::after{
  content:"";position:fixed;inset:0;pointer-events:none;
}
.istanbul-night::before{
  background:
    radial-gradient(circle at 14% 35%,#faf2cf 1px,transparent 1.7px) 0 0/257px 229px,
    radial-gradient(circle at 74% 12%,#d1d7ffae .8px,transparent 1.3px) 0 0/119px 137px,
    radial-gradient(circle at 22% 85%,#dec2ff80 .7px,transparent 1.4px) 0 0/181px 93px,
    radial-gradient(circle at 66% 41%,#c5ceff85 .7px,transparent 1.2px) 0 0/87px 167px;
}
.istanbul-night::after{
  top:auto;height:max(350px,27.7778vw);transform:scaleX(-1);
  background:radial-gradient(ellipse 14% 46% at 63.1% 38.8%,#29234c 44%,transparent 100%),linear-gradient(180deg,#101638 0%,#171938b8 30%,#14173566 65%,#04092388),url('/bogaz.svg') center bottom/cover no-repeat;
  mask-image:linear-gradient(transparent,rgba(0,0,0,.28) 51%,#000 69%);
}
@media(max-width:1024px){
  .istanbul-night::after{background-size:cover;background-position:80% bottom}
}
@media(min-width:1100px) and (min-height:960px){
  .istanbul-night{padding-bottom:4vh}
}
@media(min-width:768px) and (max-height:810px){
  .istanbul-night > .z-10 {padding-block:12px}
  .istanbul-night > .z-10 > header{min-height:210px}
}`}</style>
      <div className="relative z-10 mx-auto max-w-[1080px] px-3 py-3 sm:px-6 sm:py-7">
        <header className="relative isolate flex min-h-[172px] flex-col justify-center overflow-hidden rounded-[24px] border border-[#494275] bg-[#151738] px-5 sm:min-h-[246px] sm:px-10">
          <div aria-hidden="true" className="absolute inset-0 -z-10 bg-[url('/bogaz.svg')] bg-[length:auto_100%] bg-[position:67%_center] bg-no-repeat sm:bg-right" />
          <div className="absolute inset-0 -z-10 bg-[linear-gradient(90deg,#151738_15%,#151738bf_38%,transparent_70%)] sm:bg-[linear-gradient(90deg,#151738_19%,#151738c9_35%,transparent_63%)]" />
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[.16em] text-[#ffdda2]">
            <MoonStar size={16} /> Kelime oyunu
          </div>
          <h1 className="mb-3 mt-5 text-[clamp(36px,9vw,80px)] font-black leading-none tracking-[-.06em] text-white drop-shadow-lg">
            İsim <span className="text-[#ffdda2]">Şehir</span>
          </h1>
          <p className="text-xs font-medium text-indigo-100 sm:text-base">Kelime bul, puan topla.<br/>Arkadaşlarınla yarış.</p>
        </header>
        <nav aria-label="Oda işlemleri" className="mt-3 flex rounded-2xl border border-white/10 bg-[#11152a] p-1 md:hidden">
          {['Oda Kur','Odaya Katıl'].map((label,i)=>(
            <button key={label} type="button" aria-pressed={joining === Boolean(i)}
              onClick={()=>setJoining(Boolean(i))}
              className="h-11 flex-1 rounded-xl text-sm font-bold text-indigo-200 aria-pressed:bg-[#5942be] aria-pressed:text-white">{label}</button>
          ))}
        </nav>
        <section className="mt-3 grid items-start gap-4 sm:mt-5 md:grid-cols-[1.17fr_1fr]">
          <Card className={`rounded-[22px] border-[#343453] bg-[#12152b] p-4 sm:p-6 ${joining?'hidden md:block':''}`}>
            <div className="mb-4 flex items-center justify-between gap-2">
              <div className="grid grid-cols-[auto_1fr] items-center gap-x-3">
                <div className="row-span-2 grid size-11 max-sm:row-span-1 place-items-center rounded-2xl border border-violet-400/20 bg-violet-500/10">
                  <Gamepad2 className="size-6 text-violet-300" />
                </div>
                <h2 className="text-xl font-bold leading-6 tracking-tight">Oda Kur</h2>
                <p className="col-start-2 text-[13px] leading-5 text-[#b7bfdc] max-sm:hidden">Ayarları seç, arkadaşlarını çağır.</p>
              </div>
              {recentName && (
                <button onClick={() => chooseName(setHostName)} className="max-w-[96px] truncate text-xs text-violet-300 hover:text-white">
                  Son ad: {recentName}
                </button>
              )}
            </div>

            <input
              value={hostName}
              onChange={e => setHostName(e.target.value)}
              onKeyDown={e => e.key === "Enter" && create()}
              maxLength={18}
              aria-label="Oyuncu adın" placeholder="Oyuncu adın"
              className="h-12 w-full rounded-2xl border border-white/10 bg-[#0b0f21] px-4 text-sm outline-none transition focus:border-violet-400/60 focus:ring-4 focus:ring-violet-500/10"
            />

            <div className="mt-4 flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-widest text-[#b7bfdc]">Avatarını seç</span>
              <span className="max-w-[96px] truncate text-xs text-violet-300">{avatars[avatar]?.name}</span>
            </div>
            <div className="mt-2 grid grid-cols-8 gap-1.5">
              {avatars.map((item, i) => (
                <button key={item.name} type="button" onClick={() => { setAvatar(i); try { localStorage.setItem("isimSehirAvatar", String(i)) } catch {} }} aria-label={item.name} aria-pressed={avatar === i} title={item.name}
                  className={`aspect-square rounded-xl border p-1 transition ${avatar === i ? "border-violet-300 bg-violet-500/20 shadow-[0_0_18px_rgba(124,92,255,.25)] scale-[1.03]" : "border-white/10 bg-white/[.025] hover:border-white/20"}`}>
                  <svg viewBox="0 0 48 48" aria-hidden="true" className="size-full rounded-lg">
                    <circle cx="24" cy="24" r="22" fill={item.bg} />
                    <path d={item.shape} fill="none" stroke={item.fg} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              ))}
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3">
              {[
                ["Tur süresi", duration, setDuration, [["30","30 sn"],["60","60 sn"],["90","90 sn"],["120","120 sn"],["180","180 sn"]]],
                ["Çark", wheel, setWheel, [["on","Açık"],["off","Kapalı"]]],
                ["Oyuncu", playerLimit, setPlayerLimit, [["2","2 Oyuncu"],["3","3 Oyuncu"],["4","4 Oyuncu"],["5","5 Oyuncu"],["6","6 Oyuncu"],["7","7 Oyuncu"],["8","8 Oyuncu"],["9","9 Oyuncu"],["10","10 Oyuncu"]]],
                ["Tur sayısı", roundLimit, setRoundLimit, [["3","3 Tur"],["5","5 Tur"],["10","10 Tur"]]],
              ].map(([label,value,setter,options]) => (
                <label key={label as string} className="min-w-0">
                  <span className="block text-[10px] font-black uppercase tracking-[.16em] text-[#b7bfdc]">{label as string}</span>
                  <select value={value as string} onChange={e => (setter as (v:string)=>void)(e.target.value)}
                    className="mt-1 h-10 w-full rounded-xl border border-white/10 bg-[#0b0f21] px-2 text-xs text-white outline-none focus:border-violet-400/60">
                    {(options as string[][]).map(([v,t]) => <option key={v} value={v}>{t}</option>)}
                  </select>
                </label>
              ))}
            </div>

            <Button onClick={create} className="mt-5 h-12 w-full rounded-2xl bg-gradient-to-r from-[#7051e8] to-[#9043da] font-black shadow-[0_12px_35px_rgba(124,92,255,.22)] hover:from-violet-500 hover:to-[#9e5bde]">
              Oda Oluştur <ArrowRight className="ml-1 size-4" />
            </Button>
          </Card>

          <div className={joining?'':'hidden md:block'}>
          <Card className="rounded-[22px] border-[#284155] bg-[#10182b] p-4 sm:p-6">
            <div className="mb-4 flex items-center justify-between gap-2">
              <div className="grid grid-cols-[auto_1fr] items-center gap-x-3">
                <div className="row-span-2 grid size-11 max-sm:row-span-1 place-items-center rounded-2xl border border-cyan-400/20 bg-cyan-500/10">
                  <Users className="size-6 text-cyan-300" />
                </div>
                <h2 className="text-xl font-bold leading-6 tracking-tight">Odaya Katıl</h2>
                <p className="col-start-2 text-[13px] leading-5 text-[#b7bfdc] max-sm:hidden">Davet kodunla oyuna gir.</p>
              </div>
              {recentName && (
                <button onClick={() => chooseName(setGuestName)} className="max-w-[96px] truncate text-xs text-cyan-300 hover:text-white">
                  Son ad: {recentName}
                </button>
              )}
            </div>

            <input value={guestName} onChange={e => setGuestName(e.target.value)} maxLength={18} aria-label="Oyuncu adın" placeholder="Oyuncu adın"
              className="h-12 w-full rounded-2xl border border-white/10 bg-[#0b0f21] px-4 text-sm outline-none transition focus:border-cyan-400/60 focus:ring-4 focus:ring-cyan-500/10" />
            <input value={joinCode} onChange={e => setJoinCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              onKeyDown={e => e.key === "Enter" && join()} inputMode="numeric" aria-label="6 haneli oda kodu" placeholder="6 haneli oda kodu"
              className="mt-3 h-12 w-full rounded-2xl border border-white/10 bg-[#0b0f21] px-4 text-sm tracking-[.25em] outline-none transition focus:border-cyan-400/60 focus:ring-4 focus:ring-cyan-500/10" />

            {error && <div className="mt-3 rounded-xl border border-rose-400/20 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{error}</div>}

            <Button onClick={join} variant="secondary" className="mt-5 h-12 w-full rounded-2xl border border-cyan-300/15 bg-cyan-500/10 font-black text-cyan-100 hover:bg-cyan-500/15">
              Odaya Katıl <ArrowRight className="ml-1 size-4" />
            </Button>
          </Card>
          <aside className="mt-4 rounded-[22px] border border-[#30304e] bg-[#11142a] p-5 sm:px-6 sm:py-4">
            <h2 className="mb-2 text-lg font-bold">Puanlama</h2>
            {[
              {Icon: Check, label: "Benzersiz doğru cevap", score: "10 puan", color: "text-teal-300"},
              {Icon: Copy, label: "Aynı cevap", score: "10 puan paylaşılır", color: "text-[#ffdda2]"},
              {Icon: X, label: "Boş veya geçersiz", score: "0 puan", color: "text-rose-300"},
            ].map(({Icon,label,score,color})=>(
              <div key={label} className="flex items-center gap-2 border-t border-white/10 py-2 text-xs text-indigo-100 last:pb-0 sm:text-sm">
                <Icon size={16} className={color} />{label}
                <strong className={`ml-auto text-right ${color}`}>{score}</strong>
              </div>
            ))}
          </aside>
          </div>
        </section>
      </div>
    </main>
  )
}
