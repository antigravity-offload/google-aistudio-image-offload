import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { getOrCreateBridgeToken } from './token-store.mjs';
import { acceptWebSocketUpgrade } from './ws-server.mjs';

const SERVER_NAME = process.env.AISTUDIO_MCP_SERVER_NAME || 'aistudio-image-offload-bridge';
const SERVER_VERSION = '1.0.0';
const BRIDGE_PORT = Number(process.env.AISTUDIO_BRIDGE_PORT || 19224);
const BRIDGE_HOST = '127.0.0.1';
const BRIDGE_TOKEN = getOrCreateBridgeToken();

const MIME_TO_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const EXT_TO_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const TOOLS = [
  {
    name: 'get_aistudio_status',
    description:
      'Check Chrome MV3 extension connectivity to Google AI Studio, current tab URL, active model, and detected Run settings. Pass probeDom: true to inspect page controls for diagnostics.',
    inputSchema: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      additionalProperties: false,
      properties: {
        probeDom: {
          type: 'boolean',
          default: false,
          description: 'Include a compact DOM probe of Run settings controls, buttons, and inputs',
        },
      },
    },
  },
  {
    name: 'generate_image_aistudio',
    description:
      'Generate or edit images via your logged-in Google AI Studio Web tab (Nano Banana 3) using its web quota, applying Run settings and saving full-resolution images directly to disk without consuming Antigravity image tokens.',
    inputSchema: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      additionalProperties: false,
      required: ['prompt', 'outputPath'],
      properties: {
        prompt: {
          type: 'string',
          minLength: 1,
          description: 'Image generation or editing prompt',
        },
        outputPath: {
          type: 'string',
          minLength: 1,
          description:
            'Absolute file path to save the generated image (e.g. d:/MyProject/assets/hero.png). If multiple images are returned, subsequent images are saved with _2, _3 suffixes.',
        },
        model: {
          type: 'string',
          default: 'gemini-nano-banana-3',
          description: 'Target model ID or display name in Google AI Studio (default: gemini-nano-banana-3 / Nano Banana 3)',
        },
        outputFormat: {
          type: 'string',
          enum: ['Images only', 'Images & text'],
          default: 'Images only',
          description: 'Run settings -> Output format toggle',
        },
        aspectRatio: {
          type: 'string',
          description: 'Run settings -> Aspect ratio (e.g. Auto, 1:1, 16:9, 9:16, 4:3, 3:4, 3:2, 2:3, 21:9)',
        },
        resolution: {
          type: 'string',
          description: 'Run settings -> Resolution (e.g. 1K, 2K, 4K)',
        },
        background: {
          type: 'string',
          enum: ['Auto', 'Opaque', 'Transparent'],
          description: 'Run settings -> Background transparency mode (Auto / Opaque / Transparent)',
        },
        thinkingLevel: {
          type: 'string',
          enum: ['Minimal', 'Low', 'Medium', 'High'],
          description: 'Run settings -> Thinking level (Minimal / Medium / High; Low aliases to Minimal)',
        },
        systemInstructions: {
          type: 'string',
          description: 'Optional Run settings -> System instructions text',
        },
        groundingSearch: {
          type: 'boolean',
          description: 'Optional Tools -> Grounding with Google Search toggle',
        },
        imageSearch: {
          type: 'boolean',
          description: 'Optional Tools -> Image search toggle',
        },
        referenceImagePaths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional local absolute file paths of reference images to upload into the prompt for image-to-image editing',
        },
        newChat: {
          type: 'boolean',
          default: true,
          description: 'Start a fresh AI Studio prompt (true) or continue editing in the current thread (false)',
        },
        timeoutMs: {
          type: 'integer',
          minimum: 15000,
          maximum: 600000,
          default: 180000,
          description: 'Maximum milliseconds to wait for image generation to complete',
        },
      },
    },
  },
];

// ============================================================================
// Leader / Follower Bridge Hub (127.0.0.1:19224)
// ============================================================================
let isLeader = false;
let extSocket = null;
let extMeta = { version: null, paused: false, tabUrl: null, currentModel: null };
let reqSeq = 0;
const pendingExtCalls = new Map();

function callExtension(action, payload = {}, timeoutMs = 200000) {
  if (!extSocket || extSocket.closed) {
    return Promise.reject(
      new Error(
        `Chrome MV3 extension is not connected to ws://${BRIDGE_HOST}:${BRIDGE_PORT}/ext. Load the extension/ folder in chrome://extensions and open https://aistudio.google.com/prompts/new_chat`,
      ),
    );
  }
  const id = `ext_${Date.now()}_${++reqSeq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingExtCalls.delete(id);
      reject(new Error(`Chrome extension timed out handling "${action}".`));
    }, timeoutMs);

    pendingExtCalls.set(id, {
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });

    extSocket.sendText(JSON.stringify({ type: 'request', id, action, payload }));
  });
}

function loadReferenceImages(pathsList) {
  if (!Array.isArray(pathsList) || pathsList.length === 0) return [];
  const results = [];
  for (const rawPath of pathsList) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
    const absPath = path.resolve(rawPath.trim());
    if (!fs.existsSync(absPath)) {
      throw new Error(`Reference image not found: ${absPath}`);
    }
    const ext = path.extname(absPath).toLowerCase();
    const mimeType = EXT_TO_MIME[ext] || 'image/png';
    const data = fs.readFileSync(absPath);
    results.push({
      name: path.basename(absPath),
      mimeType,
      base64: data.toString('base64'),
    });
  }
  return results;
}

function resolveSavePath(baseOutputPath, index, mimeType) {
  const abs = path.resolve(baseOutputPath.trim());
  const parsed = path.parse(abs);
  const ext = parsed.ext || MIME_TO_EXT[mimeType] || '.png';
  if (index === 0) {
    return path.join(parsed.dir, `${parsed.name}${ext}`);
  }
  return path.join(parsed.dir, `${parsed.name}_${index + 1}${ext}`);
}

async function executeLocally(toolName, args = {}) {
  const hasExt = Boolean(extSocket && !extSocket.closed);

  if (toolName === 'get_aistudio_status') {
    if (!hasExt) {
      return JSON.stringify(
        {
          extensionConnected: false,
          bridgePort: BRIDGE_PORT,
          hint: `Chrome MV3 extension is not connected to ws://${BRIDGE_HOST}:${BRIDGE_PORT}/ext. Load the extension/ folder in chrome://extensions and open https://aistudio.google.com/prompts/new_chat.`,
        },
        null,
        2,
      );
    }
    const data = await callExtension('status', { probeDom: Boolean(args.probeDom) }, 25000);
    return JSON.stringify(
      {
        extensionConnected: true,
        extensionVersion: extMeta.version,
        bridgePort: BRIDGE_PORT,
        ...data,
      },
      null,
      2,
    );
  }

  if (toolName === 'generate_image_aistudio') {
    const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
    const outputPath = typeof args.outputPath === 'string' ? args.outputPath.trim() : '';
    if (!prompt) throw new Error('Missing required parameter: prompt');
    if (!outputPath) throw new Error('Missing required parameter: outputPath');

    const timeoutMs = Math.min(Math.max(Number(args.timeoutMs || 180000), 15000), 600000);
    const referenceImages = loadReferenceImages(args.referenceImagePaths);

    const payload = {
      prompt,
      model: args.model || 'gemini-nano-banana-3',
      outputFormat: args.outputFormat || 'Images only',
      aspectRatio: args.aspectRatio || null,
      resolution: args.resolution || null,
      background: args.background || null,
      thinkingLevel: args.thinkingLevel || null,
      systemInstructions: typeof args.systemInstructions === 'string' ? args.systemInstructions : null,
      groundingSearch: typeof args.groundingSearch === 'boolean' ? args.groundingSearch : null,
      imageSearch: typeof args.imageSearch === 'boolean' ? args.imageSearch : null,
      referenceImages,
      newChat: args.newChat !== undefined ? Boolean(args.newChat) : true,
      timeoutMs,
    };

    const res = await callExtension('generate_image', payload, timeoutMs + 30000);
    const images = Array.isArray(res.images) ? res.images : [];
    if (images.length === 0) {
      const extraText = res.text ? ` Model text: ${res.text.slice(0, 300)}` : '';
      throw new Error(`Google AI Studio finished without returning any generated image.${extraText}`);
    }

    const savedFiles = [];
    for (let i = 0; i < images.length; i += 1) {
      const img = images[i];
      if (!img?.base64) continue;
      const mimeType = img.mimeType || 'image/png';
      const targetPath = resolveSavePath(outputPath, i, mimeType);
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      const buf = Buffer.from(img.base64, 'base64');
      fs.writeFileSync(targetPath, buf);
      savedFiles.push({
        path: targetPath,
        mimeType,
        bytes: buf.length,
        width: img.width || null,
        height: img.height || null,
      });
    }

    if (savedFiles.length === 0) {
      throw new Error('Image payload contained no decodable base64 data.');
    }

    return JSON.stringify(
      {
        ok: true,
        model: res.activeModel || payload.model,
        appliedSettings: res.appliedSettings || {},
        warnings: res.warnings || [],
        savedFiles,
        text: res.text ? res.text.slice(0, 400) : undefined,
      },
      null,
      2,
    );
  }

  throw new Error(`Unknown tool: ${toolName}`);
}

async function forwardToLeader(toolName, args) {
  const res = await fetch(`http://${BRIDGE_HOST}:${BRIDGE_PORT}/rpc`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-bridge-token': BRIDGE_TOKEN,
    },
    body: JSON.stringify({ toolName, args }),
    signal: AbortSignal.timeout(Number(args?.timeoutMs || 180000) + 35000),
  });
  const body = await res.json();
  if (!res.ok || body.isError) {
    throw new Error(body.error || `Hub RPC error (${res.status})`);
  }
  return body.text;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 128 * 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function startHubServer() {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://${BRIDGE_HOST}:${BRIDGE_PORT}`);

      if (req.method === 'GET' && url.pathname === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            server: SERVER_NAME,
            version: SERVER_VERSION,
            bridgePort: BRIDGE_PORT,
            extensionConnected: Boolean(extSocket && !extSocket.closed),
            paused: extMeta.paused,
          }),
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/rpc') {
        if (req.headers['x-bridge-token'] !== BRIDGE_TOKEN) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ isError: true, error: 'Invalid bridge token' }));
          return;
        }
        try {
          const { toolName, args } = await readJsonBody(req);
          const text = await executeLocally(toolName, args || {});
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ isError: false, text }));
        } catch (err) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ isError: true, error: err.message }));
        }
        return;
      }

      res.writeHead(404);
      res.end();
    });

    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url || '/', `http://${BRIDGE_HOST}:${BRIDGE_PORT}`);
      const origin = String(req.headers.origin || '');
      const hasValidOrigin =
        origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://');
      const hasValidToken =
        req.headers['x-bridge-token'] === BRIDGE_TOKEN || url.searchParams.get('token') === BRIDGE_TOKEN;

      if (url.pathname !== '/ext' || (!hasValidOrigin && !hasValidToken)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      const ws = acceptWebSocketUpgrade(req, socket, head);
      if (!ws) return;

      if (extSocket && !extSocket.closed) {
        extSocket.close(1000);
      }
      extSocket = ws;

      ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }

        if (msg.type === 'pong') return;

        if (msg.type === 'hello') {
          extMeta = {
            version: msg.version || null,
            paused: Boolean(msg.paused),
            tabUrl: msg.tabUrl || null,
            currentModel: msg.currentModel || null,
          };
          return;
        }

        if (msg.type === 'state_update') {
          if (typeof msg.paused === 'boolean') extMeta.paused = msg.paused;
          if (msg.currentModel) extMeta.currentModel = msg.currentModel;
          return;
        }

        if (msg.type === 'response' && msg.id && pendingExtCalls.has(msg.id)) {
          const entry = pendingExtCalls.get(msg.id);
          pendingExtCalls.delete(msg.id);
          if (msg.ok) entry.resolve(msg.result || {});
          else entry.reject(new Error(msg.error || 'Extension command failed'));
        }
      });

      ws.on('close', () => {
        if (extSocket === ws) extSocket = null;
        for (const [id, entry] of pendingExtCalls.entries()) {
          pendingExtCalls.delete(id);
          entry.reject(new Error('Chrome extension disconnected mid-request.'));
        }
      });

      ws.on('error', () => {
        // Handled on close.
      });
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        isLeader = false;
        resolve(false);
      } else {
        process.stderr.write(`[${SERVER_NAME}] Hub error: ${err.message}\n`);
        isLeader = false;
        resolve(false);
      }
    });

    server.listen(BRIDGE_PORT, BRIDGE_HOST, () => {
      isLeader = true;
      const keepalive = setInterval(() => {
        if (extSocket && !extSocket.closed) {
          extSocket.sendText(JSON.stringify({ type: 'ping', ts: Date.now() }));
        }
      }, 20000);
      keepalive.unref();
      resolve(true);
    });
  });
}

// ============================================================================
// Zero-Dependency MCP Stdio JSON-RPC 2.0 Transport
// ============================================================================
function sendJsonRpc(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function handleRpcMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  if (id === undefined || id === null) return;

  try {
    if (method === 'initialize') {
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      });
      return;
    }

    if (method === 'ping') {
      sendJsonRpc({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      sendJsonRpc({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const text = isLeader
          ? await executeLocally(toolName, toolArgs)
          : await forwardToLeader(toolName, toolArgs);
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: String(text) }] },
        });
      } catch (err) {
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: `AI Studio image offload failed: ${err.message}` }],
          },
        });
      }
      return;
    }

    sendJsonRpc({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    sendJsonRpc({
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err.message || 'Internal error' },
    });
  }
}

await startHubServer();

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed);
    handleRpcMessage(parsed);
  } catch (err) {
    process.stderr.write(`[${SERVER_NAME}] Invalid JSON-RPC line: ${err.message}\n`);
  }
});
