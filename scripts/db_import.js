// Load a file made by db_export.js into this laptop's MongoDB.
// It REPLACES every collection that is in the file, so run it only on the laptop that should receive the copy.
//   node scripts/db_import.js turfx_db_export.json
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const mongoose = require('mongoose');
const { EJSON } = mongoose.mongo.BSON;

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
    console.error('usage: node scripts/db_import.js <path to turfx_db_export.json>');
    process.exit(1);
}

(async () => {
    const dump = EJSON.parse(fs.readFileSync(file, 'utf8'), { relaxed: false });
    await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
    const db = mongoose.connection.db;
    for (const [name, docs] of Object.entries(dump)) {
        await db.collection(name).deleteMany({});
        if (docs.length) await db.collection(name).insertMany(docs, { ordered: false });
        console.log(`${name}: ${docs.length}`);
    }
    console.log(`imported into ${db.databaseName}`);
    process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
