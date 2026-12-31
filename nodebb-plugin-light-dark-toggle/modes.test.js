'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mode, migrate } = require('./modes');

test('maps the seven dark skins and defaults other values to light', () => {
    for (const skin of ['cyborg', 'darkly', 'quartz', 'slate', 'solar', 'superhero', 'vapor']) {
        assert.equal(mode(skin), 'darkly');
    }
    for (const skin of ['noskin', 'flatly', 'morph', 'custom', '', undefined, null]) {
        assert.equal(mode(skin), 'noskin');
    }
});

test('migration only changes old user skins, preserves concurrent edits and runs once', async () => {
    const rows = ['solar', 'cosmo', 'unknown', '', 'darkly', 'noskin', undefined, 'cyborg'].map(
        (bootswatchSkin, i) => ({ _id: i, _key: 'user:' + (i + 1) + ':settings', bootswatchSkin })
    );
    rows.push({ _id: 8, _key: 'config', bootswatchSkin: 'slate' });
    let done;
    const invalidated = [];
    const collection = {
        find(query) {
            return rows.filter(r => query._key.test(r._key) && r.bootswatchSkin !== undefined &&
                !query.bootswatchSkin.$nin.includes(r.bootswatchSkin));
        },
        async updateOne(filter, update) {
            const row = rows[filter._id];
            if (row._id === 7) row.bootswatchSkin = 'noskin';
            if (filter.bootswatchSkin.$eq !== row.bootswatchSkin) return { modifiedCount: 0 };
            Object.assign(row, update.$set);
            return { modifiedCount: 1 };
        },
    };
    const db = {
        get: () => done, set: (key, value) => { done = value; },
        client: { collection: () => collection }, objectCache: { del: key => invalidated.push(key) },
    };
    assert.equal(await migrate(db), 3);
    assert.deepEqual(rows.map(r => r.bootswatchSkin),
        ['darkly', 'noskin', 'noskin', '', 'darkly', 'noskin', undefined, 'noskin', 'slate']);
    assert.equal(invalidated.length, 4);
    assert.equal(await migrate(db), undefined);
});
