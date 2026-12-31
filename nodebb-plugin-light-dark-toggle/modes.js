'use strict';

// Matches NodeBB 4.17.4's dark group in src/meta/css.js.
const dark = new Set(['cyborg', 'darkly', 'quartz', 'slate', 'solar', 'superhero', 'vapor']);
const key = 'light-dark-toggle:migration:v1';

function mode(skin) {
    return dark.has(skin) ? 'darkly' : 'noskin';
}

async function migrate(db) {
    if (await db.get(key)) return;
    const objects = db.client.collection('objects');
    const cursor = objects.find({
        _key: /^user:[1-9][0-9]*:settings$/,
        bootswatchSkin: { $exists: true, $nin: ['', 'noskin', 'darkly'] },
    }, { projection: { _key: 1, bootswatchSkin: 1 } });
    let count = 0;
    for await (const row of cursor) {
        // Compare the old value so a concurrent user choice always wins.
        const result = await objects.updateOne(
            { _id: row._id, bootswatchSkin: { $eq: row.bootswatchSkin } },
            { $set: { bootswatchSkin: mode(row.bootswatchSkin) } }
        );
        db.objectCache.del(row._key);
        count += result.modifiedCount;
    }
    await db.set(key, '1');
    return count;
}

module.exports = { mode, migrate };
