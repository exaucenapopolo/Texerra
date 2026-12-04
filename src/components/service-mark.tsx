import { useEffect, useState } from "react";

type MarkSize = "compact" | "standard" | "large";
const SIZE_CLASSES: Record<MarkSize,{box:string;logo:string}> = {
  compact:{box:"h-8 w-8 rounded-[10px]",logo:"h-[18px] w-[18px]"},
  standard:{box:"h-10 w-10 rounded-[12px]",logo:"h-[22px] w-[22px]"},
  large:{box:"h-12 w-12 rounded-[14px]",logo:"h-[26px] w-[26px]"},
};

export function SimCardGlyph({className=""}:{className?:string}) {
  return <svg viewBox="0 0 24 24" className={className} fill="none" aria-hidden="true">
    <path d="M8.2 3.25h6.05l4.5 4.5v11A1.75 1.75 0 0 1 17 20.5H8.2a1.75 1.75 0 0 1-1.75-1.75V5A1.75 1.75 0 0 1 8.2 3.25Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"/>
    <path d="M14.25 3.5V8h4.25" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"/>
    <rect x="8.7" y="11" width="6.6" height="6" rx="1.15" fill="currentColor" opacity="0.12"/>
    <path d="M8.7 13h6.6M10.9 11v6M13.1 11v6" stroke="currentColor" strokeWidth="0.9" opacity="0.72"/>
  </svg>;
}

function SimCardArtwork() {
  return <svg viewBox="0 0 48 48" className="h-7 w-7" fill="none" aria-hidden="true">
    <path d="M16.3 5.5h11.1l9.1 9.1v21.1a3.3 3.3 0 0 1-3.3 3.3H14.8a3.3 3.3 0 0 1-3.3-3.3V8.8a3.3 3.3 0 0 1 3.3-3.3Z" fill="#FBF8F1" stroke="#9B775D" strokeWidth="1.45" strokeLinejoin="round"/>
    <path d="M27.4 5.8v8.9h8.8" stroke="#9B775D" strokeWidth="1.4" strokeLinejoin="round"/>
    <rect x="17" y="20" width="14" height="12.5" rx="2.1" fill="#EFE3D6" stroke="#B95634" strokeWidth="1.25"/>
    <path d="M17.2 24.2h13.6M21.7 20.2v12.1M26.2 20.2v12.1" stroke="#B95634" strokeWidth="0.95" opacity="0.7"/>
    <path d="M17 36h14" stroke="#9B775D" strokeWidth="1.25" strokeLinecap="round"/>
  </svg>;
}

export function ServiceMark({src,sources,label,size="standard"}:{
  src?:string|null;sources?:string[];label:string;size?:MarkSize;
}) {
  const candidates=sources?.length ? sources : src ? [src] : [];
  const [imageIndex,setImageIndex]=useState(0);
  const sourceKey=candidates.join("|");
  const classes=SIZE_CLASSES[size];
  useEffect(()=>setImageIndex(0),[sourceKey]);
  const current=candidates[imageIndex] ?? null;
  return <div className={"service-mark "+classes.box+" flex shrink-0 items-center justify-center overflow-hidden"} role="img" aria-label={label}>
    {current ? <img key={current} src={current} alt="" aria-hidden="true" loading="lazy" referrerPolicy="no-referrer" className={classes.logo+" object-contain"} onError={()=>setImageIndex(i=>Math.min(i+1,candidates.length))}/> : <SimCardArtwork/>}
  </div>;
}
