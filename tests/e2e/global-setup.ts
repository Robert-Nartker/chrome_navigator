// The tests run a copy of the build in which what Navi draws on pages can be looked into. In the real build it
// can't (src/content/own.ts): "a page can't read Navi's caption" in extension.spec.ts checks that one.
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DIST, REAL_DIST } from "./helpers";

export default function setup() {
  rmSync(DIST, { recursive: true, force: true });
  cpSync(REAL_DIST, DIST, { recursive: true });
  const file = path.join(DIST, "content.js");
  const sealed = /(\w+)\.attachShadow\(\{\s*mode:\s*"closed"\s*\}\)/g;
  const script = readFileSync(file, "utf8");
  if ([...script.matchAll(sealed)].length !== 1) throw new Error("content.js should make its sealed containers in one place (src/content/own.ts)");
  writeFileSync(file, script.replace(sealed, '($1.dataset.navi=arguments[0],$1.attachShadow({mode:"open"}))'));
}
