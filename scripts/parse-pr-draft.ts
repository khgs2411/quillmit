// Validate a reviewed PR draft and preserve its body bytes exactly.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getSystemErrorMap } from "node:util";

function refuse(message: string): never {
  process.stderr.write(message + "\n");
  process.exit(1);
}
const [path, branch, root] = process.argv.slice(2);
let draft: Buffer;
try {
  draft = readFileSync(path);
} catch (error: any) {
  const description = error.code === "EISDIR" ? "Is a directory" : getSystemErrorMap().get(error.errno)?.[1];
  const delimiter = path.includes("'") && !path.includes('"') ? '"' : "'";
  const quotedPath = [...path]
    .map((character) => {
      if (character === "\\" || character === delimiter)
        return "\\" + character;
      if (character === "\n") return "\\n";
      if (character === "\r") return "\\r";
      if (character === "\t") return "\\t";
      const code = character.codePointAt(0)!;
      if (character !== " " && /[\p{C}\p{Z}]/u.test(character)) {
        const width = code <= 0xff ? 2 : code <= 0xffff ? 4 : 8;
        return "\\" + (width === 2 ? "x" : width === 4 ? "u" : "U") + code.toString(16).padStart(width, "0");
      }
      return character;
    })
    .join("");
  refuse(
    `Draft file check failed: [Errno ${-error.errno}] ${description ? description[0].toUpperCase() + description.slice(1) : error.message}: ${delimiter}${quotedPath}${delimiter}`,
  );
}
const lines = draft.toString("latin1").split("\n");
if (!branch || lines[0] !== "From: " + Buffer.from(branch).toString("latin1")) {
  const draftBranch = lines[0].startsWith("From: ")
    ? Buffer.from(lines[0].slice(6), "latin1").toString("utf8")
    : "<invalid From header>";
  refuse(
    `Draft From branch check failed: draft is for '${draftBranch}', current branch is '${branch || "<detached HEAD>"}'.`,
  );
}
const target =
  /^Into: ([^/\x09-\x0d\x20:]+)\/([^/\x09-\x0d\x20:]+):([^\x09-\x0d\x20:]+)$/.exec(
    lines[1] ?? "",
  );
if (!target) refuse("Draft Into target check failed.");
// Python bytes.strip() recognizes only ASCII whitespace.
const blank = (line: string) => /^[\x09-\x0d\x20]*$/.test(line);
if (lines.length < 3 || !blank(lines[2]))
  refuse("Draft title separator check failed.");
const titleIndex = lines.findIndex((line, index) => index >= 3 && !blank(line));
if (titleIndex < 0) refuse("Draft title check failed.");
const separator = titleIndex + 1;
if (separator >= lines.length || !blank(lines[separator]))
  refuse("Draft body separator check failed.");
const body = lines.slice(separator + 1).join("\n");
if (blank(body)) refuse("Draft body check failed.");
for (const [name, content] of [
  ["pr-title", lines[titleIndex]],
  ["pr-repo", target[1] + "/" + target[2]],
  ["pr-base", target[3]],
  ["pr-body.md", body],
])
  writeFileSync(join(root, name), Buffer.from(content, "latin1"));
