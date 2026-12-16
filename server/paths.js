// Where everything lives
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(ROOT, '.env'), quiet: true });

// Tests use their own folder
const RUN_DIR = path.resolve(ROOT, process.env.RUN_DIR || '.run');

module.exports = {
  ROOT,
  PUBLIC_DIR: path.join(ROOT, 'public'),
  DB_FILE: path.resolve(ROOT, process.env.DB_FILE || 'data/meetings.db'),
  MEETINGS_DIR: path.resolve(ROOT, process.env.MEETINGS_DIR || 'data/meetings'),
  MODELS_DIR: path.join(ROOT, 'models'),
  // A file in .run/
  runFile(name) {
    fs.mkdirSync(RUN_DIR, { recursive: true });
    return path.join(RUN_DIR, name);
  },
};
