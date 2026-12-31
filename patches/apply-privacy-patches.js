'use strict';

const fs = require('fs');
const path = require('path');

const APP_DIR = '/usr/src/app';

function patchFile(relPath, replacements) {
	const fullPath = path.join(APP_DIR, relPath);
	if (!fs.existsSync(fullPath)) {
		throw new Error(`[PRIVACY PATCH FAILED] Missing file: ${relPath}`);
	}
	let content = fs.readFileSync(fullPath, 'utf8');
	for (const { name, target, replacement } of replacements) {
		if (!content.includes(target)) {
			throw new Error(`[PRIVACY PATCH FAILED] Target not found in ${relPath} for patch "${name}"`);
		}
		const occurrences = content.split(target).length - 1;
		if (occurrences !== 1) {
			throw new Error(`[PRIVACY PATCH FAILED] Expected 1 occurrence in ${relPath} for "${name}", found ${occurrences}`);
		}
		content = content.replace(target, replacement);
		console.log(`[PATCH OK] ${relPath} :: ${name}`);
	}
	fs.writeFileSync(fullPath, content, 'utf8');
}

// 0. Install retention module into src/messaging/retention.js
fs.copyFileSync(
	path.join(APP_DIR, 'patches/messaging-retention.js'),
	path.join(APP_DIR, 'src/messaging/retention.js')
);
console.log('[PATCH OK] Installed src/messaging/retention.js');

// 1. src/webserver.js: strip X-Powered-By, sanitize all IP headers & force req.ip='0.0.0.0',
//    strict helmet defaults, and initialize 72h chat retention job on startup
patchFile('src/webserver.js', [
	{
		name: 'init-chat-retention',
		target: '\tawait topicEvents.init();',
		replacement: '\tawait topicEvents.init();\n\tawait require(\'./messaging/retention\').init();',
	},
	{
		name: 'express-zero-ip-and-headers',
		target: '\tapp.set(\'view engine\', \'tpl\');',
		replacement: `\tapp.disable('x-powered-by');
\tapp.use((req, res, next) => {
\t\tdelete req.headers['x-forwarded-for'];
\t\tdelete req.headers['x-real-ip'];
\t\tdelete req.headers['forwarded'];
\t\tdelete req.headers['cf-connecting-ip'];
\t\tdelete req.headers['cf-connecting-ipv6'];
\t\tdelete req.headers['true-client-ip'];
\t\tdelete req.headers['x-client-ip'];
\t\tObject.defineProperty(req, 'ip', { value: '0.0.0.0', configurable: true, enumerable: true });
\t\tObject.defineProperty(req, 'ips', { value: [], configurable: true, enumerable: true });
\t\tnext();
\t});
\tapp.set('view engine', 'tpl');`,
	},
	{
		name: 'helmet-no-referrer',
		target: "\t\treferrerPolicy: { policy: 'strict-origin-when-cross-origin' },",
		replacement: "\t\treferrerPolicy: { policy: 'no-referrer' },",
	},
]);

// 2. src/socket.io/index.js: force socket.ip & socket.request.ip to '0.0.0.0'
patchFile('src/socket.io/index.js', [
	{
		name: 'socket-zero-ip',
		target: '\tsocket.ip = socketIp.getClientIp(socket.request);\n\tsocket.request.ip = socket.ip;',
		replacement: "\tsocket.ip = '0.0.0.0';\n\tsocket.request.ip = '0.0.0.0';",
	},
]);

// 3. src/user/admin.js: disable User.logIP permanently
patchFile('src/user/admin.js', [
	{
		name: 'disable-user-logIP',
		target: `\tUser.logIP = async function (uid, ip) {
\t\tif (!(parseInt(uid, 10) > 0) || !meta.config.logIPs) {
\t\t\treturn;
\t\t}`,
		replacement: `\tUser.logIP = async function () {
\t\treturn;`,
	},
]);

// 4. src/user/auth.js: disable IP-keyed global lockout (prevent 0.0.0.0 DoS) & strip IP from account-locked event
patchFile('src/user/auth.js', [
	{
		name: 'disable-ip-lockout',
		target: `\tUser.auth.logIPAttempt = async function (ip) {
\t\tconst onHourMs = 60 * 60 * 1000;`,
		replacement: `\tUser.auth.logIPAttempt = async function () {
\t\treturn;
\t\tconst onHourMs = 60 * 60 * 1000;`,
	},
	{
		name: 'strip-ip-from-account-locked-event',
		target: `\t\tawait events.log({
\t\t\ttype: 'account-locked',
\t\t\tuid: targetKey === 'dummy' ? 0 : targetKey,
\t\t\tip: ip,
\t\t});`,
		replacement: `\t\tawait events.log({
\t\t\ttype: 'account-locked',
\t\t\tuid: targetKey === 'dummy' ? 0 : targetKey,
\t\t});`,
	},
]);

// 5. src/controllers/authentication.js: strip IP & UA fingerprinting from Redis sessions, stop login online/analytics tracking
patchFile('src/controllers/authentication.js', [
	{
		name: 'strip-session-ip-and-ua',
		target: `\t\t// Associate IP used during login with user account
\t\treq.session.meta.ip = req.ip;

\t\t// Associate metadata retrieved via user-agent
\t\treq.session.meta = _.extend(req.session.meta, {
\t\t\tuuid: uuid,
\t\t\tdatetime: now,
\t\t\tplatform: req.useragent.platform,
\t\t\tbrowser: req.useragent.browser,
\t\t\tversion: req.useragent.version,
\t\t});`,
		replacement: `\t\t// Privacy hardened: store only opaque session uuid and timestamp (no IP, no User-Agent)
\t\treq.session.meta = _.extend(req.session.meta, {
\t\t\tuuid: uuid,
\t\t\tdatetime: now,
\t\t});`,
	},
	{
		name: 'disable-login-online-and-analytics',
		target: `\t\t\tuser.updateLastOnlineTime(uid),
\t\t\tuser.onUserOnline(uid, now),
\t\t\tanalytics.increment('logins'),
\t\t\tdb.incrObjectFieldBy('global', 'loginCount', 1),`,
		replacement: `\t\t\t// Privacy hardened: lastonline, users:online, and login analytics disabled`,
	},
]);

// 6. src/middleware/uploads.js: key upload rate-limit by uid instead of shared 0.0.0.0 IP
patchFile('src/middleware/uploads.js', [
	{
		name: 'upload-ratelimit-by-uid',
		target: "\tconst count = (cache.get(`${req.ip}:uploaded_file_count`) || 0) + req.files.length;\n\tif (count > meta.config.uploadRateLimitThreshold) {\n\t\treturn next(new Error(['[[error:upload-ratelimit-reached]]']));\n\t}\n\tcache.set(`${req.ip}:uploaded_file_count`, count);",
		replacement: "\tconst rateKey = `uid:${req.uid || 'guest'}:uploaded_file_count`;\n\tconst count = (cache.get(rateKey) || 0) + req.files.length;\n\tif (count > meta.config.uploadRateLimitThreshold) {\n\t\treturn next(new Error(['[[error:upload-ratelimit-reached]]']));\n\t}\n\tcache.set(rateKey, count);",
	},
]);

// 7. src/user/online.js: disable lastonline & online presence tracking
patchFile('src/user/online.js', [
	{
		name: 'disable-online-presence',
		target: `\tUser.updateLastOnlineTime = async function (uid) {
\t\tif (utils.isNumber(uid) && !(parseInt(uid, 10) > 0)) {
\t\t\treturn;
\t\t}`,
		replacement: `\tUser.updateLastOnlineTime = async function () {
\t\treturn;`,
	},
	{
		name: 'disable-update-online-users',
		target: `\tUser.updateOnlineUsers = async function (uid) {
\t\tif (!(parseInt(uid, 10) > 0)) {
\t\t\treturn;
\t\t}`,
		replacement: `\tUser.updateOnlineUsers = async function () {
\t\treturn;`,
	},
	{
		name: 'disable-on-user-online',
		target: `\tUser.onUserOnline = async (uid, timestamp) => {
\t\tawait User.setUserField(uid, 'lastonline:offline', 0);
\t\tawait db.sortedSetAdd('users:online', timestamp, uid);
\t\tplugins.hooks.fire('action:user.online', { uid, timestamp });
\t};`,
		replacement: `\tUser.onUserOnline = async () => {};`,
	},
	{
		name: 'is-online-always-false',
		target: `\tUser.isOnline = async function (uid) {
\t\tconst now = Date.now();
\t\tconst isArray = Array.isArray(uid);
\t\tuid = isArray ? uid : [uid];
\t\tconst lastonline = await db.sortedSetScores('users:online', uid);
\t\tconst isOnline = uid.map((uid, index) => (now - lastonline[index]) < (meta.config.onlineCutoff * 60000));
\t\treturn isArray ? isOnline : isOnline[0];
\t};`,
		replacement: `\tUser.isOnline = async function (uid) {
\t\treturn Array.isArray(uid) ? uid.map(() => false) : false;
\t};`,
	},
]);

// 8. src/topics/unread.js: stop persisting per-user topic reading history (tids_read)
patchFile('src/topics/unread.js', [
	{
		name: 'disable-tids-read-persistence',
		target: `\tTopics.markAsRead = async function (tids, uid) {
\t\tif (!Array.isArray(tids) || !tids.length || !utils.isNumber(uid)) {
\t\t\treturn false;
\t\t}`,
		replacement: `\tTopics.markAsRead = async function () {
\t\treturn false;`,
	},
]);

// 9. src/topics/bookmarks.js: stop persisting per-user topic scroll bookmarks (tid:<id>:bookmarks)
patchFile('src/topics/bookmarks.js', [
	{
		name: 'disable-topic-bookmarks-persistence',
		target: `\tTopics.setUserBookmark = async function (tid, uid, index) {
\t\tif (parseInt(uid, 10) <= 0) {
\t\t\treturn;
\t\t}
\t\tawait db.sortedSetAdd(\`tid:\${tid}:bookmarks\`, index, uid);
\t};`,
		replacement: `\tTopics.setUserBookmark = async function () {};`,
	},
]);

// 10. src/analytics.js: stop writing ip:recent and analytics:*
patchFile('src/analytics.js', [
	{
		name: 'disable-unique-visitors-ip',
		target: `async function incrementUniqueVisitors(ip) {
\tif (ip && meta.config.logIPs !== 0) {`,
		replacement: `async function incrementUniqueVisitors() {
\treturn;
\tif (false) {`,
	},
	{
		name: 'disable-analytics-write',
		target: `Analytics.writeData = async function () {
\tconst today = new Date();`,
		replacement: `Analytics.writeData = async function () {
\treturn;
\tconst today = new Date();`,
	},
]);

// 11. src/meta/errors.js: stop writing errors:404
patchFile('src/meta/errors.js', [
	{
		name: 'disable-errors-write',
		target: `Errors.writeData = async function () {
\ttry {`,
		replacement: `Errors.writeData = async function () {
\treturn;
\ttry {`,
	},
	{
		name: 'disable-errors-log404',
		target: `Errors.log404 = function (route) {
\tif (!route) {`,
		replacement: `Errors.log404 = function () {
\treturn;
\tif (false) {`,
	},
]);

// 12. src/events.js: always strip ip from events
patchFile('src/events.js', [
	{
		name: 'always-strip-event-ip',
		target: `\tif (!meta.config.logIPs) {
\t\tdelete data.ip;
\t}`,
		replacement: `\tdelete data.ip;`,
	},
]);

// 13. src/posts/create.js: never write ip onto post docs
patchFile('src/posts/create.js', [
	{
		name: 'never-write-post-ip',
		target: `\t\tif (data.ip && meta.config.logIPs && meta.config.trackIpPerPost) {
\t\t\tpostData.ip = data.ip;
\t\t}`,
		replacement: `\t\t// Privacy hardened: never persist post IP`,
	},
]);

// 14. src/user/approval.js: never write ip into registration approval queue
patchFile('src/user/approval.js', [
	{
		name: 'strip-approval-queue-ip',
		target: '\t\t\tawait User.addToApprovalQueue({ ...userData, ip: req.ip, _opts: JSON.stringify(opts) });',
		replacement: '\t\t\tawait User.addToApprovalQueue({ ...userData, _opts: JSON.stringify(opts) });',
	},
	{
		name: 'omit-ip-in-queue-data',
		target: '\t\t\tip: userData.ip,',
		replacement: '\t\t\t// Privacy hardened: ip omitted from approval queue',
	},
]);

// 15. src/controllers/uploads.js: always strip EXIF/metadata on raster image uploads via sharp re-encode
patchFile('src/controllers/uploads.js', [
	{
		name: 'strip-exif-on-saveFileToLocal',
		target: `\tconst upload = await file.saveFileToLocal(filename, folder, uploadedFile.path, { unique: true });`,
		replacement: `\t// Privacy hardened: re-encode raster images without metadata to strip EXIF/GPS/camera info
\tconst extLower = extension.toLowerCase();
\tif (['.jpg', '.jpeg', '.png', '.webp'].includes(extLower)) {
\t\tconst sharp = require('sharp');
\t\tconst strippedPath = uploadedFile.path + '.stripped' + extLower;
\t\tconst pipeline = sharp(uploadedFile.path, { failOn: 'error' }).rotate();
\t\tif (extLower === '.jpg' || extLower === '.jpeg') {
\t\t\tawait pipeline.jpeg({ quality: 88, mozjpeg: true }).toFile(strippedPath);
\t\t} else if (extLower === '.png') {
\t\t\tawait pipeline.png({ compressionLevel: 9 }).toFile(strippedPath);
\t\t} else {
\t\t\tawait pipeline.webp({ quality: 88 }).toFile(strippedPath);
\t\t}
\t\tawait require('fs').promises.rename(strippedPath, uploadedFile.path);
\t}
\tconst upload = await file.saveFileToLocal(filename, folder, uploadedFile.path, { unique: true });`,
	},
]);

// 16. Mandatory 72h chat retention: zero IP on create, strip plaintext bodyLong from chat notifications,
//     read-time 72h cutoff in getMessageIds & getMessagesData, and disable searchchat indexing
patchFile('src/messaging/create.js', [
	{
		name: 'never-write-chat-ip',
		target: `\t\tif (data.ip && meta.config.logIPs) {
\t\t\tmessage.ip = data.ip;
\t\t}`,
		replacement: `\t\t// Privacy hardened: never persist chat message IP`,
	},
]);

patchFile('src/messaging/notifications.js', [
	{
		name: 'strip-chat-notification-bodyLong',
		target: '\t\t\t\tbodyLong: messageObj.content,',
		replacement: "\t\t\t\tbodyLong: '', // Privacy hardened: never persist chat text in notifications/emails",
	},
]);

patchFile('src/messaging/index.js', [
	{
		name: 'read-time-72h-cutoff-in-getMessageIds',
		target: `async function getMessageIds(roomId, uid, start, stop) {
\tconst isPublic = await db.getObjectField(\`chat:room:\${roomId}\`, 'public');
\tif (parseInt(isPublic, 10) === 1) {
\t\treturn await db.getSortedSetRevRange(
\t\t\t\`chat:room:\${roomId}:mids\`, start, stop,
\t\t);
\t}
\tconst userjoinTimestamp = await db.sortedSetScore(\`chat:room:\${roomId}:uids\`, uid);
\tconst mids = await db.getSortedSetRevRangeByScore(
\t\t\`chat:room:\${roomId}:mids\`, start, stop - start + 1, '+inf', userjoinTimestamp
\t);`,
		replacement: `async function getMessageIds(roomId, uid, start, stop) {
\tconst retentionCutoff = Date.now() - require('./retention').RETENTION_MS;
\tconst isPublic = await db.getObjectField(\`chat:room:\${roomId}\`, 'public');
\tif (parseInt(isPublic, 10) === 1) {
\t\treturn await db.getSortedSetRevRangeByScore(
\t\t\t\`chat:room:\${roomId}:mids\`, start, stop - start + 1, '+inf', retentionCutoff
\t\t);
\t}
\tconst userjoinTimestamp = await db.sortedSetScore(\`chat:room:\${roomId}:uids\`, uid);
\tconst effectiveMinScore = Math.max(parseInt(userjoinTimestamp, 10) || 0, retentionCutoff);
\tconst mids = await db.getSortedSetRevRangeByScore(
\t\t\`chat:room:\${roomId}:mids\`, start, stop - start + 1, '+inf', effectiveMinScore
\t);`,
	},
	{
		name: 'filter-expired-pinned-mids',
		target: '\t\t.filter(({ score }) => score !== null && score !== undefined && score < userjoinTimestamp)',
		replacement: '\t\t.filter(({ score }) => score !== null && score !== undefined && score < userjoinTimestamp && score >= retentionCutoff)',
	},
]);

patchFile('src/messaging/data.js', [
	{
		name: 'read-time-72h-cutoff-in-getMessagesData',
		target: `\t\t\t.filter(Boolean);`,
		replacement: `\t\t\t.filter(msg => msg && (!msg.timestamp || msg.timestamp >= (Date.now() - require('./retention').RETENTION_MS)));`,
	},
]);

patchFile('node_modules/nodebb-plugin-dbsearch/lib/dbsearch.js', [
	{
		name: 'disable-searchchat-save',
		target: `search.actionMessagingSave = async function (hookData) {
\tawait messagesSave([hookData.message]);
};`,
		replacement: `search.actionMessagingSave = async function () {};`,
	},
	{
		name: 'disable-searchchat-restore',
		target: `search.actionMessagingRestore = async function (hookData) {
\tawait messagesSave([hookData.message]);
};`,
		replacement: `search.actionMessagingRestore = async function () {};`,
	},
	{
		name: 'disable-searchchat-edit',
		target: `search.actionMessagingEdit = async function (hookData) {
\tawait messagesSave([hookData.message]);
};`,
		replacement: `search.actionMessagingEdit = async function () {};`,
	},
]);

// 17. src/user/create.js: never write lastonline, users:online, or username history on user creation
patchFile('src/user/create.js', [
	{
		name: 'omit-lastonline-on-create',
		target: `\t\t\tjoindate: timestamp,
\t\t\tlastonline: timestamp,
\t\t\tstatus: 'online',`,
		replacement: `\t\t\tjoindate: timestamp,
\t\t\tstatus: 'offline',`,
	},
	{
		name: 'omit-users-online-and-username-history-on-create',
		target: `\t\t\t['username:uid', userData.uid, userData.username],
\t\t\t[\`user:\${userData.uid}:usernames\`, timestamp, \`\${userData.username}:\${timestamp}\`],
\t\t\t['username:sorted', 0, \`\${userData.username.toLowerCase()}:\${userData.uid}\`],
\t\t\t['userslug:uid', userData.uid, userData.userslug],
\t\t\t['users:joindate', timestamp, userData.uid],
\t\t\t['users:online', timestamp, userData.uid],`,
		replacement: `\t\t\t['username:uid', userData.uid, userData.username],
\t\t\t['username:sorted', 0, \`\${userData.username.toLowerCase()}:\${userData.uid}\`],
\t\t\t['userslug:uid', userData.uid, userData.userslug],
\t\t\t['users:joindate', timestamp, userData.uid],`,
	},
]);

// 18. src/middleware/headers.js: remove X-Powered-By header
patchFile('src/middleware/headers.js', [
	{
		name: 'remove-x-powered-by',
		target: "\t\t\t'X-Powered-By': encodeURI(meta.config['powered-by'] || 'NodeBB'),",
		replacement: "\t\t\t// Privacy hardened: X-Powered-By omitted",
	},
]);

console.log('=== ALL 18 PRIVACY & 72H CHAT RETENTION PATCHES APPLIED SUCCESSFULLY ===');
