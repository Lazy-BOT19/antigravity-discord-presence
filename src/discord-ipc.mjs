import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const OPCODE = Object.freeze({
  HANDSHAKE: 0,
  FRAME: 1,
  CLOSE: 2,
  PING: 3,
  PONG: 4,
});

export function encodeFrame(opcode, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const frame = Buffer.allocUnsafe(8 + body.length);
  frame.writeInt32LE(opcode, 0);
  frame.writeInt32LE(body.length, 4);
  body.copy(frame, 8);
  return frame;
}

export class FrameParser {
  constructor() {
    this.buffer = Buffer.alloc(0);
  }

  push(chunk) {
    this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);
    const frames = [];

    while (this.buffer.length >= 8) {
      const opcode = this.buffer.readInt32LE(0);
      const length = this.buffer.readInt32LE(4);
      if (length < 0 || length > 16 * 1024 * 1024) {
        this.buffer = Buffer.alloc(0);
        throw new Error(`Invalid Discord IPC frame length: ${length}`);
      }
      if (this.buffer.length < 8 + length) break;

      const body = this.buffer.subarray(8, 8 + length).toString('utf8');
      this.buffer = this.buffer.subarray(8 + length);

      let data = null;
      try {
        data = body ? JSON.parse(body) : null;
      } catch {
        data = { raw: body };
      }
      frames.push({ opcode, data });
    }

    return frames;
  }
}

let cachedDarwinTmpDir = null;

function getDarwinTempDir() {
  if (cachedDarwinTmpDir !== null) return cachedDarwinTmpDir;
  if (process.platform !== 'darwin') {
    cachedDarwinTmpDir = '';
    return cachedDarwinTmpDir;
  }
  try {
    cachedDarwinTmpDir = execFileSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], {
      encoding: 'utf8',
      timeout: 1000,
    }).trim();
  } catch {
    cachedDarwinTmpDir = '';
  }
  return cachedDarwinTmpDir;
}

export function discoverIpcSockets() {
  if (process.platform === 'win32') {
    const pipes = [];
    for (let i = 0; i < 10; i += 1) {
      pipes.push(`\\\\?\\pipe\\discord-ipc-${i}`);
    }
    return pipes;
  }

  const baseDirs = new Set();
  const candidates = [
    process.env.XDG_RUNTIME_DIR,
    process.env.TMPDIR,
    process.env.TMP,
    process.env.TEMP,
    getDarwinTempDir(),
    os.tmpdir(),
    '/tmp',
  ];

  for (const dir of candidates) {
    if (!dir) continue;
    const clean = path.resolve(dir);
    baseDirs.add(clean);
    baseDirs.add(path.join(clean, 'app', 'com.discordapp.Discord'));
    baseDirs.add(path.join(clean, 'app', 'com.discordapp.DiscordCanary'));
    baseDirs.add(path.join(clean, 'app', 'com.discordapp.DiscordPTB'));
    baseDirs.add(path.join(clean, 'snap.discord'));
    baseDirs.add(path.join(clean, 'discord-ipc'));
  }

  const sockets = [];
  const seen = new Set();

  for (const dir of baseDirs) {
    for (let i = 0; i < 10; i += 1) {
      const sockPath = path.join(dir, `discord-ipc-${i}`);
      if (seen.has(sockPath)) continue;
      seen.add(sockPath);
      try {
        if (fs.existsSync(sockPath)) {
          sockets.push(sockPath);
        }
      } catch {
        // Ignore inaccessible paths
      }
    }
  }

  return sockets;
}

export class DiscordIpcClient extends EventEmitter {
  constructor(clientId, options = {}) {
    super();
    this.clientId = String(clientId || '').trim();
    this.requestTimeoutMs = options.requestTimeoutMs ?? 5000;
    this.socket = null;
    this.socketPath = null;
    this.parser = new FrameParser();
    this.pending = new Map();
    this.connected = false;
    this.ready = false;
    this.user = null;
    this.destroyed = false;
  }

  async connect() {
    if (!this.clientId) {
      throw new Error('Missing Discord Application Client ID');
    }

    const paths = discoverIpcSockets();
    if (paths.length === 0) {
      throw new Error('Discord IPC socket not found. Is Discord desktop running?');
    }

    let lastError = null;
    for (const sockPath of paths) {
      try {
        await this._connectToPath(sockPath);
        return { socketPath: this.socketPath, user: this.user };
      } catch (err) {
        lastError = err;
        this._teardownSocket(true);
      }
    }

    throw lastError || new Error('Unable to connect to Discord IPC');
  }

  _connectToPath(sockPath) {
    this.parser = new FrameParser();
    this.socketPath = sockPath;

    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };

      const timer = setTimeout(() => {
        fail(new Error(`Timed out connecting to ${sockPath}`));
      }, this.requestTimeoutMs);

      const socket = net.createConnection(sockPath);
      this.socket = socket;

      socket.once('connect', () => {
        this.connected = true;
        const handshake = { v: 1, client_id: this.clientId };
        try {
          socket.write(encodeFrame(OPCODE.HANDSHAKE, handshake));
        } catch (err) {
          fail(err);
        }
      });

      socket.on('data', (chunk) => {
        let frames;
        try {
          frames = this.parser.push(chunk);
        } catch (err) {
          fail(err);
          this.emit('error', err);
          return;
        }

        for (const frame of frames) {
          if (frame.opcode === OPCODE.PING) {
            this._writeRaw(OPCODE.PONG, frame.data ?? {});
            continue;
          }

          if (frame.opcode === OPCODE.CLOSE) {
            const msg = frame.data?.message || `Discord closed IPC (${frame.data?.code ?? 'unknown'})`;
            const closeErr = new Error(msg);
            fail(closeErr);
            this._handleClose(closeErr);
            return;
          }

          if (frame.opcode === OPCODE.FRAME && frame.data) {
            if (frame.data.evt === 'READY') {
              this.ready = true;
              this.user = frame.data.data?.user || null;
              if (!settled) {
                settled = true;
                clearTimeout(timer);
                resolve({ socketPath: this.socketPath, user: this.user });
              }
              this.emit('ready', this.user);
              continue;
            }

            if (frame.data.evt === 'ERROR' && !this.ready) {
              const errMsg = frame.data.data?.message || 'Discord IPC handshake rejected';
              fail(new Error(errMsg));
              return;
            }

            const nonce = frame.data.nonce;
            if (nonce && this.pending.has(nonce)) {
              const entry = this.pending.get(nonce);
              this.pending.delete(nonce);
              clearTimeout(entry.timer);
              if (frame.data.evt === 'ERROR') {
                entry.reject(new Error(frame.data.data?.message || 'Discord IPC error'));
              } else {
                entry.resolve(frame.data);
              }
            }
          }
        }
      });

      socket.on('error', (err) => {
        fail(err);
        if (this.ready) {
          this.emit('error', err);
        }
      });

      socket.on('close', () => {
        const wasReady = this.ready;
        fail(new Error(`Socket closed before READY: ${sockPath}`));
        if (wasReady) {
          this._handleClose();
        }
      });
    });
  }

  _writeRaw(opcode, payload) {
    if (!this.socket || this.socket.destroyed) return false;
    this.socket.write(encodeFrame(opcode, payload));
    return true;
  }

  sendCommand(cmd, args = {}) {
    if (!this.ready || !this.socket || this.socket.destroyed) {
      return Promise.reject(new Error('Discord IPC client is not ready'));
    }

    const nonce = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(nonce);
        reject(new Error(`Discord IPC command timed out: ${cmd}`));
      }, this.requestTimeoutMs);

      this.pending.set(nonce, { resolve, reject, timer });
      try {
        this._writeRaw(OPCODE.FRAME, { cmd, args, nonce });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(nonce);
        reject(err);
      }
    });
  }

  async setActivity(activity, pid = process.pid) {
    return this.sendCommand('SET_ACTIVITY', {
      pid,
      activity: activity ?? null,
    });
  }

  async clearActivity(pid = process.pid) {
    return this.sendCommand('SET_ACTIVITY', {
      pid,
      activity: null,
    });
  }

  _handleClose(reason = null) {
    if (this.destroyed) return;
    this._teardownSocket(false);
    this.emit('disconnect', reason);
  }

  _teardownSocket(silent) {
    this.connected = false;
    this.ready = false;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Discord IPC connection closed'));
    }
    this.pending.clear();

    if (this.socket) {
      const sock = this.socket;
      this.socket = null;
      if (silent) {
        sock.removeAllListeners();
      }
      try {
        sock.destroy();
      } catch {
        // Ignore teardown errors
      }
    }
  }

  close() {
    this.destroyed = true;
    this._teardownSocket(true);
  }
}
