// Collapse generated hunks and replace recognized Base64 data URL payloads.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const entities: Record<string, string> = {
  AMP: "&",
  amp: "&",
  apos: "'",
  ast: "*",
  bsol: "\\",
  colon: ":",
  comma: ",",
  commat: "@",
  DiacriticalGrave: "`",
  dollar: "$",
  equals: "=",
  excl: "!",
  grave: "`",
  GT: ">",
  gt: ">",
  Hat: "^",
  lbrace: "{",
  lbrack: "[",
  lcub: "{",
  lowbar: "_",
  lpar: "(",
  lsqb: "[",
  LT: "<",
  lt: "<",
  midast: "*",
  NewLine: "\n",
  num: "#",
  percnt: "%",
  period: ".",
  plus: "+",
  quest: "?",
  QUOT: '"',
  quot: '"',
  rbrace: "}",
  rbrack: "]",
  rcub: "}",
  rpar: ")",
  rsqb: "]",
  semi: ";",
  sol: "/",
  Tab: "\t",
  UnderBar: "_",
  verbar: "|",
  vert: "|",
  VerticalLine: "|",
};
const sourceCharacter = (character: string) => {
  const alternatives = [
    character === ":"
      ? ":"
      : `[${character.toLowerCase()}${character.toUpperCase()}]`,
  ];
  for (const value of new Set([
    character.toLowerCase().charCodeAt(0),
    character.toUpperCase().charCodeAt(0),
  ])) {
    const hex = value
      .toString(16)
      .padStart(2, "0")
      .replace(/[a-f]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);
    alternatives.push(
      `\\\\+(?:u00${hex}|x${hex})`,
      `&#0*${value};`,
      `&#[xX]0*${hex};`,
    );
  }
  if (character === ":") alternatives.push("&colon;");
  return `(?:${alternatives.join("|")})`;
};
const start = new RegExp([..."data:"].map(sourceCharacter).join(""), "g");
const headerPattern =
  /^(?:[a-z0-9!#$%&'*+.^_`|~-]+\/[a-z0-9!#$%&'*+.^_`|~-]+)?(?: *; *[a-z0-9!#$%&'*+.^_`|~-]+ *= *(?:[a-z0-9!#$%&'*+.^_`|~-]+|"[^"\r\n]*"))* *; *base64 *,$/i;
const headerRun = /[a-zA-Z0-9!#$%*+./:;=?^_|~-]+/y;
const bodyRun = /[a-zA-Z0-9+/=]+/y;
const urlRun = /[^\\&\x09-\x0d\x20"'`<>()}\]]+/y;
const escape = /\\+(u00[0-9a-fA-F]{2}|x[0-9a-fA-F]{2}|[\\/'"nrtfbv]|\r?\n)/y;
const entity = /&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/y;
const whitespace = " \t\n\r\f";
const quotes = `"'\``;
const escapedWhitespace: Record<string, string> = {
  n: "\n",
  r: "\r",
  t: "\t",
  f: "\f",
  b: "\b",
  v: "\v",
};
function collapseGeneratedHunks(file: string): string {
  const hunk = file.indexOf("\n@@ ");
  if (!file.startsWith("diff --git ") || hunk === -1) return file;

  const header = file.slice(0, hunk + 1);
  const paths = /^--- (.*)\n\+\+\+ (.*)\n$/m.exec(header);
  if (!paths) return file;
  const destination = paths[2].split("\t")[0];
  const path = destination === "/dev/null" ? paths[1].split("\t")[0] : destination;
  const quoted = path.startsWith('"') && path.endsWith('"');
  const name = (quoted ? path.slice(1, -1) : path).replace(/^[ab]\//, "");
  const basename = name.slice(name.lastIndexOf("/") + 1);
  if (!/(?:\.lock|\.min\.js|\.min\.css)$|^(?:package-lock\.json|pnpm-lock\.yaml|go\.sum)$/.test(basename)) {
    return file;
  }

  const hunks = file.slice(hunk + 1);
  const added = hunks.match(/^\+/gm)?.length ?? 0;
  const removed = hunks.match(/^-/gm)?.length ?? 0;
  const display = quoted ? `"${name}"` : name;
  return header + `[Generated diff omitted: ${display} +${added} -${removed}]\n`;
}

const data = readFileSync(0).toString("latin1")
  .split(/(?<=\n)(?=diff --git )/)
  .map(collapseGeneratedHunks)
  .join("");
function matchAt(regex: RegExp, position: number) {
  regex.lastIndex = position;
  return regex.exec(data);
}
function readUnit(position: number): [string, number] {
  if (data[position] === "\\") {
    const match = matchAt(escape, position);
    if (match) {
      const code = match[1];
      const value =
        code[0] === "u" || code[0] === "x"
          ? String.fromCharCode(
              parseInt(code.slice(code[0] === "u" ? 3 : 1), 16),
            )
          : code.endsWith("\n")
            ? ""
            : (escapedWhitespace[code] ?? code);
      return [value, position + match[0].length];
    }
  } else if (data[position] === "&") {
    const match = matchAt(entity, position);
    if (match) {
      const name = match[0].slice(1, -1);
      let value = Object.hasOwn(entities, name) ? entities[name] : undefined;
      if (name[0] === "#") {
        const number = parseInt(
          name.slice(name[1]?.toLowerCase() === "x" ? 2 : 1),
          name[1]?.toLowerCase() === "x" ? 16 : 10,
        );
        // Python's HTML unescaper drops these control references.
        if (
          number >= 9 &&
          number < 128 &&
          ![
            11, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29,
            30, 31, 127,
          ].includes(number)
        )
          value = String.fromCharCode(number);
      }
      if (value !== undefined) return [value, position + match[0].length];
    }
  }
  return [data[position], position + 1];
}
function skipLayout(position: number, prefix: string): number | null {
  while (position < data.length && whitespace.includes(data[position])) {
    const newline = data[position++] === "\n";
    if (newline && prefix && position < data.length) {
      if (data[position] !== prefix) return null;
      position++;
    }
  }
  return position;
}
function literalJoin(
  position: number,
  prefix: string,
  quote: string,
): [number, string] | null {
  let [closing, end] = readUnit(position);
  if (!closing || !quotes.includes(closing) || (quote && closing !== quote))
    return null;
  let next = skipLayout(end, prefix);
  if (next === null || data[next] !== "+") return null;
  next = skipLayout(next + 1, prefix);
  if (next === null || next === data.length) return null;
  const [opening, after] = readUnit(next);
  return opening && quotes.includes(opening) ? [after, opening] : null;
}
function readHeader(
  position: number,
  prefix: string,
  quote: string,
): [number, string] | null {
  let header = "",
    parameterQuote = false;
  while (position < data.length) {
    if (!parameterQuote) {
      const joined = literalJoin(position, prefix, quote);
      if (joined) {
        [position, quote] = joined;
        continue;
      }
    }
    const run = matchAt(headerRun, position);
    if (run) {
      header += run[0];
      position += run[0].length;
      continue;
    }
    let [value, end] = readUnit(position);
    if (value === "," && !parameterQuote)
      return headerPattern.test(header + value) ? [end, quote] : null;
    if (value === '"') {
      if (parameterQuote || header.replace(/ +$/, "").endsWith("="))
        parameterQuote = !parameterQuote;
      else return null;
    } else if (
      (value === "'" || value === "`") &&
      value === quote &&
      !parameterQuote
    )
      return null;
    else if (value && whitespace.includes(value[0])) {
      if (whitespace.includes(data[position])) {
        const next = skipLayout(position, prefix);
        if (next === null) return null;
        end = next;
      }
      value = " ";
    } else if (["<", ">", "\\"].includes(value)) return null;
    header += value;
    position = end;
  }
  return null;
}
function urlEnd(position: number, prefix: string, quote: string): number {
  while (position < data.length) {
    const run = matchAt(urlRun, position);
    if (run) {
      position += run[0].length;
      continue;
    }
    const joined = literalJoin(position, prefix, quote);
    if (joined) {
      [position, quote] = joined;
      continue;
    }
    const [value, after] = readUnit(position);
    let end = after;
    if (value && whitespace.includes(value[0])) {
      if (!quote) break;
      if (whitespace.includes(data[position])) {
        const next = skipLayout(position, prefix);
        if (next === null) break;
        end = next;
      }
    } else if (quotes.includes(value) && value && (!quote || value === quote)) {
      if (data[position] !== "&") break;
    } else if (!quote && ["<", ">", ")", "}", "]"].includes(value)) break;
    position = end;
  }
  return position;
}
function readPayload(
  position: number,
  prefix: string,
  quote: string,
  allowWhitespace: boolean,
): [Array<[number, number]>, string, number] | null {
  let encoded = "",
    broke = false;
  const spans: Array<[number, number]> = [];
  function appendSpan(begin: number, end: number) {
    if (spans.length && spans[spans.length - 1][1] === begin)
      spans[spans.length - 1][1] = end;
    else spans.push([begin, end]);
  }
  while (position < data.length) {
    const run = matchAt(bodyRun, position);
    if (run) {
      encoded += run[0];
      appendSpan(position, position + run[0].length);
      position += run[0].length;
      continue;
    }
    const joined = literalJoin(position, prefix, quote);
    if (joined) {
      [position, quote] = joined;
      allowWhitespace = true;
      continue;
    }
    const [value, after] = readUnit(position);
    let end = after;
    if (value && whitespace.includes(value[0])) {
      if (!allowWhitespace) {
        broke = true;
        break;
      }
      if (whitespace.includes(data[position])) {
        const next = skipLayout(position, prefix);
        if (next === null) return null;
        end = next;
      }
    } else if (!value) {
      if (prefix && data[end] === prefix) end++;
    } else if (quotes.includes(value) && (!quote || value === quote)) {
      if (data[position] === "&") return null;
      broke = true;
      break;
    } else if (value === "#") {
      position = urlEnd(position, prefix, quote);
      broke = true;
      break;
    } else if (!quote && ["<", ">", ")", "}", "]"].includes(value)) {
      broke = true;
      break;
    } else if (/[a-zA-Z0-9+/=%]/.test(value[0])) {
      encoded += value;
      appendSpan(position, end);
    } else return null;
    position = end;
  }
  if (!broke && position === data.length && quote) return null;
  encoded = encoded
    .replace(/%([0-9a-fA-F]{2})/g, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    .replace(/[ \t\n\r\f]/g, "");
  let unpadded = encoded;
  if (unpadded.length % 4 === 0) unpadded = unpadded.replace(/={1,2}$/, "");
  if (
    !encoded ||
    unpadded.length % 4 === 1 ||
    !/^[a-zA-Z0-9+/]*$/.test(unpadded)
  )
    return null;
  return [spans, encoded, position];
}
let copied = 0,
  position = 0;
const output: string[] = [];
while (position < data.length) {
  start.lastIndex = position;
  const match = start.exec(data);
  if (!match) break;
  const begin = match.index;
  position = start.lastIndex;
  const lineStart = data.lastIndexOf("\n", begin - 1) + 1;
  let prefix = data[lineStart] ?? "";
  if (!["+", "-", " "].includes(prefix)) prefix = "";
  let quote = begin && quotes.includes(data[begin - 1]) ? data[begin - 1] : "";
  const header = readHeader(position, prefix, quote);
  if (!header) continue;
  const bodyStart = header[0];
  quote = header[1];
  const payload = readPayload(
    bodyStart,
    prefix,
    quote,
    Boolean(quote) || begin === lineStart + prefix.length,
  );
  if (!payload) {
    position = urlEnd(bodyStart, prefix, quote);
    continue;
  }
  const [spans, encoded, end] = payload;
  position = end;
  let placeholder = `[Base64 payload omitted: ${encoded.length} encoded bytes; sha256=${createHash("sha256").update(encoded, "latin1").digest("hex")}]`;
  for (const [spanStart, spanEnd] of spans) {
    output.push(data.slice(copied, spanStart), placeholder);
    placeholder = "";
    copied = spanEnd;
  }
}
output.push(data.slice(copied));
process.stdout.write(Buffer.from(output.join(""), "latin1"));
