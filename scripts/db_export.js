// Copy the whole TurfX database into one file, to load on another laptop with db_import.js.
//   node scripts/db_export.js            -> writes turfx_db_export.json next to the backend folder
//   node scripts/db_export.js out.json   -> writes to the path you give
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const mongoose = require('mongoose');
const { EJSON } = mongoose.mongo.BSON;

const out = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'turfx_db_export.json'));

(async () => {
    await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
    const db = mongoose.connection.db;
    const dump = {};
    for (const { name } of await db.listCollections().toArray()) {
        if (name.startsWith('system.')) continue;
        dump[name] = await db.collection(name).find().toArray();
        console.log(`${name}: ${dump[name].length}`);
    }
    // canonical EJSON keeps ObjectIds, dates and binary images exactly as they are
    fs.writeFileSync(out, EJSON.stringify(dump, { relaxed: false }));
    console.log(`saved ${(fs.statSync(out).size / 1048576).toFixed(1)} MB to ${out}`);
    process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
