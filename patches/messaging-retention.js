'use strict';

const fs = require('fs');
const path = require('path');
const nconf = require('nconf');
const winston = require('winston');

const db = require('../database');
const cron = require('../cron');
const notifications = require('../notifications');

const CHAT_RETENTION_HOURS = parseInt(process.env.CHAT_RETENTION_HOURS || '72', 10);
const CHAT_RETENTION_MS = CHAT_RETENTION_HOURS * 60 * 60 * 1000;
const UPLOAD_FILES_DIR = path.join(nconf.get('upload_path') || path.join(__dirname, '../../public/uploads'), 'files');

const Retention = module.exports;
Retention.RETENTION_MS = CHAT_RETENTION_MS;

function extractLocalUploadFiles(content) {
	if (!content || typeof content !== 'string') {
		return [];
	}
	const matches = new Set();
	const rx = /\/assets\/uploads\/files\/([a-zA-Z0-9._-]+)/g;
	let m;
	while ((m = rx.exec(content)) !== null) {
		const basename = path.basename(m[1]);
		if (basename && !basename.includes('..')) {
			matches.add(basename);
		}
	}
	return Array.from(matches);
}

async function cleanupUnreferencedFiles(filenames) {
	if (!filenames.length) {
		return 0;
	}
	let deleted = 0;
	for (const filename of filenames) {
		const fullPath = path.join(UPLOAD_FILES_DIR, filename);
		if (!fullPath.startsWith(UPLOAD_FILES_DIR)) {
			continue;
		}
		try {
			await fs.promises.access(fullPath);
		} catch {
			continue;
		}
		// Ensure no remaining forum post still references this file before unlinking
		const escaped = filename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const referencedInPost = await db.client
			.collection('objects')
			.findOne({ _key: /^post:[0-9]+$/, content: { $regex: escaped } }, { projection: { _id: 1 } });
		if (referencedInPost) {
			continue;
		}
		const referencedInMsg = await db.client
			.collection('objects')
			.findOne({ _key: /^message:[0-9]+$/, content: { $regex: escaped } }, { projection: { _id: 1 } });
		if (referencedInMsg) {
			continue;
		}
		try {
			await fs.promises.unlink(fullPath);
			deleted += 1;
		} catch (err) {
			if (err.code !== 'ENOENT') {
				winston.warn(`[chat-retention] Failed to unlink ${filename}: ${err.message}`);
			}
		}
	}
	return deleted;
}

Retention.purgeExpired = async function () {
	const Messaging = require('./index');
	const cutoff = Date.now() - CHAT_RETENTION_MS;
	let totalMessagesPurged = 0;
	let totalFilesRemoved = 0;
	let totalRoomsDeleted = 0;
	const candidateFiles = new Set();

	// 1. Purge all expired chat messages in batches of 500
	while (true) {
		const expiredMids = await db.getSortedSetRangeByScore('messages:mid', 0, 500, '-inf', cutoff);
		if (!expiredMids || !expiredMids.length) {
			break;
		}
		const rawMessages = await db.getObjects(expiredMids.map(mid => `message:${mid}`));
		for (const msg of rawMessages) {
			if (msg && msg.content) {
				extractLocalUploadFiles(msg.content).forEach(f => candidateFiles.add(f));
			}
		}

		await Messaging.purgeMessage(expiredMids);
		// Also remove any reaction keys & residual message records
		const extraKeys = [];
		for (const mid of expiredMids) {
			extraKeys.push(`message:${mid}`, `mid:${mid}:reactions`, `mid:${mid}:replies`);
		}
		await db.deleteAll(extraKeys);
		if (db.client) {
			await db.client.collection('objects').deleteMany({
				_key: { $in: expiredMids.map(mid => new RegExp(`^mid:${mid}:reaction`)) },
			});
			// Ensure searchchat never retains anything
			await db.client.collection('searchchat').deleteMany({});
		}
		totalMessagesPurged += expiredMids.length;
		if (expiredMids.length < 500) {
			break;
		}
	}

	// 2. Purge expired chat notifications (>72h)
	const expiredNotifIds = await db.getSortedSetRangeByScore('notifications', 0, -1, '-inf', cutoff);
	const chatNotifs = (expiredNotifIds || []).filter(nid => typeof nid === 'string' && nid.startsWith('chat_'));
	if (chatNotifs.length) {
		await notifications.rescind(chatNotifs);
	}

	// 3. Remove unreferenced attachments from purged chat messages
	if (candidateFiles.size > 0) {
		totalFilesRemoved = await cleanupUnreferencedFiles(Array.from(candidateFiles));
	}

	// 4. Prune empty inactive non-public (DM/group) rooms older than 72h to minimize social-graph metadata
	const roomIds = await db.getSortedSetRange('chat:rooms', 0, -1);
	if (roomIds && roomIds.length) {
		const rooms = await Messaging.getRoomsData(roomIds);
		const roomsToDelete = [];
		for (const room of rooms) {
			if (!room || room.public) {
				continue; // Keep permanent public chat rooms intact
			}
			const remainingCount = await db.sortedSetCard(`chat:room:${room.roomId}:mids`);
			if (remainingCount === 0 && (parseInt(room.timestamp, 10) || 0) < cutoff) {
				roomsToDelete.push(room.roomId);
			}
		}
		if (roomsToDelete.length) {
			await Messaging.deleteRooms(roomsToDelete);
			totalRoomsDeleted = roomsToDelete.length;
		}
	}

	if (totalMessagesPurged > 0 || totalFilesRemoved > 0 || totalRoomsDeleted > 0) {
		winston.info(
			`[chat-retention] Purged ${totalMessagesPurged} expired messages, ${totalFilesRemoved} attachments, ${totalRoomsDeleted} empty private rooms`
		);
	}
	return { totalMessagesPurged, totalFilesRemoved, totalRoomsDeleted };
};

Retention.init = async function () {
	if (!nconf.get('runJobs')) {
		return;
	}
	// Run immediately on startup (covers extended downtime / restore)
	try {
		await Retention.purgeExpired();
	} catch (err) {
		winston.error(`[chat-retention] Startup purge failed: ${err.stack}`);
	}

	// Run every 15 minutes
	await cron.addJob({
		name: 'chat:retention:purge',
		cronTime: '*/15 * * * *',
		onTick: async () => {
			try {
				await Retention.purgeExpired();
			} catch (err) {
				winston.error(`[chat-retention] Scheduled purge failed: ${err.stack}`);
			}
		},
	});
};
