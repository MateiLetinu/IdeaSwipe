// npm run export: rewrite all meeting files
require('../server/paths'); // loads .env
const DB = require('../server/db');
const { writeMeetingFile, MEETINGS_DIR } = require('../server/meeting-file');

let n = 0;
for (const { doc } of DB.all(100000)) {
  try {
    writeMeetingFile(doc);
    n++;
  } catch (e) {
    console.error(`Could not write "${doc.title}": ${e.message}`);
  }
}
console.log(`${n} meeting${n === 1 ? '' : 's'} written to ${MEETINGS_DIR}`);
