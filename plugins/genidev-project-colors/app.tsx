import {createPortal} from 'react-dom';
import {watchMenuExit,watchPickerEscape} from './menu-lifecycle';
import {projectSurfaces} from './project-surfaces';
import {useCallback,useEffect,useId,useLayoutEffect,useMemo,useRef,useState} from 'react';
const FLY_GAP=4,FLY_EDGE=8;
import {experimental_Icon as Icon,definePluginApp,useRpc,useRealtime,useSettings,experimental_useSidebarThreads} from '@get-bb/plugin-sdk/app';
import type {rpcContract} from './server';
import {FULL_WIDTH_SETTING,PALETTE,settingsSwatches,type ProjectColor} from './palette';
import {fromHsv,hex,toHsv} from './color';
import {LANGUAGE_SETTING,STRINGS,resolveLanguage,saveErrorText} from './strings';
import {decorateProjects,UNDERLINE_ATTRIBUTE} from './decoration';
import './style.css';
const useStrings=()=>STRINGS[resolveLanguage(useSettings().values?.[LANGUAGE_SETTING],navigator.language)];
function useColors(){
 const {projects:catalog}=experimental_useSidebarThreads();const catalogKey=catalog.map(p=>p.id+':'+p.name).join('|');
 const rpc=useRpc<typeof rpcContract>();const[projects,setProjects]=useState<ProjectColor[]>([]);const[error,setError]=useState('');const[recent,setRecent]=useState<string[]>([]);
 const refresh=useCallback(()=>{rpc.call('state').then(s=>{setProjects(s.projects);setRecent(s.recent);setError('');}).catch(e=>setError(String(e)));},[rpc]);
 useEffect(refresh,[refresh,catalogKey]);useRealtime('changed',refresh);
 return {projects,recent,error,rpc,refresh};
}
function Colors(){
 const t=useStrings();
 const{projects,recent,rpc,refresh}=useColors();const fullWidth=useSettings().values?.[FULL_WIDTH_SETTING]===true;
 useEffect(()=>{const root=document.documentElement;if(fullWidth)root.setAttribute(UNDERLINE_ATTRIBUTE,'full');else root.removeAttribute(UNDERLINE_ATTRIBUTE);return()=>root.removeAttribute(UNDERLINE_ATTRIBUTE);},[fullWidth]);
 const[surface,setSurface]=useState<{id:string;host:HTMLElement}|null>(null);const[created,setCreated]=useState<string|null>(null);const baseline=useRef<{ids:Set<string>;time:number}|null>(null);const current=useRef(projects);current.current=projects;
 useEffect(()=>{const send=()=>document.dispatchEvent(new CustomEvent('pc:state',{detail:projects}));send();document.addEventListener('pc:ready',send);return()=>document.removeEventListener('pc:ready',send);},[projects]);
 useEffect(()=>{const change=(e:Event)=>setSurface((e as CustomEvent).detail);const creating=()=>{baseline.current={ids:new Set(current.current.map(p=>p.id)),time:Date.now()};};document.addEventListener('pc:surface',change);document.addEventListener('pc:creating',creating);document.dispatchEvent(new Event('pc:surfaces-ready'));return()=>{document.removeEventListener('pc:surface',change);document.removeEventListener('pc:creating',creating);};},[]);
 useEffect(()=>{const b=baseline.current;if(!b)return;if(Date.now()-b.time>300000){baseline.current=null;return;}const added=projects.filter(p=>!b.ids.has(p.id));if(added.length){baseline.current=null;if(added.length===1)setCreated(added[0].id);}},[projects]);
 const project=projects.find(p=>p.id===(created??surface?.id));
 const inSettings=!created&&!!surface&&!surface.host.classList.contains('pc-menu-surface');
 const row=project?<ProjectRow key={project.id} project={project} recent={recent} compact={inSettings} save={async color=>{await rpc.call('set',{projectId:project.id,color});refresh();}}/>:null;
 if(created&&project)return <div className="pc-created-backdrop"><div className="pc-created pc-settings" role="dialog" aria-modal="true" aria-label={t.createdDialog} onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();setCreated(null);}if(e.key==='Tab'){const items=[...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled)')];const i=items.indexOf(document.activeElement as HTMLElement);if(e.shiftKey&&i===0){e.preventDefault();items.at(-1)?.focus();}else if(!e.shiftKey&&i===items.length-1){e.preventDefault();items[0]?.focus();}}}}><p>{t.projectAdded}</p>{row}<button type="button" className="pc-apply" autoFocus onClick={()=>setCreated(null)}>{t.done}</button></div></div>;
 return surface&&project?createPortal(inSettings?row:<MenuPalette>{row}</MenuPalette>,surface.host):null;
}
// Fallback only; the live class list of a native submenu sibling (Organize/Sort by/Filter) is used when present.
const NATIVE_SUBMENU_CLASS='flex cursor-default gap-2 select-none items-center rounded-sm px-2 py-[0.3125rem] text-xs outline-none focus:bg-state-hover focus:text-foreground data-[state=open]:bg-state-active data-[state=open]:text-foreground [&_[data-icon-root]]:pointer-events-none [&_[data-icon-root]]:size-4 [&_[data-icon-root]]:shrink-0 transition-none data-[last-hovered]:bg-state-hover data-[last-hovered]:text-foreground [&>[data-icon-root]:last-child]:size-3 [&>[data-icon-root]:last-child]:text-subtle-foreground';
function MenuPalette({children}:{children:React.ReactNode}){
 const t=useStrings();
 const[open,setOpen]=useState(false);const anchor=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(!open||!anchor.current)return;return watchMenuExit(anchor.current,()=>setOpen(false));},[open]);
 const[nativeClass,setNativeClass]=useState(NATIVE_SUBMENU_CLASS);
 useEffect(()=>{const c=anchor.current?.closest('[role="menu"]')?.querySelector<HTMLElement>('[role="menuitem"][aria-haspopup="menu"]:not(.pc-menu-trigger)')?.className;if(c)setNativeClass(c);},[]);
 // Radix closes the whole menu on a document-level capture listener; intercept Escape earlier so it only closes the palette.
 useEffect(()=>{if(!open)return;const esc=(e:KeyboardEvent)=>{if(e.key!=='Escape'||!anchor.current?.contains(document.activeElement))return;e.preventDefault();e.stopImmediatePropagation();setOpen(false);anchor.current.querySelector<HTMLElement>('.pc-menu-trigger')?.focus({preventScroll:true});};window.addEventListener('keydown',esc,true);return()=>window.removeEventListener('keydown',esc,true);},[open]);
 // Radix roving focus only knows items it rendered itself, so splice the trigger into ArrowUp/ArrowDown order here.
 useEffect(()=>{const menu=anchor.current?.closest<HTMLElement>('[role="menu"]');const trigger=anchor.current?.querySelector<HTMLElement>('.pc-menu-trigger');if(!menu||!trigger)return;
  const keydown=(e:KeyboardEvent)=>{if(e.key!=='ArrowDown'&&e.key!=='ArrowUp')return;const items=[...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].filter(i=>i.closest('[role="menu"]')===menu&&!i.hasAttribute('data-disabled'));const i=items.indexOf(document.activeElement as HTMLElement);if(i<0)return;
   const next=items[(i+(e.key==='ArrowDown'?1:-1)+items.length)%items.length];if(items[i]!==trigger&&next!==trigger)return;e.preventDefault();e.stopPropagation();next.focus({preventScroll:true});};
  menu.addEventListener('keydown',keydown,true);return()=>menu.removeEventListener('keydown',keydown,true);},[]);
 const[side,setSide]=useState<'right'|'left'|'below'>('right');const flyout=useRef<HTMLDivElement>(null);
 const flyoutClass=useMemo(()=>{const m=anchor.current?.closest('[role="menu"]');return m?m.className:'rounded-md border bg-popover p-1 text-popover-foreground shadow-md';},[open]);
 // Same placement as the Icon window: GAP beside the menu, top 5px above the item; the menu wrapper is transformed, so measure the real origin of position:fixed.
 useLayoutEffect(()=>{const panel=flyout.current;const item=anchor.current;const menu=item?.closest<HTMLElement>('[role="menu"]');if(!open||!panel||!item||!menu)return;
  const place=()=>{panel.style.left='0px';panel.style.top='0px';panel.style.maxHeight=`${window.innerHeight-FLY_EDGE*2}px`;const origin=panel.getBoundingClientRect();const mb=menu.getBoundingClientRect();const ab=item.getBoundingClientRect();const w=panel.offsetWidth;const h=panel.offsetHeight;
   const fitsRight=mb.right+FLY_GAP+w<=window.innerWidth-FLY_EDGE;const fitsLeft=mb.left-FLY_GAP-w>=FLY_EDGE;let next:'right'|'left'|'below'='right';let left=mb.right+FLY_GAP;let top=ab.top-5;
   if(!fitsRight&&fitsLeft){next='left';left=mb.left-FLY_GAP-w;}else if(!fitsRight){next='below';left=(window.innerWidth-w)/2;top=ab.bottom+FLY_GAP;}
   left=Math.max(FLY_EDGE,Math.min(left,window.innerWidth-FLY_EDGE-w));top=Math.max(FLY_EDGE,Math.min(top,window.innerHeight-FLY_EDGE-h));panel.style.left=`${left-origin.left}px`;panel.style.top=`${top-origin.top}px`;setSide(next);};
  place();const ro=new ResizeObserver(place);ro.observe(panel);window.addEventListener('resize',place);return()=>{ro.disconnect();window.removeEventListener('resize',place);};},[open]);
 const show=()=>{anchor.current?.querySelector<HTMLButtonElement>('.pc-menu-trigger')?.focus({preventScroll:true});setOpen(true);};
 return <div ref={anchor} className="pc-menu-anchor" onMouseEnter={show} onKeyDown={e=>{if(e.key==='Escape'&&open){e.stopPropagation();setOpen(false);}if(e.key==='ArrowRight'){e.preventDefault();e.stopPropagation();show();}}}>
 <button type="button" role="menuitem" className={'pc-menu-trigger '+nativeClass} aria-haspopup="menu" aria-expanded={open} data-state={open?'open':'closed'} tabIndex={-1} onClick={show}><Icon name="Palette" aria-hidden="true" className="pc-menu-icon"/><span className="pc-menu-label">{t.menuLabel}</span><Icon name="ChevronRight" aria-hidden="true" className="ml-auto pc-submenu-arrow"/></button>
 {open&&<div ref={flyout} className={flyoutClass+' pc-flyout pc-settings'} data-side={side}>{children}</div>}
 </div>;
}
// compact: the one-line card on the project settings page, where the RGB picker opens on demand.
function ProjectRow({project,recent,compact=false,save}:{project:ProjectColor;recent:string[];compact?:boolean;save:(color:string|null)=>Promise<void>}){
 const t=useStrings();
 const[busy,setBusy]=useState(false);const[error,setError]=useState<{cause:unknown}|null>(null);const[hsv,setHsv]=useState(()=>toHsv(project.color??'#4F8FF7'));const root=useRef<HTMLDivElement>(null);const latest=useRef(hsv);
 useEffect(()=>{const next=toHsv(project.color??'#4F8FF7');setHsv(next);latest.current=next;},[project.color]);

 async function commit(color:string|null){setBusy(true);setError(null);try{await save(color);}catch(e){setError({cause:e});}finally{setBusy(false);}}
 const[open,setOpen]=useState(!compact);const pickerId=useId();const toggle=useRef<HTMLButtonElement>(null);
 useEffect(()=>{if(!compact||!open||!root.current)return;return watchPickerEscape(root.current,()=>{setOpen(false);toggle.current?.focus({preventScroll:true});});},[compact,open]);
 const swatches=compact?settingsSwatches(project.color):[...new Set([...recent,...PALETTE.map(c=>c.hex)])].slice(0,3);
 const current=compact?project.color?.toUpperCase():project.color;
 const rgb=fromHsv(hsv.h,hsv.s,hsv.v);
 const change=(next:typeof hsv)=>{latest.current=next;setHsv(next);};
 const choose=(e:React.PointerEvent<HTMLDivElement>)=>{const r=e.currentTarget.getBoundingClientRect();change({...latest.current,s:Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),v:1-Math.max(0,Math.min(1,(e.clientY-r.top)/r.height))});};
 return <div className="pc-setting-row" ref={root} onKeyDown={e=>{if(e.key!=='Escape')e.stopPropagation();}}>
  {compact?<h2 className="pc-strip-title">{t.stripTitle}</h2>:<div className="pc-project-name">{t.projectColor} <span>{project.name}</span></div>}
  <div className="pc-swatches" role="group" aria-label={t.projectColorFor(project.name)}>
   {swatches.map((color,i)=><button type="button" key={color} disabled={busy} aria-label={t.swatch(i+1,color)} title={color} aria-pressed={current===color} onClick={()=>commit(color)}><span style={{background:color}}/></button>)}
   <button type="button" disabled={busy} aria-label={t.noColor} title={t.noColor} aria-pressed={project.color===null} onClick={()=>commit(null)}><span className="pc-no-color"/></button>
  </div>
  {compact&&<button type="button" ref={toggle} className="pc-toggle" aria-label={t.customColor} title={t.customColor} aria-expanded={open} aria-controls={open?pickerId:undefined} onClick={()=>setOpen(!open)}><Icon name="ChevronDown" aria-hidden="true"/></button>}
  {open&&<div id={pickerId} className="pc-custom" role="group" aria-label={t.rgbPalette(project.name)}>
   <div className="pc-spectrum" aria-label={t.spectrum} style={{backgroundColor:`hsl(${hsv.h} 100% 50%)`}} onPointerDown={e=>{if(busy)return;e.currentTarget.setPointerCapture(e.pointerId);choose(e);}} onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))choose(e);}} onPointerUp={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId)){choose(e);e.currentTarget.releasePointerCapture(e.pointerId);void commit(hex(fromHsv(latest.current.h,latest.current.s,latest.current.v)));}}}>
    <span style={{left:`${hsv.s*100}%`,top:`${(1-hsv.v)*100}%`}}/>
   </div>
   <label className="pc-hue"><span>{t.hue}</span><input aria-label={t.hue} type="range" min="0" max="359" value={Math.round(hsv.h)} disabled={busy} onChange={e=>change({...hsv,h:+e.target.value})}/></label>
   <div className="pc-rgb">{['R','G','B'].map((name,i)=><label key={name}>{name}<input type="number" min="0" max="255" aria-label={name} value={rgb[i]} disabled={busy} onChange={e=>{const next=[...rgb];next[i]=Math.max(0,Math.min(255,Number(e.target.value)));change(toHsv(hex(next)));}}/></label>)}<button type="button" className="pc-apply" disabled={busy} onClick={()=>commit(hex(rgb))}>{t.apply}</button></div>
  </div>}
  {error&&<p role="alert">{saveErrorText(error.cause,t)}</p>}<span className="pc-status" aria-live="polite">{busy?t.saving:''}</span>
 </div>;
}
export default definePluginApp(app=>{
 app.slots.experimental_appOverlay({id:'colors',component:Colors});
 app.contentScripts.register({id:'project-surfaces',mount:({signal})=>projectSurfaces(signal)});
 app.contentScripts.register({id:'project-underlines',mount:({signal})=>decorateProjects(signal)});
});
