import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { alignTelaDimensions, generateViaTelaImage, generateViaTelaVideo } from '../server/providers/h3-tela.ts';
import { buildTelaRenderArgs } from '../server/providers/tela-cli.ts';
import { appendLoraTriggerWords, formatTelaLoraArg, listTelaLoras } from '../server/providers/tela-loras.ts';

test('formatTelaLoraArg formats lora name and clamped strength', () => {
  assert.equal(formatTelaLoraArg(undefined, 0.8), undefined);
  assert.equal(formatTelaLoraArg('none', 1.0), undefined);
  assert.equal(formatTelaLoraArg('fast_accel.safetensors'), 'fast_accel.safetensors');
  assert.equal(formatTelaLoraArg('fast_accel.safetensors', 0.85), 'fast_accel.safetensors:0.85');
  assert.equal(formatTelaLoraArg('fast_accel.safetensors', 3), 'fast_accel.safetensors:2');
  assert.equal(formatTelaLoraArg('fast_accel.safetensors:0.7:fold', 1.2), 'fast_accel.safetensors:0.7:fold');
});

test('listTelaLoras scans custom LoRA directories recursively', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-tela-lora-'));
  try {
    await mkdir(path.join(dir, 'h3'), { recursive: true });
    await writeFile(path.join(dir, 'h3', 'accel.safetensors'), Buffer.alloc(1024));
    await writeFile(path.join(dir, 'h3', 'readme.txt'), 'ignore');

    const loras = await listTelaLoras([dir]);
    const match = loras.find((l) => l.fullPath === path.join(dir, 'h3', 'accel.safetensors'));
    assert.ok(match);
    assert.equal(match.name, 'accel');
    assert.equal(match.relativePath, 'h3/accel.safetensors');
    assert.equal(match.source, 'custom');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('alignTelaDimensions rounds width and height to multiples of 32', () => {
  assert.deepEqual(alignTelaDimensions(848, 480), { width: 864, height: 480 });
  assert.deepEqual(alignTelaDimensions(1280, 720), { width: 1280, height: 736 });
  assert.deepEqual(alignTelaDimensions(1920, 1088), { width: 1920, height: 1088 });
});

test('buildTelaRenderArgs builds CLI args with stacked LoRAs, triggers, and steps', () => {
  const args = buildTelaRenderArgs({
    modality: 'video',
    checkpoint: 'minimax_h3_fl2va_pruned_int8_convrot_ssd.safetensors',
    prompt: 'starry night',
    width: 1280,
    height: 720,
    frames: 120,
    seed: 42,
    steps: 6,
    loras: [
      { path: '/mnt/gdrive/Models/Lora/MiniMax H3/dmad.safetensors', strength: 1.0, trigger: 'fast_motion' },
      { path: '/mnt/gdrive/Models/Lora/MiniMax H3/cinema.safetensors', strength: 0.7 },
    ],
    outputPath: '/tmp/out.mp4',
  });
  assert.equal(appendLoraTriggerWords('a girl, anime_style', [{ path: 'x', trigger: 'anime_style' }]), 'a girl, anime_style');
  assert.deepEqual(args, [
    'render',
    '--checkpoint', 'minimax_h3_fl2va_pruned_int8_convrot_ssd.safetensors',
    '--prompt', 'starry night, fast_motion',
    '--width', '1280',
    '--height', '720',
    '--frames', '120',
    '--seed', '42',
    '--steps', '6',
    '--lora', '/mnt/gdrive/Models/Lora/MiniMax H3/dmad.safetensors:1',
    '--lora', '/mnt/gdrive/Models/Lora/MiniMax H3/cinema.safetensors:0.7',
    '-o', '/tmp/out.mp4',
  ]);
});

test('generateViaTelaVideo and generateViaTelaImage forward steps over HTTP when no LoRA is set', async () => {
  const payloads: Array<{ url: string; body: Record<string, unknown> }> = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf-8');
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    if (req.method === 'POST') payloads.push({ url: req.url ?? '', body });

    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'minimax-h3-fl2va' }, { id: 'minimax-h3-image' }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/videos') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ b64_json: Buffer.from('mp4').toString('base64') }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/images/generations') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ b64_json: Buffer.from('png').toString('base64') }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    await generateViaTelaVideo({
      baseUrl,
      model: 'local/minimax-h3-fl2va',
      prompt: 'starry night 說出：孤獨劃過夜空，終於迎來星夜',
      width: 1280,
      height: 720,
      steps: 8,
      resolveMedia: async () => ({ buffer: Buffer.alloc(0), filename: 'unused', mimeType: 'image/png' }),
    });

    await generateViaTelaImage({
      baseUrl,
      model: 'local/minimax-h3-image',
      prompt: 'starry night still',
      width: 1280,
      height: 720,
      steps: 12,
      resolveMedia: async () => ({ buffer: Buffer.alloc(0), filename: 'unused', mimeType: 'image/png' }),
    });

    assert.equal(payloads.length, 2);
    assert.equal(payloads[0]?.body.prompt, 'starry night 说出：孤独划过夜空，终于迎来星夜');
    assert.equal(payloads[0]?.body.steps, 8);
    assert.equal(payloads[0]?.body.lora, undefined);
    assert.equal(payloads[1]?.body.steps, 12);
    assert.equal(payloads[1]?.body.lora, undefined);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
