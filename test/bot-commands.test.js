import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildBotCommandReply,
  createCommandCooldown,
  extractMessageText,
  formatBotUptime,
  isStaleCommandMessage,
  messageTimestampMs,
  parseBotCommand,
  shouldHandleIncomingChatMessage,
} from '../server/bot-commands.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('shouldHandleIncomingChatMessage hanya menerima chat masuk dari orang lain', () => {
  assert.equal(shouldHandleIncomingChatMessage({
    key: { id: 'm1', remoteJid: '628123456789@s.whatsapp.net', fromMe: false },
    message: { conversation: '.menu' },
  }), true);

  assert.equal(shouldHandleIncomingChatMessage({
    key: { id: 'm2', remoteJid: '123456@lid', fromMe: false },
    message: { extendedTextMessage: { text: '.owner' } },
  }), true);

  assert.equal(shouldHandleIncomingChatMessage({
    key: { id: 'm3', remoteJid: '120363000000000@g.us', participant: '628111@s.whatsapp.net', fromMe: false },
    message: { conversation: '.menu' },
  }), true);

  // Tolak pesan sendiri, story/status, newsletter, reaction, protocol, dan kosong.
  assert.equal(shouldHandleIncomingChatMessage({
    key: { id: 'm4', remoteJid: '628123456789@s.whatsapp.net', fromMe: true },
    message: { conversation: '.menu' },
  }), false);
  assert.equal(shouldHandleIncomingChatMessage({
    key: { id: 'm5', remoteJid: 'status@broadcast', fromMe: false },
    message: { conversation: '.menu' },
  }), false);
  assert.equal(shouldHandleIncomingChatMessage({
    key: { id: 'm6', remoteJid: '12345@newsletter', fromMe: false },
    message: { conversation: '.menu' },
  }), false);
  assert.equal(shouldHandleIncomingChatMessage({
    key: { id: 'm7', remoteJid: '628123456789@s.whatsapp.net', fromMe: false },
    message: { reactionMessage: { text: '👍' } },
  }), false);
  assert.equal(shouldHandleIncomingChatMessage({
    key: { id: 'm8', remoteJid: '628123456789@s.whatsapp.net', fromMe: false },
    message: { protocolMessage: { type: 0 } },
  }), false);
  assert.equal(shouldHandleIncomingChatMessage({
    key: { id: 'm9', remoteJid: '628123456789@s.whatsapp.net', fromMe: false },
    message: {},
  }), false);
});

test('extractMessageText membaca teks biasa, caption media, dan pesan terbungkus', () => {
  assert.equal(extractMessageText({ message: { conversation: '  .menu  ' } }), '.menu');
  assert.equal(extractMessageText({ message: { extendedTextMessage: { text: '.owner' } } }), '.owner');
  assert.equal(extractMessageText({ message: { imageMessage: { caption: '.menu' } } }), '.menu');
  assert.equal(extractMessageText({
    message: {
      ephemeralMessage: {
        message: {
          viewOnceMessageV2: {
            message: { conversation: '.info' },
          },
        },
      },
    },
  }), '.info');
  assert.equal(extractMessageText({
    message: { editedMessage: { message: { extendedTextMessage: { text: '.ping' } } } },
  }), '.ping');
  assert.equal(extractMessageText({ message: { stickerMessage: {} } }), '');
});

test('parseBotCommand mem-parsing prefix dan mengabaikan chat biasa', () => {
  assert.deepEqual(parseBotCommand('.menu'), {
    prefix: '.',
    command: 'menu',
    args: [],
    raw: '.menu',
  });
  assert.deepEqual(parseBotCommand('  .OWNER sekarang  '), {
    prefix: '.',
    command: 'owner',
    args: ['sekarang'],
    raw: '.OWNER sekarang',
  });
  assert.deepEqual(parseBotCommand('. menu'), {
    prefix: '.',
    command: 'menu',
    args: [],
    raw: '. menu',
  });
  assert.equal(parseBotCommand('halo apa kabar'), null);
  assert.equal(parseBotCommand('...'), null);
  assert.equal(parseBotCommand('.'), null);
  assert.equal(parseBotCommand('.@test'), null);
  assert.equal(parseBotCommand('menu'), null);
});

test('buildBotCommandReply membangun balasan .menu, .owner, .info, .ping dan mengabaikan perintah asing', () => {
  const fixedNow = new Date('2026-12-28T03:30:00.000Z'); // 10.30 WIB (Pagi)
  const ctx = {
    botLabel: 'Bot ReadSW Test',
    mode: 'readonly_readsw',
    autoReaction: true,
    emojiMode: 'both',
    delayMinSeconds: 2,
    delayMaxSeconds: 8,
    online24: true,
    workerStatus: 'running',
    uptimeMs: 3_665_000,
    senderName: 'Budi',
    latencyMs: 42,
    now: fixedNow,
    owner: {
      botOwnerName: 'Pemilik Akun',
      botOwnerRole: 'Member',
      botNumber: '6281234567890',
      adminName: 'WILYKUN',
      adminUsername: 'WILYKUN',
      developerName: 'Comperid Bang Wily',
      whatsappNumber: '6289688206739',
      whatsappUrl: 'https://wa.me/6289688206739',
      telegramUrl: 'https://t.me/Wilykun1994',
      facebookUrl: 'https://www.facebook.com/wily.kun.1/',
    },
  };

  const menu = buildBotCommandReply(parseBotCommand('.menu'), ctx);
  assert.equal(menu.command, 'menu');
  assert.match(menu.text, /Halo \*Budi\*, selamat Pagi!/);
  assert.match(menu.text, /Bot ReadSW Test/);
  assert.match(menu.text, /\.menu/);
  assert.match(menu.text, /\.owner/);
  assert.match(menu.text, /\.info/);
  assert.match(menu.text, /\.ping/);

  assert.equal(buildBotCommandReply(parseBotCommand('.help'), ctx)?.command, 'menu');

  const owner = buildBotCommandReply(parseBotCommand('.owner'), ctx);
  assert.equal(owner.command, 'owner');
  assert.match(owner.text, /Pemilik Akun \(Member\)/);
  assert.match(owner.text, /https:\/\/wa\.me\/6281234567890/);
  assert.match(owner.text, /WILYKUN \(@WILYKUN\)/);
  assert.match(owner.text, /Comperid Bang Wily/);
  assert.match(owner.text, /https:\/\/wa\.me\/6289688206739/);
  assert.match(owner.text, /https:\/\/t\.me\/Wilykun1994/);
  assert.equal(buildBotCommandReply(parseBotCommand('.admin'), ctx)?.command, 'owner');
  assert.equal(buildBotCommandReply(parseBotCommand('.pemilik'), ctx)?.command, 'owner');

  const info = buildBotCommandReply(parseBotCommand('.status'), ctx);
  assert.equal(info.command, 'info');
  assert.match(info.text, /Read Only \+ ReadSW/);
  assert.match(info.text, /2–8 detik/);
  assert.match(info.text, /1 jam 1 mnt/);

  const ping = buildBotCommandReply(parseBotCommand('.ping'), ctx);
  assert.equal(ping.command, 'ping');
  assert.match(ping.text, /Pong!/);
  assert.match(ping.text, /42 ms/);

  assert.equal(buildBotCommandReply(parseBotCommand('.tidakada'), ctx), null);
});

test('createCommandCooldown mencegah spam perintah berulang dalam jeda singkat', () => {
  const cooldown = createCommandCooldown(2_000, 10);
  assert.equal(cooldown.allow('a:menu', 1000), true);
  assert.equal(cooldown.allow('a:menu', 1500), false);
  assert.equal(cooldown.allow('b:menu', 1500), true);
  assert.equal(cooldown.allow('a:owner', 1500), true);
  assert.equal(cooldown.allow('a:menu', 3000), true);
});

test('messageTimestampMs dan isStaleCommandMessage menangani berbagai format timestamp', () => {
  const nowSec = 1_790_000_000;
  assert.equal(messageTimestampMs({ messageTimestamp: nowSec }), nowSec * 1000);
  assert.equal(messageTimestampMs({ messageTimestamp: String(nowSec) }), nowSec * 1000);
  assert.equal(messageTimestampMs({ messageTimestamp: { toNumber: () => nowSec } }), nowSec * 1000);
  assert.equal(messageTimestampMs({ messageTimestamp: { low: nowSec, high: 0 } }), nowSec * 1000);
  assert.equal(isStaleCommandMessage({ messageTimestamp: nowSec - 180 }, nowSec * 1000), true);
  assert.equal(isStaleCommandMessage({ messageTimestamp: nowSec - 10 }, nowSec * 1000), false);
});

test('formatBotUptime memformat durasi dengan rapi', () => {
  assert.equal(formatBotUptime(0), '0 dtk');
  assert.equal(formatBotUptime(15_000), '15 dtk');
  assert.equal(formatBotUptime(125_000), '2 mnt 5 dtk');
  assert.equal(formatBotUptime(3_720_000), '1 jam 2 mnt');
  assert.equal(formatBotUptime(90_060_000), '1 hari 1 jam 1 mnt');
});

test('pairing-manager dan server/index.js terhubung dengan handler perintah chat', async () => {
  const managerJs = await fs.readFile(path.join(ROOT, 'server', 'pairing-manager.js'), 'utf8');
  const indexJs = await fs.readFile(path.join(ROOT, 'server', 'index.js'), 'utf8');

  assert.match(managerJs, /from '\.\/bot-commands\.js'/);
  assert.match(managerJs, /getBotOwnerInfo = \(\) => null/);
  assert.match(managerJs, /if \(type === 'notify'\) queueCommandMessage\(message\);/);
  assert.match(managerJs, /socket\.sendMessage\(remoteJid, \{ text: reply\.text \}, \{ quoted: message \}\)/);
  assert.match(indexJs, /getBotOwnerInfo: \(userId\) => \{/);
});
