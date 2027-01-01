// All text the plugin's UI shows, English and Russian, in one place.
const en={
 menuLabel:'Colour',
 stripTitle:'Underline colour',
 projectColor:'Project colour',
 projectColorFor:(project:string)=>`Project colour: ${project}`,
 swatch:(n:number,hex:string)=>`Colour ${n}: ${hex}`,
 noColor:'No colour',
 customColor:'Custom colour',
 rgbPalette:(project:string)=>`RGB palette: ${project}`,
 spectrum:'Saturation and brightness spectrum; exact values are available in the RGB fields',
 hue:'Hue',
 apply:'Apply',
 saving:'Saving…',
 createdDialog:'New project appearance',
 projectAdded:'Project added',
 done:'Done',
 projectGone:'This project no longer exists',
 saveFailed:'Could not save the colour',
};
/** The English table sets the shape: a key missing from a translation is a type error. */
export type Strings=typeof en;
const ru:Strings={
 menuLabel:'Цвет',
 stripTitle:'Цвет полоски',
 projectColor:'Цвет проекта',
 projectColorFor:project=>`Цвет проекта ${project}`,
 swatch:(n,hex)=>`Цвет ${n}: ${hex}`,
 noColor:'Без цвета',
 customColor:'Свой цвет',
 rgbPalette:project=>`Палитра RGB: ${project}`,
 spectrum:'Спектр насыщенности и яркости; точные значения доступны в полях RGB',
 hue:'Оттенок',
 apply:'Применить',
 saving:'Сохраняю…',
 createdDialog:'Оформление нового проекта',
 projectAdded:'Проект добавлен',
 done:'Готово',
 projectGone:'Проект больше не существует',
 saveFailed:'Не удалось сохранить цвет',
};
export const STRINGS={en,ru};
export type Language=keyof typeof STRINGS;
/** Plugin setting: `auto` follows the browser, `en` and `ru` pin the language. */
export const LANGUAGE_SETTING='language';
export const LANGUAGE_OPTIONS=['auto','en','ru'] as const;
/** A pinned language wins; otherwise Russian for `ru` and its regional tags, English for everything else. */
export function resolveLanguage(setting:unknown,locale:string|null|undefined):Language{
 if(setting==='en'||setting==='ru')return setting;
 return /^ru(?:[-_]|$)/i.test(locale??'')?'ru':'en';
}
/** The server cannot see the browser's language, so known refusals are matched by RPC code; other details stay as they came. */
export function saveErrorText(error:unknown,t:Strings):string{
 if((error as {code?:unknown}|null)?.code==='not_found')return t.projectGone;
 return error instanceof Error&&error.message?`${t.saveFailed}: ${error.message}`:t.saveFailed;
}
