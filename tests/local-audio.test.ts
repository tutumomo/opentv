import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { listLocalAudioModels, testLocalAudioConnection } from '../server/providers/local-audio.ts';
import { ProviderService } from '../server/providers/store.ts';
import type { ProviderConfig } from '../shared/types.ts';

function startMockAudioCppServer() {
  const calls: Array<{ method: string; url: string; body: Record<string, unknown> | null }> = [];
  let speechAttempts = 0;

  const wavBytes = Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.alloc(40, 0),
  ]);

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const rawBody = Buffer.concat(chunks).toString('utf-8');
    const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : null;
    calls.push({ method: req.method ?? 'GET', url: reqUrl.pathname + reqUrl.search, body });

    if (req.method === 'GET' && reqUrl.pathname === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        data: [
          { id: 'qwen3-tts-1.7b-customvoice', family: 'qwen3_tts', task: 'tts', loaded: true },
          { id: 'breeze-tts', family: 'breeze_tts', task: 'vdes', loaded: false },
          { id: 'yue2-main-q8-0', family: 'yue2', task: 'gen', loaded: false },
          { id: 'moss-soundeffect-v2', family: 'moss_soundeffect', task: 'gen', loaded: false },
        ],
      }));
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/v1/audio/voices') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        voices: ['vivian', 'custom_narrator'],
      }));
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/v1/audio/speech') {
      speechAttempts += 1;
      if (speechAttempts === 1) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'server_busy' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'audio/wav' });
      res.end(wavBytes);
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/v1/tasks/run') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        task_id: 'task-mock-1',
        audio: wavBytes.toString('base64'),
        mime_type: 'audio/wav',
      }));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  return new Promise<{ baseUrl: string; calls: typeof calls; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        calls,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

test('listLocalAudioModels discovers TTS, BGM, and SFX models and voices from audio.cpp', async () => {
  const mock = await startMockAudioCppServer();
  try {
    const provider: ProviderConfig = {
      id: 'local-audio',
      kind: 'local-audio',
      name: 'Local Audio (audio.cpp)',
      enabled: true,
      baseUrl: mock.baseUrl,
    };

    const models = await listLocalAudioModels(provider);
    assert.equal(models.length, 4);

    const qwen = models.find((m) => m.id === 'qwen3-tts-1.7b-customvoice');
    assert.ok(qwen);
    assert.deepEqual(qwen.supportedModes, ['text-to-speech']);
    assert.ok(qwen.capabilities?.voices?.includes('vivian'));
    assert.ok(qwen.capabilities?.voices?.includes('custom_narrator'));

    const breeze = models.find((m) => m.id === 'breeze-tts');
    assert.ok(breeze);
    assert.deepEqual(breeze.supportedModes, ['text-to-speech']);
    assert.equal(breeze.capabilities?.voiceRequired, false);

    const yue2 = models.find((m) => m.id === 'yue2-main-q8-0');
    assert.ok(yue2);
    assert.deepEqual(yue2.supportedModes, ['text-to-music']);

    const moss = models.find((m) => m.id === 'moss-soundeffect-v2');
    assert.ok(moss);
    assert.deepEqual(moss.supportedModes, ['text-to-sfx']);

    const health = await testLocalAudioConnection({ baseUrl: mock.baseUrl });
    assert.equal(health.ok, true);
    assert.match(health.message, /4 models/);
  } finally {
    await mock.close();
  }
});

test('ProviderStore.generateAudio routes TTS, BGM, and SFX to local audio.cpp with 503 retry', async () => {
  const mock = await startMockAudioCppServer();
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'opentv-local-audio-'));
  try {
    const store = new ProviderService(path.join(tempDir, 'providers.json'));
    await store.upsertProvider({
      id: 'local-audio',
      kind: 'local-audio',
      name: 'Local Audio (audio.cpp)',
      enabled: true,
      baseUrl: mock.baseUrl,
    });

    const ttsRes = await store.generateAudio({
      model: 'qwen3-tts-1.7b-customvoice',
      providerId: 'local-audio',
      mode: 'text-to-speech',
      prompt: '孤獨劃過夜空，終於迎來星夜',
      voice: 'dylan',
      extraParams: { instruct: '低沉溫柔的少年旁白' },
    });
    assert.equal(ttsRes.estimatedCostUsd, 0);
    assert.equal(ttsRes.voiceId, 'dylan');
    assert.equal(ttsRes.outputs[0]?.mimeType, 'audio/wav');
    assert.equal(ttsRes.outputs[0]?.buffer.subarray(0, 4).toString('utf-8'), 'RIFF');

    const bgmRes = await store.generateAudio({
      model: 'yue2-main-q8-0',
      providerId: 'local-audio',
      mode: 'text-to-music',
      prompt: 'warm lo-fi piano',
      duration: 20,
    });
    assert.equal(bgmRes.estimatedCostUsd, 0);
    assert.equal(bgmRes.predictionId, 'task-mock-1');
    assert.equal(bgmRes.outputs[0]?.buffer.subarray(0, 4).toString('utf-8'), 'RIFF');

    const sfxRes = await store.generateAudio({
      model: 'moss-soundeffect-v2',
      providerId: 'local-audio',
      mode: 'text-to-sfx',
      prompt: 'quick airy whoosh transition',
      duration: 3,
    });
    assert.equal(sfxRes.estimatedCostUsd, 0);
    assert.equal(sfxRes.outputs[0]?.buffer.subarray(0, 4).toString('utf-8'), 'RIFF');

    const speechCalls = mock.calls.filter((c) => c.url === '/v1/audio/speech');
    assert.equal(speechCalls.length, 2); // 1st 503 + 2nd 200
    assert.equal(speechCalls[1]?.body?.voice, 'dylan');
    const speechOpts = speechCalls[1]?.body?.options as { language?: string; seed?: number; instruct?: string } | undefined;
    assert.equal(speechOpts?.language, 'chinese');
    assert.equal(speechOpts?.seed, 1234);
    assert.equal(speechOpts?.instruct, '低沉溫柔的少年旁白');
    assert.equal(speechCalls[1]?.body?.input, '孤独划过夜空，终于迎来星夜');

    const taskCalls = mock.calls.filter((c) => c.url === '/v1/tasks/run');
    assert.equal(taskCalls.length, 2);
    assert.equal((taskCalls[0]?.body?.request as { options?: { semantic_max_tokens?: number } })?.options?.semantic_max_tokens, 500);
    assert.equal((taskCalls[1]?.body?.request as { options?: { duration_sec?: number } })?.options?.duration_sec, 3);
  } finally {
    await mock.close();
    await rm(tempDir, { recursive: true, force: true });
  }
});
