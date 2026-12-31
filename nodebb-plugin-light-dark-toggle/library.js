'use strict';

const { mode, migrate } = require('./modes');
const db = require.main.require('./src/database');
const nconf = require('nconf');
const jsesc = require('jsesc');

exports.init = async function () {
    if (nconf.get('isPrimary') && nconf.get('database') === 'mongo') {
        const count = await migrate(db);
        if (count !== undefined) require('winston').info('[light-dark-toggle] Migrated %d skin preferences', count);
    }
};

exports.normalize = async function (data) {
    const skin = data.settings.bootswatchSkin;
    if (skin !== undefined && skin !== '') data.settings.bootswatchSkin = mode(skin);
    return data;
};

exports.config = async function (config) {
    // Core has already resolved the account preference. Hide Harmony's dropdown.
    config.disableCustomUserSkins = true;
    config.defaultBootswatchSkin = '';
    config.bootswatchSkin = mode(config.bootswatchSkin) === 'darkly' ? 'darkly' : '';
    return config;
};

exports.header = async function (data) {
    const { req, templateData } = data;
    if (req.uid === 0) {
        const choice = req.cookies?.['forum-mode'];
        const config = templateData.config;
        config.followSystemMode = choice !== 'darkly' && choice !== 'noskin';
        config.bootswatchSkin = choice === 'darkly' ? 'darkly' : '';
        templateData.bootswatchSkin = config.bootswatchSkin;
        templateData.configJSON = jsesc(JSON.stringify(config), { isScriptContext: true });
    }
    return data;
};

exports.settingsPage = async function (data) {
    data.templateData.disableCustomUserSkins = true;
    data.templateData.bootswatchSkinOptions = [];
    return data;
};
