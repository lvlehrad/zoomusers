import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const sharp = require('/usr/src/app/node_modules/sharp');
const nconf = require('/usr/src/app/node_modules/nconf');
const prestart = require('/usr/src/app/src/prestart');

// Load full NodeBB configuration (upload_path, upload_url, relative_path, etc.)
nconf.argv().env({ separator: '__' });
prestart.loadConfig('/usr/src/app/config.json');

const db = require('/usr/src/app/src/database');
const meta = require('/usr/src/app/src/meta');
const user = require('/usr/src/app/src/user');
const topics = require('/usr/src/app/src/topics');
const posts = require('/usr/src/app/src/posts');
const Messaging = require('/usr/src/app/src/messaging');
const Retention = require('/usr/src/app/src/messaging/retention');
const uploadsController = require('/usr/src/app/src/controllers/uploads');

const NGINX_URL = process.env.NGINX_TEST_URL || 'http://nginx-test:8088';
const SPOOF_IP = '198.51.100.77';
const SPOOF_HEADERS = {
  'X-Forwarded-For': SPOOF_IP,
  'X-Real-IP': SPOOF_IP,
  'Forwarded': `for=${SPOOF_IP}`,
  'CF-Connecting-IP': SPOOF_IP,
  'CF-Connecting-IPv6': '2001:db8::77',
  'True-Client-IP': SPOOF_IP,
  'X-Client-IP': SPOOF_IP,
};

const results = [];
function record(id, name, pass, details) {
  results.push({ id, name, pass: !!pass, details });
  console.log(`[${pass ? 'PASS' : 'FAIL'}] Test ${id}: ${name} — ${details}`);
}

class CookieJar {
  constructor() { this.cookies = new Map(); }
  update(res) {
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of setCookies) {
      const [pair] = c.split(';');
      const idx = pair.indexOf('=');
      if (idx > 0) this.cookies.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
    }
  }
  header() {
    return Array.from(this.cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

async function fetchWithJar(jar, urlPath, opts = {}) {
  const headers = {
    ...SPOOF_HEADERS,
    'Host': 'localhost:4567',
    'Origin': 'http://localhost:4567',
    ...(opts.headers || {}),
  };
  const ck = jar.header();
  if (ck) headers['Cookie'] = ck;
  const res = await fetch(`${NGINX_URL}${urlPath}`, { ...opts, headers, redirect: 'manual' });
  jar.update(res);
  return res;
}

async function loginViaNginx(username, password) {
  const jar = new CookieJar();
  const cfgRes = await fetchWithJar(jar, '/api/config');
  const cfgText = await cfgRes.text();
  if (cfgRes.status !== 200) {
    throw new Error(`/api/config returned HTTP ${cfgRes.status}: ${cfgText.slice(0, 200)}`);
  }
  const cfg = JSON.parse(cfgText);
  const body = new URLSearchParams({ username, password, noscript: 'false' });
  const res = await fetchWithJar(jar, '/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'x-csrf-token': cfg.csrf_token,
      'x-requested-with': 'XMLHttpRequest',
    },
    body: body.toString(),
  });
  return { res, jar, text: await res.text() };
}

function findExternalUrls(html) {
  const matches = [];
  // Scan only auto-loaded browser resource tags & CSS @import (not user-posted clickable <a href> links)
  const tagRx = /<(?:script|img|iframe|object|embed|source|audio|video)\b[^>]*?\bsrc\s*=\s*["'](https?:\/\/[^"']+)["']/gi;
  const linkRx = /<link\b[^>]*?\brel\s*=\s*["'](?:stylesheet|preload|modulepreload|icon|shortcut icon|apple-touch-icon)["'][^>]*?\bhref\s*=\s*["'](https?:\/\/[^"']+)["']/gi;
  const importRx = /@import\s+(?:url\()?["']?(https?:\/\/[^"'\)\s]+)/gi;
  for (const rx of [tagRx, linkRx, importRx]) {
    let m;
    while ((m = rx.exec(html)) !== null) {
      const u = m[1];
      if (!u.startsWith('http://localhost') && !u.startsWith('https://zoomusers.')) {
        matches.push(u);
      }
    }
  }
  return matches;
}

async function main() {
  await db.init();
  await meta.configs.init();
  await db.initSessionStore();

  const mongoCol = db.client.collection('objects');
  const searchChatCol = db.client.collection('searchchat');

  // --- TEST 1: Synthetic Registration & Approval Queue (Zero IP) ---
  const suffix = Date.now().toString().slice(-6);
  const userA = `test_priv_a_${suffix}`;
  const userB = `test_priv_b_${suffix}`;
  const passA = 'PrivTestPassA!2026';
  const passB = 'PrivTestPassB!2026';

  const uidA = await user.create({ username: userA, password: passA });
  const uidB = await user.create({ username: userB, password: passB });
  await user.addToApprovalQueue({ username: `test_q_${suffix}`, password: passA, ip: '203.0.113.55', _opts: '{}' });
  const queuedObj = await db.getObject(`registration:queue:name:test_q_${suffix}`);
  const ipKeysAfterReg = await mongoCol.countDocuments({ _key: /^(ip:|uid:[0-9]+:ip$)/ });
  record(1, 'Synthetic Registration & Approval',
    uidA > 0 && uidB > 0 && (!queuedObj || !queuedObj.ip) && ipKeysAfterReg === 0,
    `uidA=${uidA}, uidB=${uidB}, queueIp=${queuedObj?.ip ?? 'none'}, ipKeys=${ipKeysAfterReg}`);
  await db.delete(`registration:queue:name:test_q_${suffix}`);
  await db.sortedSetRemove('registration:queue', `test_q_${suffix}`);

  // --- TEST 2: Successful & Failed Logins (No IP/UA in Redis session, No IP lockout keys) ---
  const loginAOk = await loginViaNginx(userA, passA);
  const sessCookieA = loginAOk.jar.cookies.get('express.sid') || '';
  // Decode express-session signed cookie s:<sid>.<sig>
  const sidMatch = decodeURIComponent(sessCookieA).match(/^s:([^.]+)\./);
  const sessObjA = sidMatch ? await db.sessionStoreGet(sidMatch[1]) : null;
  const sessHasNoIpOrUa = !!sessObjA && !!sessObjA.meta && !sessObjA.meta.ip && !sessObjA.meta.browser && !sessObjA.meta.platform;

  // Trigger 6 failed logins on Account A (exceeds default 5)
  for (let i = 0; i < 6; i++) {
    await loginViaNginx(userA, 'WrongPassword!999');
  }
  const ipLockoutKeys = await mongoCol.countDocuments({ _key: /^(lockout:ip:|loginAttempts:ip:)/ });
  const acctLockoutExists = await db.exists(`lockout:${uidA}`);
  record(2, 'Successful & Failed Logins',
    loginAOk.res.status === 200 && sessHasNoIpOrUa && ipLockoutKeys === 0 && acctLockoutExists,
    `loginStatus=${loginAOk.res.status}, sessMeta=${JSON.stringify(sessObjA?.meta)}, ipLockoutKeys=${ipLockoutKeys}, perAcctLockout=${acctLockoutExists}`);

  // --- TEST 3: Multi-User Non-Collision (Account B logs in cleanly while Account A is locked out) ---
  const loginBOk = await loginViaNginx(userB, passB);
  record(3, 'Multi-User Non-Collision',
    loginBOk.res.status === 200 && loginBOk.jar.cookies.has('express.sid'),
    `accountBStatus=${loginBOk.res.status} while accountA locked out`);

  // --- TEST 4: Posting, Voting, Chatting & Searching (Zero tracking/IP/searchchat) ---
  const privileges = require('/usr/src/app/src/privileges');
  const allCids = await db.getSortedSetRange('categories:cid', 0, -1);
  let postableCid = null;
  for (const c of allCids) {
    if (await privileges.categories.can('topics:create', c, uidB)) { postableCid = parseInt(c, 10); break; }
  }
  if (!postableCid) {
    // Forum may restrict new users to a verified group; use Topics.create/reply directly on cid of topic 1876
    postableCid = parseInt(await topics.getTopicField(1876, 'cid'), 10) || 1;
  }
  const postRes = await posts.create({ uid: uidB, tid: 1876, content: `Privacy test reply ${suffix}`, ip: SPOOF_IP });
  await posts.upvote(postRes.pid, uidA);
  const searchRes = await fetchWithJar(loginBOk.jar, '/api/search?term=Privacy&in=titlesposts');
  const dmRoomId = await Messaging.newRoom(uidA, { uids: [uidB] });
  const freshMsg = await Messaging.sendMessage({ uid: uidA, roomId: dmRoomId, content: 'Fresh message within 72h window', ip: SPOOF_IP });
  const freshMsgDoc = await db.getObject(`message:${freshMsg.mid}`);
  const t4Checks = {
    msgIp: freshMsgDoc?.ip ?? null,
    postIp: (await db.getObjectField(`post:${postRes.pid}`, 'ip')) ?? null,
    searchchat: await searchChatCol.countDocuments(),
    tidsRead: await mongoCol.countDocuments({ _key: /^uid:[0-9]+:tids_read$/ }),
    tidBookmarks: await mongoCol.countDocuments({ _key: /^tid:[0-9]+:bookmarks$/ }),
    usersOnline: await mongoCol.countDocuments({ _key: 'users:online' }),
    userLastonline: await mongoCol.countDocuments({ _key: /^user:[0-9]+$/, lastonline: { $exists: true } }),
    analytics: await mongoCol.countDocuments({ _key: /^analytics:/ }),
    errors: await mongoCol.countDocuments({ _key: /^errors:/ }),
    ipKeys: await mongoCol.countDocuments({ _key: /^(ip:|uid:[0-9]+:ip$)/ }),
  };
  const t4Pass = searchRes.status === 200 && !t4Checks.msgIp && !t4Checks.postIp &&
    t4Checks.searchchat === 0 && t4Checks.tidsRead === 0 && t4Checks.tidBookmarks === 0 &&
    t4Checks.usersOnline === 0 && t4Checks.userLastonline === 0 && t4Checks.analytics === 0 &&
    t4Checks.errors === 0 && t4Checks.ipKeys === 0;
  record(4, 'Posting, Voting, Chatting & Searching', t4Pass, JSON.stringify(t4Checks));

  // --- TEST 5 & 15: WebSocket / Proxy Header Stripping + Multi-Worker Sticky SID Polling & Reconnect ---
  // Socket.IO v4 Engine.IO polling handshake through Nginx across 2 workers (nodebb:4567 & nodebb:4568)
  const wsJar = loginBOk.jar;
  const wsCfg = await (await fetchWithJar(wsJar, '/api/config')).json();
  const csrfHdr = { 'x-csrf-token': wsCfg.csrf_token };
  const openRes = await fetchWithJar(wsJar, '/socket.io/?EIO=4&transport=polling', { headers: csrfHdr });
  const openText = await openRes.text();
  const sidJsonMatch = openText.match(/\{.*\}/);
  const eioOpen = sidJsonMatch ? JSON.parse(sidJsonMatch[0]) : null;
  let pollingOk = false;
  let reconnectOk = false;
  if (eioOpen && eioOpen.sid) {
    // Send Socket.IO namespace connect "40" and sequential polls on same sid — would 400 if Nginx broke stickiness!
    const postConnect = await fetchWithJar(wsJar, `/socket.io/?EIO=4&transport=polling&sid=${encodeURIComponent(eioOpen.sid)}`, {
      method: 'POST',
      headers: { ...csrfHdr, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: '40',
    });
    const poll1 = await fetchWithJar(wsJar, `/socket.io/?EIO=4&transport=polling&sid=${encodeURIComponent(eioOpen.sid)}`, { headers: csrfHdr });
    const poll2 = await fetchWithJar(wsJar, `/socket.io/?EIO=4&transport=polling&sid=${encodeURIComponent(eioOpen.sid)}`, {
      method: 'POST',
      headers: { ...csrfHdr, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: '42["meta.rooms.enter",{"enter":"chats"}]',
    });
    pollingOk = postConnect.status === 200 && poll1.status === 200 && poll2.status === 200;

    // Simulate reconnect (new Engine.IO handshake)
    const reopen = await fetchWithJar(wsJar, '/socket.io/?EIO=4&transport=polling', { headers: csrfHdr });
    const reopenText = await reopen.text();
    const reopenObj = JSON.parse(reopenText.match(/\{.*\}/)[0]);
    const reopenPost = await fetchWithJar(wsJar, `/socket.io/?EIO=4&transport=polling&sid=${encodeURIComponent(reopenObj.sid)}`, {
      method: 'POST',
      headers: { ...csrfHdr, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: '40',
    });
    reconnectOk = reopen.status === 200 && reopenPost.status === 200;
  }
  const ipKeysAfterWs = await mongoCol.countDocuments({ _key: /^(ip:|uid:[0-9]+:ip$)/ });
  record(5, 'WebSocket & Proxy Header Stripping',
    openRes.status === 200 && ipKeysAfterWs === 0,
    `eioStatus=${openRes.status}, sid=${eioOpen?.sid ?? 'none'}, ipKeys=${ipKeysAfterWs}`);
  record(15, 'Multi-Worker Chat Reliability (Sticky SID Polling & Reconnect)',
    pollingOk && reconnectOk,
    `stickyPollingAcross2Workers=${pollingOk}, reconnect=${reconnectOk}`);

  // --- TEST 6: Image Upload EXIF Stripping ---
  const tmpExifJpg = `/tmp/test-exif-${suffix}.jpg`;
  await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 120, g: 80, b: 200 } },
  })
    .jpeg({ quality: 90 })
    .withExif({
      IFD0: { Make: 'SecretCamera', Model: 'TrackPhone99' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '35 41 21', GPSLongitudeRef: 'E', GPSLongitude: '51 23 20' },
    })
    .toFile(tmpExifJpg);
  const beforeMeta = await sharp(tmpExifJpg).metadata();
  const storedImg = await uploadsController.uploadFile(uidB, {
    name: `exif-test-${suffix}.jpg`,
    path: tmpExifJpg,
    size: fs.statSync(tmpExifJpg).size,
    type: 'image/jpeg',
  });
  const savedDiskPath = path.join('/usr/src/app/public/uploads/files', path.basename(storedImg.url));
  const afterMeta = await sharp(savedDiskPath).metadata();
  record(6, 'Image Upload EXIF Stripping',
    !!beforeMeta.exif && !afterMeta.exif,
    `beforeExifBytes=${beforeMeta.exif?.length || 0}, afterExifBytes=${afterMeta.exif?.length || 0}`);
  fs.rmSync(savedDiskPath, { force: true });

  // --- TEST 13 & 14: 72h Chat Expiration (Read-Time + Permanent Purge + Attachment & Empty Room Cleanup) ---
  const pubRoomId = await Messaging.newRoom(uidA, { uids: [uidB], roomName: `Public Room ${suffix}`, type: 'public' });
  const expiredTs = Date.now() - (73 * 60 * 60 * 1000); // 73 hours ago
  const attachFile = `test-expired-attach-${suffix}.txt`;
  const attachDiskPath = path.join('/usr/src/app/public/uploads/files', attachFile);
  fs.writeFileSync(attachDiskPath, 'sensitive expired chat attachment');

  // Helper: create a message normally, then backdate its timestamp in DB to simulate aging past 72h
  async function createAgedMessage(uid, roomId, content, ageHours) {
    const msg = await Messaging.addMessage({ uid, roomId, content });
    const oldTs = Date.now() - (ageHours * 60 * 60 * 1000);
    await db.setObjectField(`message:${msg.mid}`, 'timestamp', oldTs);
    await db.sortedSetAdd('messages:mid', oldTs, msg.mid);
    await db.sortedSetAdd(`chat:room:${roomId}:mids`, oldTs, msg.mid);
    return msg;
  }

  // Inject expired messages (73h old) in both DM room and public room + an empty expired DM room
  const expDmMsg = await createAgedMessage(
    uidA,
    dmRoomId,
    `Expired secret DM with attachment /assets/uploads/files/${attachFile}`,
    73
  );
  const expPubMsg = await createAgedMessage(
    uidA,
    pubRoomId,
    'Expired public room message',
    73
  );
  const freshPubMsg = await Messaging.addMessage({
    uid: uidB,
    roomId: pubRoomId,
    content: 'Fresh public room message',
  });
  const emptyOldDmRoomId = await Messaging.newRoom(uidA, { uids: [uidB] });
  await db.setObjectField(`chat:room:${emptyOldDmRoomId}`, 'timestamp', expiredTs);

  // Check READ-TIME enforcement BEFORE purge runs!
  const dmReadBeforePurge = await Messaging.getMessages({ callerUid: uidA, uid: uidA, roomId: dmRoomId });
  const directExpiredBeforePurge = await Messaging.getMessageData(expDmMsg.mid, uidA, dmRoomId);
  const pubReadBeforePurge = await Messaging.getMessages({ callerUid: uidA, uid: uidA, roomId: pubRoomId });
  const readTimeBlocksExpired =
    !dmReadBeforePurge.some(m => m.mid === expDmMsg.mid) &&
    dmReadBeforePurge.some(m => m.mid === freshMsg.mid) &&
    directExpiredBeforePurge.length === 0 &&
    !pubReadBeforePurge.some(m => m.mid === expPubMsg.mid) &&
    pubReadBeforePurge.some(m => m.mid === freshPubMsg.mid);

  // Run permanent purge
  const purgeRes = await Retention.purgeExpired();
  const expDmStillInDb = await db.exists(`message:${expDmMsg.mid}`);
  const expPubStillInDb = await db.exists(`message:${expPubMsg.mid}`);
  const freshStillInDb = await db.exists(`message:${freshMsg.mid}`);
  const attachStillOnDisk = fs.existsSync(attachDiskPath);
  const emptyOldRoomStillExists = await db.exists(`chat:room:${emptyOldDmRoomId}`);
  const pubRoomStillExists = await db.exists(`chat:room:${pubRoomId}`);
  const searchChatAfterPurge = await searchChatCol.countDocuments();

  record(13, '72-Hour Chat Expiration (Read-Time + Permanent Purge)',
    readTimeBlocksExpired && !expDmStillInDb && !expPubStillInDb && freshStillInDb,
    `readTimeBlocked=${readTimeBlocksExpired}, expDmInDb=${expDmStillInDb}, expPubInDb=${expPubStillInDb}, freshIntact=${freshStillInDb}, purged=${purgeRes.totalMessagesPurged}`);

  record(14, 'Chat Metadata, Notifications & Attachments Cleanup',
    !attachStillOnDisk && !emptyOldRoomStillExists && pubRoomStillExists && searchChatAfterPurge === 0,
    `attachDeleted=${!attachStillOnDisk}, emptyOldDmDeleted=${!emptyOldRoomStillExists}, publicRoomPreserved=${pubRoomStillExists}, searchchat=${searchChatAfterPurge}`);

  // --- TEST 9: Guest HTML / CSP / Third-Party Request Audit ---
  const guestJar = new CookieJar();
  const guestPages = ['/', '/categories', '/recent', '/login', '/topic/1876'];
  const guestExternal = [];
  let headersOk = true;
  let sampleHeaders = {};
  for (const p of guestPages) {
    const r = await fetchWithJar(guestJar, p);
    const html = await r.text();
    if (p === '/') {
      sampleHeaders = {
        csp: r.headers.get('content-security-policy'),
        referrer: r.headers.get('referrer-policy'),
        xfo: r.headers.get('x-frame-options'),
        xcto: r.headers.get('x-content-type-options'),
        perm: r.headers.get('permissions-policy'),
        xpb: r.headers.get('x-powered-by'),
        server: r.headers.get('server'),
      };
      if (!sampleHeaders.csp?.includes("object-src 'none'") ||
          !sampleHeaders.csp?.includes("img-src 'self' data: blob:") ||
          sampleHeaders.csp?.includes('wss: ws:') ||
          sampleHeaders.referrer !== 'no-referrer' ||
          sampleHeaders.xfo !== 'DENY' ||
          sampleHeaders.xpb !== null) {
        headersOk = false;
      }
    }
    const ext = findExternalUrls(html);
    if (ext.length) guestExternal.push({ page: p, urls: ext.slice(0, 5) });
  }
  record(9, 'Guest CSP, Security Headers & Third-Party Request Audit',
    headersOk && guestExternal.length === 0,
    `headersOk=${headersOk}, externalAssetCount=${guestExternal.length}, xPoweredBy=${sampleHeaders.xpb}`);

  // --- TEST 16: Authenticated Browser Privacy Audit ---
  const slugB = await user.getUserField(uidB, 'userslug');
  const authPages = [`/user/${slugB}/chats`, `/user/${slugB}`, '/recent', '/categories', '/topic/1876'];
  const authExternal = [];
  const authStatuses = {};
  let hasChatNotice = false;
  let cssPath = null;
  for (const p of authPages) {
    let r = await fetchWithJar(loginBOk.jar, p);
    if (r.status === 307 || r.status === 301 || r.status === 302) {
      const loc = r.headers.get('location');
      if (loc && loc.startsWith('/')) {
        r = await fetchWithJar(loginBOk.jar, loc);
      }
    }
    authStatuses[p] = r.status;
    const html = await r.text();
    if (!cssPath) {
      const cssMatch = html.match(/href="(\/assets\/client[^"]*\.css[^"]*)"/);
      if (cssMatch) cssPath = cssMatch[1];
    }
    if (html.includes('auto-delete after 72 hours')) hasChatNotice = true;
    const ext = findExternalUrls(html);
    if (ext.length) authExternal.push({ page: p, urls: ext.slice(0, 5) });
  }
  if (!hasChatNotice && cssPath) {
    const cssRes = await fetchWithJar(loginBOk.jar, cssPath);
    const cssText = await cssRes.text();
    if (cssText.includes('auto-delete after 72 hours')) hasChatNotice = true;
  }
  const allAuth200 = Object.values(authStatuses).every(s => s === 200);
  record(16, 'Authenticated Pages Privacy Audit (Chat, Profile, Topics)',
    allAuth200 && authExternal.length === 0 && hasChatNotice,
    `statuses=${JSON.stringify(authStatuses)}, externalAssetCount=${authExternal.length}, nonE2eeNoticeInCss=${hasChatNotice}`);

  // --- TEST 7: Final MongoDB Forensic Inspection ---
  const forensic = {
    ip_keys: await mongoCol.countDocuments({ _key: /^ip:/ }),
    uid_ip: await mongoCol.countDocuments({ _key: /^uid:[0-9]+:ip$/ }),
    events_with_ip: await mongoCol.countDocuments({ _key: /^event:[0-9]+$/, ip: { $exists: true } }),
    searchchat: await searchChatCol.countDocuments(),
    tids_read: await mongoCol.countDocuments({ _key: /^uid:[0-9]+:tids_read$/ }),
    tid_bookmarks: await mongoCol.countDocuments({ _key: /^tid:[0-9]+:bookmarks$/ }),
    users_online: await mongoCol.countDocuments({ _key: 'users:online' }),
    users_lastonline: await mongoCol.countDocuments({ _key: /^user:[0-9]+$/, lastonline: { $exists: true } }),
    analytics: await mongoCol.countDocuments({ _key: /^analytics:/ }),
    errors: await mongoCol.countDocuments({ _key: /^errors:/ }),
    diffs: await mongoCol.countDocuments({ _key: /^diff:/ }),
    soft_deleted_posts: await mongoCol.countDocuments({ _key: /^post:[0-9]+$/, deleted: 1 }),
    core_users: await mongoCol.countDocuments({ _key: /^user:[0-9]+$/ }),
    core_upvoted_posts: await mongoCol.countDocuments({ _key: /^post:[0-9]+$/, upvotes: { $gt: 0 } }),
  };
  const forensicClean = forensic.ip_keys === 0 && forensic.uid_ip === 0 && forensic.events_with_ip === 0 &&
    forensic.searchchat === 0 && forensic.tids_read === 0 && forensic.tid_bookmarks === 0 &&
    forensic.users_online === 0 && forensic.users_lastonline === 0 && forensic.analytics === 0 &&
    forensic.errors === 0 && forensic.diffs === 0 && forensic.soft_deleted_posts === 0 &&
    forensic.core_users >= 45743 && forensic.core_upvoted_posts >= 25743;
  record(7, 'MongoDB Forensic Inspection', forensicClean, JSON.stringify(forensic));

  // Inject one expired message for Test 17 (downtime recovery on next NodeBB restart)
  const downtimeMsg = await createAgedMessage(uidA, pubRoomId, 'Simulated downtime expired message', 75);
  console.log('DOWNTIME_TEST_MID=' + downtimeMsg.mid);
  console.log('TEST_SUMMARY=' + JSON.stringify(results));

  const failed = results.filter(r => !r.pass);
  await db.close();
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error('TEST RUNNER CRASHED:', err);
  process.exit(2);
});
