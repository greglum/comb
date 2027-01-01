import { LOCATION_FILE, SIDEBAR_FILE } from "./config.mjs";

/** The menu as the last thing in the footer, with the wrapper it sometimes has. */
const FOOTER_MENU =
  /^( *)(?:<div\b[^\n]*>\n *)?<SidebarUtilityMenu\b[^<>\n]*\/>\n(?: *<\/div>\n)? *<\/SidebarFooter>$/gm;
/** The whole function, when it is one return statement. */
const UTILITY_PAGES = /^(?:export )?function isSidebarUtilityPage\(pathname\b[^)\n]*\)[^{\n]*\{\s*return\b([^;{}]*);\s*\}/gm;
/** One `||` branch that tests for a list of pages, such as /^\/(issues|workflows)\/?$/. */
const PAGE_LIST = /(?:^|\|\||\()\s*\/\^\\\/\((?:\?:)?[a-z0-9|-]+(?=\)\\\/\?\$\/\.test\(pathname\)\s*(?:$|\|\||\)))/g;

/** The only match, or null. With two there is no telling which one is real. */
function onlyMatch(text, pattern) {
  const [match, ...others] = text.matchAll(pattern);
  return match && !others.length ? match : null;
}

/** Adds the Comb row above the utility menu, or returns null when its place is not certain. */
export function addSidebarEntry(source) {
  const menu = onlyMatch(source, FOOTER_MENU);
  if (!menu || source.split("<SidebarUtilityMenu").length !== 2 || source.includes("CombSidebarEntry")) return null;
  const row = `${menu[1]}<CombSidebarEntry />\n`;
  return `import { CombSidebarEntry } from "../../comb/CombSidebarEntry";\n${source.slice(0, menu.index)}${row}${source.slice(menu.index)}`;
}

/** Lists /comb among the pages that keep the main sidebar, or returns null when its place is not certain. */
export function addCombLocation(source) {
  const pages = onlyMatch(source, UTILITY_PAGES);
  const list = pages && !/\/[/*]|&&|!\s*[(/]/.test(pages[1]) && onlyMatch(pages[1], PAGE_LIST);
  if (!list) return null;
  const at = pages.index + pages[0].indexOf(pages[1]) + list.index + list[0].length;
  return `${source.slice(0, at)}|comb${source.slice(at)}`;
}

export const FALLBACKS = { [SIDEBAR_FILE]: addSidebarEntry, [LOCATION_FILE]: addCombLocation };
