#!/usr/bin/env node
import fs from 'node:fs';
import { getOrCreateBridgeToken } from '../mcp/token-store.mjs';

const BRIDGE_PORT = Number(process.env.AISTUDIO_BRIDGE_PORT || 19224);
const BRIDGE_HOST = '127.0.0.1';

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    const name = key.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      args[name] = true;
    } else {
      args[name] = next;
      i += 1;
    }
  }
  return args;
}

async function main() {
  const opts = parseArgs(process.argv);
  const token = getOrCreateBridgeToken();

  let toolName = 'generate_image_aistudio';
  let toolArgs = {};

  if (opts.status) {
    toolName = 'get_aistudio_status';
    toolArgs = { probeDom: Boolean(opts.probeDom) };
  } else if (opts.jsonFile) {
    toolArgs = JSON.parse(fs.readFileSync(opts.jsonFile, 'utf8'));
  } else {
    if (!opts.prompt || !opts.outputPath) {
      console.error(
        'Usage: node gen.mjs --prompt "..." --outputPath "d:/path/out.png" [--aspectRatio 1:1] [--resolution 2K] [--background Transparent] [--outputFormat "Images only"] [--thinkingLevel Medium] [--newChat true|false]',
      );
      process.exit(1);
    }
    toolArgs = {
      prompt: String(opts.prompt),
      outputPath: String(opts.outputPath),
      model: opts.model || 'gemini-nano-banana-3',
      outputFormat: opts.outputFormat || 'Images only',
      newChat: opts.newChat === undefined ? true : String(opts.newChat).toLowerCase() !== 'false',
      timeoutMs: Number(opts.timeoutMs || 180000),
    };
    if (opts.aspectRatio) toolArgs.aspectRatio = String(opts.aspectRatio);
    if (opts.resolution) toolArgs.resolution = String(opts.resolution);
    if (opts.background) toolArgs.background = String(opts.background);
    if (opts.thinkingLevel) toolArgs.thinkingLevel = String(opts.thinkingLevel);
    if (opts.systemInstructions) toolArgs.systemInstructions = String(opts.systemInstructions);
    if (opts.groundingSearch !== undefined) {
      toolArgs.groundingSearch = String(opts.groundingSearch).toLowerCase() === 'true';
    }
    if (opts.imageSearch !== undefined) {
      toolArgs.imageSearch = String(opts.imageSearch).toLowerCase() === 'true';
    }
    if (opts.ref) {
      toolArgs.referenceImagePaths = String(opts.ref)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }

  const res = await fetch(`http://${BRIDGE_HOST}:${BRIDGE_PORT}/rpc`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-bridge-token': token,
    },
    body: JSON.stringify({ toolName, args: toolArgs }),
    signal: AbortSignal.timeout(Number(toolArgs.timeoutMs || 180000) + 35000),
  });

  const body = await res.json();
  if (!res.ok || body.isError) {
    console.error(body.error || `Bridge RPC failed (${res.status})`);
    process.exit(1);
  }
  console.log(body.text);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
