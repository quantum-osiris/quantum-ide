import s from "./dark.module.css"

const colors=["#6df9df","#75d9ff","#a39dff","#ffbd76"]
export function Interferometer({ pair }: {pair:number}) {
  const y=[41,111,181,251]
  return <svg viewBox="0 0 570 290" width="100%" role="img" aria-label="Ideal matched outputs. The first three ports gain probability together as the interaction increases.">
    <defs>
      <radialGradient id="field"><stop stopColor="#214263" stopOpacity=".66"/><stop offset="1" stopColor="#0c1825" stopOpacity="0"/></radialGradient>
      <pattern width="21" height="21" id="grid" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".8" fill="#456480" opacity=".4"/></pattern>
      <filter id="haze" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="5"/></filter>
    </defs>
    <rect width="100%" height="100%" fill="url(#grid)"/>
    <ellipse cx="248" cy="146" rx="234" ry="144" fill="url(#field)"/>
    {[48,75,101,123].map(r=><circle key={r} cx="248" cy="146" r={r} stroke="#6191aa" opacity=".24" fill="none" strokeDasharray="2 5"/>)}
    {y.map((h,i)=>{
      const p=i===3?1-pair:pair/3
      const d="M62 146 C140 146 133 "+h+" 220 "+h+" S314 146 365 146 C415 146 398 "+h+" 461 "+h
      return <g key={h}>
        <path d={d} fill="none" stroke={colors[i]} strokeWidth="7" opacity=".33" filter="url(#haze)"/>
        <path d={d} fill="none" stroke={colors[i]} strokeWidth="1.5" opacity=".71"/>
        <path d={d} fill="none" stroke={colors[i]} strokeWidth="3" strokeLinecap="round" strokeDasharray="2 7 2 135" strokeDashoffset={32*i} className={s.dash}/>
        <circle cx="220" cy={h} r="4" fill={colors[i]}/>
        <circle cx="461" cy={h} r={6+Math.sqrt(p)*20} fill={colors[i]} opacity={p>0?.7:0} filter="url(#haze)"/>
        <circle cx="461" cy={h} r={6+Math.sqrt(p)*12} fill="#0b141e" stroke={colors[i]} strokeWidth="1.2"/>
        <circle cx="461" cy={h} r={Math.sqrt(p)*12} fill={colors[i]}/>
        <text x="496" y={h-6} fill={colors[i]} fontSize="14" fontFamily="monospace">{i} · {i}</text>
        <text x="496" y={h+15} fontSize="17" fontFamily="monospace" fill="#effaff">{(p*100).toFixed(1)}%</text>
      </g>
    })}
    <path d="M12 132 Q37 132 62 146 M12 160 Q37 160 62 146" stroke="#9fdac9" fill="none"/>
    <circle cx="12" cy="132" r="6" fill="#6df9df"/><circle cx="12" cy="160" r="6" fill="#b69fff"/>
    {[62,365].map(x=><rect key={x} x={x-7} y={139} width="14" height="14" transform={"rotate(45 "+x+" 146)"} fill="#152c42" stroke="#bbf6fc"/>)}
    <g transform="translate(237 146)">
      <circle r="26" fill="#0a1628" stroke="#6192af"/>
      <path d="M0 -26 A26 26 0 0 1 0 26" stroke="#6df9df" fill="none" strokeWidth="4" pathLength="1" strokeDasharray={Math.acos(Math.max(-1,1-8*pair/3))/Math.PI+" 2"}/>
      <text textAnchor="middle" y="7" fill="#e5fffa" fontSize="26" fontStyle="italic">χ</text>
    </g>
  </svg>
}
