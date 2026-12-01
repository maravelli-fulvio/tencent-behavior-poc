const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");

const root = path.join(__dirname, "..");
const envPath = path.join(root, ".env");
if (fs.existsSync(envPath)) dotenv.config({ path: envPath });
else dotenv.config({ path: path.join(root, ".env.example") });

module.exports = { root };
