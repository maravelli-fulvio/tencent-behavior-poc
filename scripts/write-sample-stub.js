#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const dir = path.join(__dirname, "..", "reports", "samples");
fs.mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const file = path.join(dir, `sample-${stamp}.json`);
const stub = {
  capturedAt: new Date().toISOString(),
  product: "ISS|TWeSee",
  promptId: "P01_resumo_cena",
  promptText: "",
  modelOutput: "",
  notes: "Cole aqui a saída do console Tencent",
  noxtecGpuTouched: false,
};
fs.writeFileSync(file, JSON.stringify(stub, null, 2));
console.log("wrote", file);
