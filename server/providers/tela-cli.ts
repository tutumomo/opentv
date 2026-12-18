import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCommand as execFileAsync } from '../child-processes.ts';
import type { TelaMediaInput, TelaMediaOutput } from './h3-tela.ts';
import { appendLoraTriggerWords, formatTelaLoraArgs, type TelaLoraSpec } from './tela-loras.ts';

export interface TelaCliRenderOptions {
  modality: 'video' | 'image';
  checkpoint?: string;
  prompt: string;
  width: number;
  height: number;
  frames?: number;
  seed?: number;
  steps?: number;
  lora?: string;
  loraStrength?: number;
  loras?: TelaLoraSpec[];
  firstFramePath?: string;
  lastFramePath?: string;
  referencePaths?: string[];
  outputPath: string;
}

export function resolveTelaBinary(): string {
  const localBin = path.join(os.homedir(), '.local', 'bin', 'tela');
  if (existsSync(localBin)) return localBin;
  return 'tela';
}

export function resolveTelaCliCheckpoint(
  modality: 'video' | 'image',
  requestedModel: string,
  availableIds: string[] = [],
): string | undefined {
  const req = requestedModel.trim();
  if (req && !req.startsWith('local/')) return req;

  const home = os.homedir();
  const dirs = [
    path.join(home, '.tela', 'models', 'diffusion_models'),
    path.join(home, 'ComfyUI', 'models', 'diffusion_models'),
  ];
  const diskFiles: string[] = [];
  for (const dir of dirs) {
    try {
      for (const name of readdirSync(dir)) {
        if (name.endsWith('.safetensors')) diskFiles.push(name);
      }
    } catch {
      // fail-open: missing diffusion_models folder
    }
  }

  const pool = [...availableIds, ...diskFiles];
  if (modality === 'image') {
    return (
      pool.find((id) => /minimax[_-]?h3[_-]?image/i.test(id)) ||
      pool.find((id) => /h3[_-]?image/i.test(id)) ||
      pool.find((id) => /ideogram/i.test(id))
    );
  }

  const lower = req.toLowerCase();
  if (lower.includes('ref2va') || lower.includes('ref')) {
    return (
      pool.find((id) => /minimax[_-]?h3.*ref2va/i.test(id) && !/image/i.test(id)) ||
      pool.find((id) => /minimax[_-]?h3/i.test(id) && !/image/i.test(id))
    );
  }
  return (
    pool.find((id) => /minimax[_-]?h3.*fl2va/i.test(id) && !/image/i.test(id)) ||
    pool.find((id) => /minimax[_-]?h3.*t2va/i.test(id) && !/image/i.test(id)) ||
    pool.find((id) => /minimax[_-]?h3/i.test(id) && !/image/i.test(id))
  );
}

export function buildTelaRenderArgs(opts: TelaCliRenderOptions): string[] {
  const effectivePrompt = appendLoraTriggerWords(opts.prompt, opts.loras);
  const args: string[] = ['render'];
  if (opts.checkpoint) {
    args.push('--checkpoint', opts.checkpoint);
  }
  args.push(
    '--prompt',
    effectivePrompt,
    '--width',
    String(opts.width),
    '--height',
    String(opts.height),
  );

  if (opts.modality === 'video' && opts.frames !== undefined) {
    args.push('--frames', String(opts.frames));
  }
  if (opts.seed !== undefined) {
    args.push('--seed', String(opts.seed));
  }
  if (opts.steps !== undefined && opts.steps > 0) {
    args.push('--steps', String(Math.round(opts.steps)));
  }
  if (opts.firstFramePath) {
    args.push('--first-frame', opts.firstFramePath);
  }
  if (opts.lastFramePath) {
    args.push('--last-frame', opts.lastFramePath);
  }
  for (const refPath of opts.referencePaths ?? []) {
    args.push('--ref', refPath);
  }
  for (const loraArg of formatTelaLoraArgs({
    lora: opts.lora,
    loraStrength: opts.loraStrength,
    loras: opts.loras,
  })) {
    args.push('--lora', loraArg);
  }
  args.push('-o', opts.outputPath);
  return args;
}

function extFromMime(mimeType: string, fallback: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) return '.jpg';
  if (lower.includes('webp')) return '.webp';
  if (lower.includes('png')) return '.png';
  return fallback;
}

export async function renderViaTelaCli(opts: {
  modality: 'video' | 'image';
  model: string;
  availableModels?: string[];
  prompt: string;
  width: number;
  height: number;
  frames?: number;
  seed?: number;
  steps?: number;
  lora?: string;
  loraStrength?: number;
  loras?: TelaLoraSpec[];
  image?: string | Buffer;
  lastImage?: string | Buffer;
  referenceImages?: Array<string | Buffer>;
  signal?: AbortSignal;
  onProgress?: (status: string) => void | Promise<void>;
  resolveMedia: (
    input: string | Buffer,
    fallbackName: string,
    signal?: AbortSignal,
  ) => Promise<TelaMediaInput>;
}): Promise<TelaMediaOutput[]> {
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'opentv-tela-cli-'));
  try {
    let firstFramePath: string | undefined;
    let lastFramePath: string | undefined;
    const referencePaths: string[] = [];

    if (opts.image) {
      const media = await opts.resolveMedia(opts.image, 'first_frame.png', opts.signal);
      firstFramePath = path.join(workDir, `first_frame${extFromMime(media.mimeType, '.png')}`);
      await writeFile(firstFramePath, media.buffer);
    }
    if (opts.lastImage) {
      const media = await opts.resolveMedia(opts.lastImage, 'last_frame.png', opts.signal);
      lastFramePath = path.join(workDir, `last_frame${extFromMime(media.mimeType, '.png')}`);
      await writeFile(lastFramePath, media.buffer);
    }
    if (opts.referenceImages?.length) {
      for (let i = 0; i < opts.referenceImages.length; i++) {
        const media = await opts.resolveMedia(opts.referenceImages[i], `ref_${i + 1}.png`, opts.signal);
        const refPath = path.join(workDir, `ref_${i + 1}${extFromMime(media.mimeType, '.png')}`);
        await writeFile(refPath, media.buffer);
        referencePaths.push(refPath);
      }
    }

    const outExt = opts.modality === 'video' ? '.mp4' : '.png';
    const outputPath = path.join(workDir, `output${outExt}`);
    const checkpoint = resolveTelaCliCheckpoint(opts.modality, opts.model, opts.availableModels);
    const args = buildTelaRenderArgs({
      modality: opts.modality,
      checkpoint,
      prompt: opts.prompt,
      width: opts.width,
      height: opts.height,
      frames: opts.frames,
      seed: opts.seed,
      steps: opts.steps,
      lora: opts.lora,
      loraStrength: opts.loraStrength,
      loras: opts.loras,
      firstFramePath,
      lastFramePath,
      referencePaths,
      outputPath,
    });

    await opts.onProgress?.(`Running local tela render (${opts.modality} with LoRA)...`);
    const binary = resolveTelaBinary();
    try {
      await execFileAsync(binary, args, {
        timeout: 15 * 60_000,
        maxBuffer: 16 * 1024 * 1024,
        signal: opts.signal,
      });
    } catch (err) {
      const execErr = err as { stderr?: string | Buffer; stdout?: string | Buffer; message?: string };
      const detail = String(execErr.stderr || execErr.stdout || execErr.message || err).trim();
      throw new Error(`tela render failed: ${detail.slice(-500)}`);
    }

    const buffer = await readFile(outputPath);
    return [{
      buffer,
      mimeType: opts.modality === 'video' ? 'video/mp4' : 'image/png',
    }];
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
