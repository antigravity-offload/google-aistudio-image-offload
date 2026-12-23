import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { getOrCreateBridgeToken } from '../mcp/token-store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TEST_PORT = 19399;
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function main() {
  const token = getOrCreateBridgeToken();
  const child = spawn(process.execPath, [path.join(ROOT, 'mcp', 'server.mjs')], {
    env: { ...process.env, AISTUDIO_BRIDGE_PORT: String(TEST_PORT) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  let seq = 0;

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const msg = JSON.parse(trimmed);
    if (msg.id != null && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });

  function rpc(method, params = {}) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`RPC timeout: ${method}`)), 8000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  try {
    // 1. MCP Initialize & tools/list
    const init = await rpc('initialize', { protocolVersion: '2024-11-05' });
    assert.equal(init.result.serverInfo.name, 'aistudio-image-offload-bridge');

    const tools = await rpc('tools/list');
    const names = tools.result.tools.map((t) => t.name);
    assert.ok(names.includes('get_aistudio_status'));
    assert.ok(names.includes('generate_image_aistudio'));

    // 2. Connect mock extension over WebSocket
    const ws = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/ext?token=${token}`);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    ws.send(JSON.stringify({ type: 'hello', version: '1.0.0', paused: false }));

    ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.type === 'request' && msg.action === 'generate_image') {
        ws.send(
          JSON.stringify({
            type: 'response',
            id: msg.id,
            ok: true,
            result: {
              activeModel: 'Nano Banana 3',
              appliedSettings: { resolution: { ok: true, value: '2K' } },
              warnings: [],
              images: [{ mimeType: 'image/png', base64: TINY_PNG_BASE64, width: 1, height: 1 }],
            },
          }),
        );
      }
    });

    // 3. Call generate_image_aistudio and verify direct disk write
    const tmpOut = path.join(os.tmpdir(), `aistudio-check-${Date.now()}.png`);
    const callRes = await rpc('tools/call', {
      name: 'generate_image_aistudio',
      arguments: {
        prompt: 'test icon',
        outputPath: tmpOut,
        resolution: '2K',
        background: 'Transparent',
      },
    });
    assert.ok(!callRes.result.isError, `Expected success, got: ${JSON.stringify(callRes.result)}`);
    assert.ok(fs.existsSync(tmpOut), 'Expected generated PNG file on disk');
    const stat = fs.statSync(tmpOut);
    assert.ok(stat.size > 0, 'Expected non-empty PNG file');
    fs.unlinkSync(tmpOut);
    ws.close();

    console.log('ALL CHECKS PASSED: MCP handshake, WebSocket bridge, and direct PNG disk save verified.');
  } finally {
    child.kill();
  }
}

main().catch((err) => {
  console.error('CHECK FAILED:', err);
  process.exit(1);
});
