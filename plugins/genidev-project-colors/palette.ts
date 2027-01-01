export const PALETTE = [
  {name:'Лазурный',hex:'#4F8FF7'}, {name:'Бирюзовый',hex:'#28A99C'},
  {name:'Нефритовый',hex:'#4EAA71'}, {name:'Лаймовый',hex:'#94A844'},
  {name:'Янтарный',hex:'#D59B38'}, {name:'Терракотовый',hex:'#D88157'},
  {name:'Коралловый',hex:'#D86F7E'}, {name:'Розовый',hex:'#C977AB'},
] as const;
/** Swatches for the project settings row: the whole palette, plus the current colour when it is a custom one. */
export function settingsSwatches(current: string | null): string[] {
  const colors: string[]=PALETTE.map(c=>c.hex);
  const own=current?.toUpperCase();
  return own&&!colors.includes(own)?[...colors,own]:colors;
}
export const validColor = (s: string) => /^#[\da-f]{6}$/i.test(s);
export function defaultColor(name: string) {
  const normalized=name.normalize('NFC');
  let n=0;for(const ch of normalized)n=(n*31+ch.charCodeAt(0))>>>0;
  return PALETTE[n%PALETTE.length].hex;
}
/** Plugin setting: underline the whole sidebar row instead of only the project name. */
export const FULL_WIDTH_SETTING='fullWidthUnderline';
export interface ProjectColor {id:string;name:string;color:string|null;chosenAt:number|null}
