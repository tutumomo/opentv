import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type {
  ModelDescriptor,
  ProviderConfig,
  ProviderTestResult,
} from '../../shared/types.ts';
import { buildProviderConnectionFailure } from '../../shared/provider-errors.ts';
import { compatibleFetch } from './compatible.ts';
import { readErrorBody } from './error-body.ts';
import type { LocalGenerationResult, LocalMediaOutput } from './local-video.ts';

export const DEFAULT_LOCAL_AUDIO_URL = 'http://127.0.0.1:8090';

export type LocalAudioMode = 'text-to-speech' | 'text-to-music' | 'text-to-sfx';

const BUILTIN_QWEN3_VOICES = [
  'vivian',
  'serena',
  'uncle_fu',
  'dylan',
  'eric',
  'ryan',
  'aiden',
  'ono_anna',
  'sohee',
] as const;

const VOICE_TASKS = new Set(['tts', 'clon', 'vdes']);
const GENERATION_TASKS = new Set(['tts', 'clon', 'vdes', 'gen']);
const YUE2_FRAMES_PER_SEC = 25;
const MAX_MUSIC_SECONDS = 354;
const DEFAULT_BUSY_WAIT_MS = 120_000;
const BUSY_RETRY_INTERVAL_MS = 2_500;

export interface AudioCppModelRow {
  id: string;
  family?: string;
  task?: string;
  mode?: string;
  loaded?: boolean;
}

export interface LocalAudioGenerationOptions {
  baseUrl?: string;
  model: string;
  prompt: string;
  mode?: LocalAudioMode;
  voice?: string;
  duration?: number;
  extraParams?: Record<string, unknown>;
  busyWaitMs?: number;
  signal?: AbortSignal;
  onProgress?: (status: string) => void | Promise<void>;
}

export function cleanLocalAudioBaseUrl(baseUrl?: string): string {
  const raw = (baseUrl || DEFAULT_LOCAL_AUDIO_URL).trim().replace(/\/+$/, '');
  return raw.endsWith('/v1') ? raw.slice(0, -3) : raw;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isBreezeModel(modelId: string, family = ''): boolean {
  return family.trim().toLowerCase() === 'breeze_tts' || modelId.trim().toLowerCase().includes('breeze');
}

function isSfxModel(modelId: string, family = ''): boolean {
  const f = family.trim().toLowerCase();
  const id = modelId.trim().toLowerCase();
  return f === 'moss_soundeffect' || id.includes('soundeffect') || id.includes('-sfx');
}

function isVoiceModel(modelId: string, task = '', family = ''): boolean {
  const t = task.trim().toLowerCase();
  if (VOICE_TASKS.has(t)) return true;
  if (t === 'gen' || isSfxModel(modelId, family)) return false;
  const f = family.trim().toLowerCase();
  const id = modelId.trim().toLowerCase();
  if (f.includes('music') || f === 'yue2' || id.includes('yue2') || id.includes('music')) return false;
  return id.includes('tts') || id.includes('breeze') || id.includes('qwen3') || id.includes('index');
}

function isSupportedAudioGenRow(row: AudioCppModelRow): boolean {
  const family = (row.family ?? '').trim().toLowerCase();
  if (family === 'minimax_h3') return false;
  const task = (row.task ?? '').trim().toLowerCase();
  if (task) return GENERATION_TASKS.has(task);
  return true;
}

function classifyAudioCppMode(row: AudioCppModelRow): LocalAudioMode {
  if (isSfxModel(row.id, row.family)) return 'text-to-sfx';
  if (isVoiceModel(row.id, row.task, row.family)) return 'text-to-speech';
  return 'text-to-music';
}

export async function fetchAudioCppModels(
  baseUrl?: string,
  signal?: AbortSignal,
): Promise<AudioCppModelRow[]> {
  const base = cleanLocalAudioBaseUrl(baseUrl);
  const res = await compatibleFetch(`${base}/v1/models`, {
    method: 'GET',
    signal: signal ?? AbortSignal.timeout(5_000),
  });
  if (!res.ok) {
    const errText = await readErrorBody(res);
    throw new Error(`audio.cpp /v1/models HTTP ${res.status}: ${errText}`);
  }
  const json = (await res.json()) as { data?: AudioCppModelRow[] };
  return (json.data ?? []).filter((m) => Boolean(m && typeof m.id === 'string' && m.id.trim()));
}

export async function fetchAudioCppVoices(
  baseUrl: string | undefined,
  modelId: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const base = cleanLocalAudioBaseUrl(baseUrl);
  const url = new URL(`${base}/v1/audio/voices`);
  if (modelId.trim()) url.searchParams.set('model', modelId.trim());
  const res = await compatibleFetch(url.toString(), {
    method: 'GET',
    signal: signal ?? AbortSignal.timeout(5_000),
  });
  if (!res.ok) return [];
  const json = (await res.json()) as { voices?: unknown[] };
  return (json.voices ?? []).filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
}

function buildAudioCppDescriptor(
  row: AudioCppModelRow,
  providerId: string,
  libraryVoices: string[],
): ModelDescriptor {
  const mode = classifyAudioCppMode(row);
  const task = (row.task ?? '').trim().toLowerCase();
  const family = (row.family ?? '').trim().toLowerCase();
  const idLower = row.id.toLowerCase();

  if (mode === 'text-to-sfx') {
    return {
      id: row.id,
      name: `${row.id} (Local SFX)`,
      displayName: `${row.id} · Local Free`,
      providerId,
      providerKind: 'local-audio',
      modality: 'audio',
      categories: ['TEXT-TO-SFX', 'FOLEY', 'LOCAL'],
      description: `Locally hosted audio.cpp sound effect generator (${row.family || 'moss_soundeffect'}). $0 cloud cost.`,
      costTier: 'budget-10x',
      priceUsd: 0,
      priceUnit: 'request',
      priceLabel: 'Local · Free',
      supportedModes: ['text-to-sfx'],
      defaultParams: { duration: 4 },
    };
  }

  if (mode === 'text-to-music') {
    return {
      id: row.id,
      name: `${row.id} (Local Music)`,
      displayName: `${row.id} · Local Free`,
      providerId,
      providerKind: 'local-audio',
      modality: 'audio',
      categories: ['TEXT-TO-MUSIC', 'BGM', 'LOCAL'],
      description: `Locally hosted audio.cpp music generator (${row.family || 'yue2'}). $0 cloud cost.`,
      costTier: 'budget-10x',
      priceUsd: 0,
      priceUnit: 'request',
      priceLabel: 'Local · Free',
      supportedModes: ['text-to-music'],
      defaultParams: { duration: 30 },
    };
  }

  const isBuiltinCustomVoice = task !== 'clon' && idLower.includes('customvoice');
  const isVoiceDesign = task === 'vdes' || idLower.includes('voicedesign');
  const builtinSet = new Set<string>(BUILTIN_QWEN3_VOICES);
  const extraLibrary = libraryVoices.filter((v) => !builtinSet.has(v));
  const voices = isVoiceDesign
    ? []
    : isBuiltinCustomVoice
      ? [...BUILTIN_QWEN3_VOICES, ...extraLibrary]
      : extraLibrary;

  return {
    id: row.id,
    name: `${row.id} (Local TTS)`,
    displayName: `${row.id} · Local Free`,
    providerId,
    providerKind: 'local-audio',
    modality: 'audio',
    categories: ['TEXT-TO-SPEECH', 'VOICEOVER', 'LOCAL'],
    description: `Locally hosted audio.cpp speech model (${family || task || 'tts'}). $0 cloud cost.`,
    costTier: 'budget-10x',
    priceUsd: 0,
    priceUnit: 'request',
    priceLabel: 'Local · Free',
    supportedModes: ['text-to-speech'],
    capabilities: {
      voiceRequired: false,
      ...(voices.length > 0 ? { voices, defaultVoice: voices[0] } : {}),
    },
  };
}

export async function listLocalAudioModels(
  provider: ProviderConfig,
  signal?: AbortSignal,
): Promise<ModelDescriptor[]> {
  const providerId = provider.id || 'local-audio';
  const baseUrl = provider.baseUrl?.trim() || DEFAULT_LOCAL_AUDIO_URL;
  const discovered: ModelDescriptor[] = [];

  try {
    const rows = (await fetchAudioCppModels(baseUrl, signal)).filter(isSupportedAudioGenRow);
    const firstVoiceRow = rows.find((r) => classifyAudioCppMode(r) === 'text-to-speech');
    const voices = firstVoiceRow
      ? await fetchAudioCppVoices(baseUrl, firstVoiceRow.id, signal).catch(() => {
        // fail-open: voice library lookup is optional when listing models
        return [];
      })
      : [];
    for (const row of rows) {
      discovered.push(buildAudioCppDescriptor(row, providerId, voices));
    }
  } catch {
    // fail-open: when audio.cpp is offline, fall back to user-configured customModels
  }

  const seen = new Set(discovered.map((m) => m.id));
  for (const custom of provider.customModels ?? []) {
    if (!custom?.id || seen.has(custom.id)) continue;
    seen.add(custom.id);
    discovered.push({
      ...custom,
      providerId,
      providerKind: 'local-audio',
      modality: 'audio',
      priceUsd: custom.priceUsd ?? 0,
      priceLabel: custom.priceLabel ?? 'Local · Free',
      costTier: custom.costTier ?? 'budget-10x',
    });
  }
  return discovered;
}

export async function testLocalAudioConnection(opts: {
  baseUrl?: string;
  signal?: AbortSignal;
}): Promise<ProviderTestResult> {
  const started = Date.now();
  const base = cleanLocalAudioBaseUrl(opts.baseUrl);
  try {
    const rows = (await fetchAudioCppModels(base, opts.signal)).filter(isSupportedAudioGenRow);
    const latencyMs = Date.now() - started;
    if (!rows.length) {
      return {
        ok: true,
        message: `Connected to audio.cpp (${base}), but no models are currently registered.`,
        latencyMs,
      };
    }
    const ttsCount = rows.filter((r) => classifyAudioCppMode(r) === 'text-to-speech').length;
    const musicCount = rows.filter((r) => classifyAudioCppMode(r) === 'text-to-music').length;
    const sfxCount = rows.filter((r) => classifyAudioCppMode(r) === 'text-to-sfx').length;
    return {
      ok: true,
      message: `Connected to audio.cpp (${rows.length} models: ${ttsCount} TTS, ${musicCount} music, ${sfxCount} SFX).`,
      latencyMs,
    };
  } catch (err) {
    return buildProviderConnectionFailure(err, {
      providerKind: 'local-audio',
      baseUrl: base,
      latencyMs: Date.now() - started,
    });
  }
}

export async function testLocalAudioProvider(
  provider: ProviderConfig,
  draftBaseUrl: string | undefined,
  started: number,
): Promise<ProviderTestResult> {
  const trimmed = draftBaseUrl?.trim();
  const testBaseUrl = trimmed || provider.baseUrl || DEFAULT_LOCAL_AUDIO_URL;
  if (trimmed && trimmed !== provider.baseUrl) {
    let parsed: URL | null = null;
    try {
      parsed = new URL(trimmed);
    } catch {
      // fail-open: invalid URL is handled by the null check below
      parsed = null;
    }
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
      return buildProviderConnectionFailure(new TypeError('Invalid URL'), {
        providerKind: 'local-audio',
        baseUrl: trimmed,
        latencyMs: Date.now() - started,
      });
    }
  }
  return testLocalAudioConnection({ baseUrl: testBaseUrl });
}

async function postAudioCppWithBusyRetry(
  url: string,
  body: Record<string, unknown>,
  opts: {
    timeoutMs: number;
    busyWaitMs?: number;
    signal?: AbortSignal;
    onProgress?: (status: string) => void | Promise<void>;
  },
): Promise<Response> {
  const deadline = Date.now() + (opts.busyWaitMs ?? DEFAULT_BUSY_WAIT_MS);
  for (;;) {
    const attemptSignal = opts.signal
      ? AbortSignal.any([opts.signal, AbortSignal.timeout(opts.timeoutMs)])
      : AbortSignal.timeout(opts.timeoutMs);
    const res = await compatibleFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: attemptSignal,
    });
    if (res.status !== 503) return res;
    if (Date.now() >= deadline) return res;
    await opts.onProgress?.('Waiting for audio.cpp model slot...');
    await delay(BUSY_RETRY_INTERVAL_MS, undefined, { signal: opts.signal });
  }
}

async function runOpenCcT2s(binary: string, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ['-c', 't2s'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('opencc timeout'));
    }, 3_000);
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && chunks.length > 0) resolve(Buffer.concat(chunks).toString('utf-8'));
      else reject(new Error(`opencc exited ${code}`));
    });
    child.stdin.end(text, 'utf-8');
  });
}

async function convertTraditionalToSimplified(text: string): Promise<string> {
  if (!/[\u4e00-\u9fff]/.test(text)) return text;
  const candidates = ['opencc', path.join(os.homedir(), '.local', 'bin', 'opencc')];
  for (const bin of candidates) {
    try {
      return await runOpenCcT2s(bin, text);
    } catch {
      // fail-open: try next opencc path or keep original text
    }
  }
  return text;
}

async function buildSpeechRequestBody(
  opts: LocalAudioGenerationOptions,
  info: AudioCppModelRow | undefined,
): Promise<Record<string, unknown>> {
  const model = opts.model;
  const family = (info?.family ?? '').trim().toLowerCase();
  const task = (info?.task ?? '').trim().toLowerCase();
  const idLower = model.toLowerCase();
  const isQwen = idLower.startsWith('qwen3');
  const isBreeze = isBreezeModel(model, family);
  const isVoiceDesign = task === 'vdes' || idLower.includes('voicedesign');

  const extra = opts.extraParams ?? {};
  const requestOptions: Record<string, unknown> = {};
  const hasCjk = /[\u4e00-\u9fff]/.test(opts.prompt);
  const explicitLang = typeof extra.language === 'string' ? extra.language.trim() : '';
  const effectiveLang = explicitLang || (isQwen && hasCjk ? 'chinese' : '');
  const shouldConvertSimplified = extra.convertSimplified !== false
    && (hasCjk || ['chinese', 'zh', 'zh-cn', 'zh-tw'].includes(effectiveLang.toLowerCase()));
  const inputText = shouldConvertSimplified ? await convertTraditionalToSimplified(opts.prompt) : opts.prompt;

  if (typeof extra.instruct === 'string' && extra.instruct.trim()) {
    requestOptions.instruct = extra.instruct.trim();
  }
  if (isQwen && effectiveLang) {
    requestOptions.language = effectiveLang;
  }
  if (isBreeze) {
    for (const key of ['guidance_scale', 'temperature', 'depth_temperature', 'top_k', 'top_p', 'seed', 'max_tokens']) {
      if (extra[key] !== undefined && extra[key] !== null) {
        requestOptions[key] = extra[key];
      }
    }
    if (requestOptions.seed === undefined) requestOptions.seed = 1234;
  } else {
    if (typeof extra.seed === 'number') {
      requestOptions.seed = extra.seed;
    } else if (isQwen) {
      requestOptions.seed = 1234;
    }
    if (typeof extra.emotion === 'string' && extra.emotion.trim() && !isQwen && !isVoiceDesign) {
      requestOptions.emotion = extra.emotion.trim();
      if (typeof extra.emotion_alpha === 'number') requestOptions.emotion_alpha = extra.emotion_alpha;
    }
  }

  const body: Record<string, unknown> = {
    model,
    input: inputText,
  };

  const voice = opts.voice?.trim();
  const voiceRef = typeof extra.voice_ref === 'string' ? extra.voice_ref.trim() : '';
  const rawRefText = typeof extra.reference_text === 'string' ? extra.reference_text.trim() : '';
  const refText = rawRefText && shouldConvertSimplified ? await convertTraditionalToSimplified(rawRefText) : rawRefText;
  const builtinSet = new Set<string>(BUILTIN_QWEN3_VOICES);
  const isLibraryVoice = Boolean(voice && !builtinSet.has(voice));

  if (isVoiceDesign && !voiceRef) {
    // Pure voice design relies on `instruct` and must omit `voice` so audio.cpp stays in vdes mode.
  } else if (voiceRef) {
    body.voice_ref = voiceRef;
    if (refText) body.reference_text = refText;
    if (!isBreeze && voice && (isQwen || isLibraryVoice)) {
      body.voice = voice;
      if (isLibraryVoice && isQwen) requestOptions.x_vector_only_mode = true;
    }
  } else if (voice) {
    body.voice = voice;
    if (isLibraryVoice && isQwen) requestOptions.x_vector_only_mode = true;
    if (refText) body.reference_text = refText;
  }

  if (Object.keys(requestOptions).length > 0) {
    body.options = requestOptions;
  }
  return body;
}

function buildTaskRequestBody(
  opts: LocalAudioGenerationOptions,
  mode: 'text-to-music' | 'text-to-sfx',
  info: AudioCppModelRow | undefined,
): Record<string, unknown> {
  const family = (info?.family ?? '').trim().toLowerCase();
  const idLower = opts.model.toLowerCase();
  const extra = opts.extraParams ?? {};
  const seed = typeof extra.seed === 'number' ? extra.seed : 1234;

  if (mode === 'text-to-sfx' || isSfxModel(opts.model, family)) {
    const durationSec = clampNumber(opts.duration ?? 4, 1, 30);
    return {
      model: opts.model,
      request: {
        text: opts.prompt,
        options: {
          duration_sec: Math.round(durationSec),
          ...(typeof extra.seed === 'number' ? { seed } : {}),
        },
      },
    };
  }

  const durationSec = clampNumber(opts.duration ?? 30, 8, MAX_MUSIC_SECONDS);
  if (family.startsWith('minimax_music') || idLower.includes('minimax')) {
    const lyrics = typeof extra.lyrics === 'string' && extra.lyrics.trim() ? extra.lyrics : '[Instrumental]';
    return {
      model: opts.model,
      request: {
        text: opts.prompt,
        options: {
          lyrics,
          duration_sec: Math.round(durationSec),
          num_inference_steps: typeof extra.steps === 'number' ? extra.steps : 30,
          seed,
          ...(typeof extra.guidance_scale === 'number' ? { guidance_scale: extra.guidance_scale } : {}),
        },
      },
    };
  }

  // YuE2: style is required; empty lyrics produces instrumental BGM.
  const lyrics = typeof extra.lyrics === 'string' ? extra.lyrics : '';
  return {
    model: opts.model,
    request: {
      lyrics,
      options: {
        style: opts.prompt,
        cot: 'off',
        semantic_max_tokens: Math.round(durationSec * YUE2_FRAMES_PER_SEC),
        num_inference_steps: typeof extra.steps === 'number' ? extra.steps : 8,
        seed,
        ...(typeof extra.guidance_scale === 'number' ? { guidance_scale: extra.guidance_scale } : {}),
      },
    },
  };
}

export async function generateLocalAudio(
  opts: LocalAudioGenerationOptions,
): Promise<LocalGenerationResult> {
  const base = cleanLocalAudioBaseUrl(opts.baseUrl);
  if (!opts.prompt.trim()) {
    throw new Error('Audio prompt or dialogue text is empty.');
  }

  // fail-open: if /v1/models lookup fails, fall back to model-id heuristics
  const rows = await fetchAudioCppModels(base, opts.signal).catch(() => [] as AudioCppModelRow[]);
  const info = rows.find((r) => r.id === opts.model);
  const mode = opts.mode ?? (info ? classifyAudioCppMode(info) : classifyAudioCppMode({ id: opts.model }));

  await opts.onProgress?.(`Running ${opts.model} on local audio.cpp...`);

  if (mode === 'text-to-speech') {
    const body = await buildSpeechRequestBody(opts, info);
    const res = await postAudioCppWithBusyRetry(`${base}/v1/audio/speech`, body, {
      timeoutMs: 180_000,
      busyWaitMs: opts.busyWaitMs,
      signal: opts.signal,
      onProgress: opts.onProgress,
    });
    if (!res.ok) {
      const errText = await readErrorBody(res);
      throw new Error(`audio.cpp TTS failed (HTTP ${res.status}): ${errText}`);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    const mimeType = res.headers.get('content-type')?.split(';')[0]?.trim() || 'audio/wav';
    const output: LocalMediaOutput = { buffer, mimeType };
    return { outputs: [output] };
  }

  const body = buildTaskRequestBody(opts, mode, info);
  const res = await postAudioCppWithBusyRetry(`${base}/v1/tasks/run`, body, {
    timeoutMs: 1_800_000,
    busyWaitMs: opts.busyWaitMs,
    signal: opts.signal,
    onProgress: opts.onProgress,
  });
  if (!res.ok) {
    const errText = await readErrorBody(res);
    throw new Error(`audio.cpp ${mode} failed (HTTP ${res.status}): ${errText}`);
  }
  const data = (await res.json()) as { audio?: string; mime_type?: string; task_id?: string };
  if (!data.audio) {
    throw new Error(`audio.cpp ${mode} did not return audio data.`);
  }
  const buffer = Buffer.from(data.audio, 'base64');
  const mimeType = data.mime_type?.trim() || 'audio/wav';
  const output: LocalMediaOutput = { buffer, mimeType };
  return { outputs: [output], predictionId: data.task_id };
}
