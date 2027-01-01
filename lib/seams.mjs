import { LOCATION_FILE, SIDEBAR_FILE } from "./config.mjs";

const IMPORT = 'import { CombSidebarEntry } from "../../comb/CombSidebarEntry";';
const IMPORT_END_RE =
  /^(?:import\s+(?:type\s+)?(?:[\w*{},$\s]+\s+from\s+)?["'][^"']+["']|\}\s*from\s+["'][^"']+["']);?\s*$/;
const ROUTE_GROUP_RE = /(\/\^\\\/\((?:\?:)?([a-z0-9|-]+))(\))/;

const hasCombEntryJsx = (source) => /<CombSidebarEntry(?:\s|\/|>)/.test(source);
const hasCombEntryImport = (source) =>
  /\bimport\s+(?:\{[^}]*\bCombSidebarEntry\b[^}]*\}|\bCombSidebarEntry\b)\s+from\s+["'][^"']+["']/.test(source);

const REGEX_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "delete",
  "void",
  "typeof",
  "in",
  "instanceof",
  "new",
  "else",
  "yield",
  "await",
  "do",
  "of",
]);

const CONTROL_PAREN_KEYWORDS = new Set(["if", "while", "for", "with"]);

/** Replaces JS/JSX comments with spaces while preserving string length, newlines, strings, and regex literals. */
export function maskJsComments(source) {
  let out = "";
  let i = 0;
  let regexAllowed = true;
  let afterDot = false;
  let expectControlParen = false;
  let braceDepth = 0;
  const templateDepths = [];
  const parenControlStack = [];
  const len = source.length;

  const scanTemplate = (start) => {
    out += source[start];
    i = start + 1;
    while (i < len) {
      const ch = source[i];
      if (ch === "\\" && i + 1 < len) {
        out += source.slice(i, i + 2);
        i += 2;
      } else if (ch === "`") {
        out += ch;
        i += 1;
        regexAllowed = false;
        afterDot = false;
        return;
      } else if (ch === "$" && source[i + 1] === "{") {
        out += "${";
        i += 2;
        templateDepths.push(braceDepth);
        braceDepth = 0;
        regexAllowed = true;
        afterDot = false;
        return;
      } else {
        out += ch;
        i += 1;
      }
    }
  };

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "/" && next === "/") {
      out += "  ";
      i += 2;
      while (i < len && source[i] !== "\n" && source[i] !== "\r") {
        out += " ";
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < len) {
        if (source[i] === "*" && source[i + 1] === "/") {
          out += "  ";
          i += 2;
          break;
        }
        out += source[i] === "\n" || source[i] === "\r" ? source[i] : " ";
        i += 1;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      // Contractions in JSX text (e.g. Don't) are never JS string literals.
      const prevChar = i > 0 ? source[i - 1] : "";
      const isApostropheInWord = ch === "'" && /[A-Za-z0-9]/.test(prevChar);
      if (!isApostropheInWord) {
        let j = i + 1;
        let closed = false;
        while (j < len) {
          const c = source[j];
          if (c === "\n" || c === "\r") break;
          if (c === "\\" && j + 1 < len && source[j + 1] !== "\n" && source[j + 1] !== "\r") {
            j += 2;
          } else {
            j += 1;
            if (c === ch) {
              closed = true;
              break;
            }
          }
        }
        if (closed) {
          out += source.slice(i, j);
          i = j;
          regexAllowed = false;
          afterDot = false;
          expectControlParen = false;
          continue;
        }
      }
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "`") {
      scanTemplate(i);
      continue;
    }

    if (ch === "/" && regexAllowed) {
      out += "/";
      i += 1;
      let inClass = false;
      while (i < len) {
        const c = source[i];
        if (c === "\n" || c === "\r") break;
        if (c === "\\" && i + 1 < len && source[i + 1] !== "\n" && source[i + 1] !== "\r") {
          out += source.slice(i, i + 2);
          i += 2;
        } else {
          out += c;
          i += 1;
          if (c === "[" && !inClass) inClass = true;
          else if (c === "]" && inClass) inClass = false;
          else if (c === "/" && !inClass) break;
        }
      }
      regexAllowed = false;
      afterDot = false;
      continue;
    }

    if (ch === "<" && next === "/") {
      out += "</";
      i += 2;
      regexAllowed = false;
      afterDot = false;
      continue;
    }

    if (ch === "=" && next === ">") {
      out += "=>";
      i += 2;
      regexAllowed = true;
      afterDot = false;
      continue;
    }

    if ((ch === "+" && next === "+") || (ch === "-" && next === "-")) {
      out += ch + next;
      i += 2;
      regexAllowed = false;
      afterDot = false;
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < len && /[A-Za-z0-9_$]/.test(source[end])) end += 1;
      const word = source.slice(i, end);
      out += word;
      i = end;
      regexAllowed = !afterDot && REGEX_KEYWORDS.has(word);
      expectControlParen = !afterDot && CONTROL_PAREN_KEYWORDS.has(word);
      afterDot = false;
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let end = i + 1;
      while (end < len && /[0-9A-Za-z_.]/.test(source[end])) end += 1;
      out += source.slice(i, end);
      i = end;
      regexAllowed = false;
      afterDot = false;
      expectControlParen = false;
      continue;
    }

    if (ch === "(") {
      out += ch;
      i += 1;
      parenControlStack.push(expectControlParen);
      expectControlParen = false;
      regexAllowed = true;
      afterDot = false;
      continue;
    }

    if (ch === ")") {
      out += ch;
      i += 1;
      const wasControl = parenControlStack.pop() ?? false;
      regexAllowed = wasControl;
      afterDot = false;
      expectControlParen = false;
      continue;
    }

    if (ch === "{") {
      out += ch;
      i += 1;
      braceDepth += 1;
      regexAllowed = true;
      afterDot = false;
      expectControlParen = false;
      continue;
    }

    if (ch === "}") {
      if (templateDepths.length > 0 && braceDepth === 0) {
        braceDepth = templateDepths.pop();
        scanTemplate(i);
        continue;
      }
      out += ch;
      i += 1;
      if (braceDepth > 0) braceDepth -= 1;
      regexAllowed = false;
      afterDot = false;
      expectControlParen = false;
      continue;
    }

    if (ch === ".") {
      out += ch;
      i += 1;
      regexAllowed = false;
      afterDot = true;
      expectControlParen = false;
      continue;
    }

    if (ch === "]" || ch === ">") {
      out += ch;
      i += 1;
      regexAllowed = false;
      afterDot = false;
      expectControlParen = false;
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      out += ch;
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
    regexAllowed = true;
    afterDot = false;
    expectControlParen = false;
  }

  return out;
}

export function hasSidebarCombEntry(source) {
  const masked = maskJsComments(source);
  return hasCombEntryJsx(masked) && hasCombEntryImport(masked);
}

/** Adds the Comb row above the utility menu, or returns null when the anchors are gone. */
export function addSidebarEntry(source) {
  const masked = maskJsComments(source);
  const hasJsx = hasCombEntryJsx(masked);
  const hasImport = hasCombEntryImport(masked);
  if (hasJsx && hasImport) return source;
  if (hasJsx || hasImport) return null;

  const lines = source.split("\n");
  const maskedLines = masked.split("\n");
  const menu = maskedLines.findIndex((line) => /^<SidebarUtilityMenu\b[^>]*\/>$/.test(line.trim()));
  if (menu < 1) return null;
  const lastImport = maskedLines.slice(0, menu).findLastIndex((line) => IMPORT_END_RE.test(line.trim()));
  if (lastImport === -1) return null;

  const wrapped = /^\s*<div\b.*[^/]>$/.test(maskedLines[menu - 1]);
  const at = wrapped ? menu - 1 : menu;
  const indent = /^\s*/.exec(lines[at])[0];
  lines.splice(at, 0, `${indent}<CombSidebarEntry />`);
  lines.splice(lastImport + 1, 0, IMPORT);
  const next = lines.join("\n");
  return hasSidebarCombEntry(next) ? next : null;
}

function findUtilityPageBlock(masked) {
  const start = masked.indexOf("function isSidebarUtilityPage");
  if (start === -1) return null;
  const end = masked.indexOf("\n}", start);
  if (end === -1) return null;
  return { start, end, body: masked.slice(start, end) };
}

export function hasCombLocation(source) {
  const block = findUtilityPageBlock(maskJsComments(source));
  if (!block) return false;
  const match = ROUTE_GROUP_RE.exec(block.body);
  if (!match) return false;
  return match[2].split("|").includes("comb");
}

/** Lists /comb among the pages that keep the main sidebar, or returns null. */
export function addCombLocation(source) {
  const block = findUtilityPageBlock(maskJsComments(source));
  if (!block) return null;
  const match = ROUTE_GROUP_RE.exec(block.body);
  if (!match) return null;
  if (match[2].split("|").includes("comb")) return source;
  const insertAt = block.start + match.index + match[1].length;
  return `${source.slice(0, insertAt)}|comb${source.slice(insertAt)}`;
}

export const FALLBACKS = { [SIDEBAR_FILE]: addSidebarEntry, [LOCATION_FILE]: addCombLocation };
