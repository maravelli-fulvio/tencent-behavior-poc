#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const file = path.join(__dirname, "..", "prompts", "behavior-pt.json");
const data = JSON.parse(fs.readFileSync(file, "utf8"));
console.log(`# Prompts ${data.version} (${data.locale})\n`);
for (const p of data.prompts) {
  console.log(`## ${p.id} — ${p.title}\n`);
  console.log(p.text + "\n");
}
