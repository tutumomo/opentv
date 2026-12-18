import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface TelaLoraEntry {
  name: string;
  relativePath: string;
  fullPath: string;
  source: 'tela' | 'comfyui' | 'custom';
  sizeMb: number;
}

const LORA_EXTENSIONS = new Set(['.safetensors', '.pt', '.ckpt']);
const MAX_SCAN_DEPTH = 3;

async function scanLoraDirectory(
  rootDir: string,
  source: TelaLoraEntry['source'],
  currentDir: string,
  depth: number,
  out: TelaLoraEntry[],
): Promise<void> {
  if (depth > MAX_SCAN_DEPTH) return;
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch {
    // fail-open: missing or unreadable LoRA directory simply yields no entries
    return;
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await scanLoraDirectory(rootDir, source, fullPath, depth + 1, out);
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!LORA_EXTENSIONS.has(ext)) continue;
    try {
      const info = await stat(fullPath);
      const relativePath = path.relative(rootDir, fullPath).replace(/\\/g, '/');
      out.push({
        name: path.basename(entry.name, ext),
        relativePath,
        fullPath,
        source,
        sizeMb: Math.round((info.size / (1024 * 1024)) * 10) / 10,
      });
    } catch {
      // fail-open: skip unreadable file metadata
    }
  }
}

export async function listTelaLoras(customDirs: string[] = []): Promise<TelaLoraEntry[]> {
  const home = os.homedir();
  const roots: Array<{ dir: string; source: TelaLoraEntry['source'] }> = [
    { dir: path.join(home, '.tela', 'models', 'loras'), source: 'tela' },
    { dir: path.join(home, 'ComfyUI', 'models', 'loras'), source: 'comfyui' },
    { dir: '/mnt/gdrive/Models/Lora', source: 'custom' },
    ...customDirs.map((dir) => ({ dir, source: 'custom' as const })),
  ];

  const seenPaths = new Set<string>();
  const results: TelaLoraEntry[] = [];
  for (const { dir, source } of roots) {
    const found: TelaLoraEntry[] = [];
    await scanLoraDirectory(dir, source, dir, 0, found);
    for (const item of found) {
      if (seenPaths.has(item.fullPath)) continue;
      seenPaths.add(item.fullPath);
      results.push(item);
    }
  }

  results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return results;
}

export function formatTelaLoraArg(lora?: string, strength?: number): string | undefined {
  const trimmed = lora?.trim();
  if (!trimmed || trimmed.toLowerCase() === 'none') return undefined;
  if (strength === undefined || !Number.isFinite(strength)) return trimmed;
  // Avoid appending duplicate strength suffix if the user already specified `path:strength`.
  const hasColonStrength = /:\d+(?:\.\d+)?(?::(?:fold|branch|ref))?$/i.test(trimmed);
  if (hasColonStrength) return trimmed;
  const clamped = Math.max(0, Math.min(2, Math.round(strength * 100) / 100));
  return `${trimmed}:${clamped}`;
}

export interface TelaLoraSpec {
  path: string;
  strength?: number;
  trigger?: string;
}

export function formatTelaLoraArgs(opts: {
  lora?: string;
  loraStrength?: number;
  loras?: TelaLoraSpec[];
}): string[] {
  const list: string[] = [];
  if (Array.isArray(opts.loras) && opts.loras.length > 0) {
    for (const item of opts.loras) {
      const formatted = formatTelaLoraArg(item?.path, item?.strength);
      if (formatted) list.push(formatted);
    }
    return list;
  }
  const single = formatTelaLoraArg(opts.lora, opts.loraStrength);
  if (single) list.push(single);
  return list;
}

export function appendLoraTriggerWords(prompt: string, loras?: TelaLoraSpec[]): string {
  if (!Array.isArray(loras) || !loras.length) return prompt;
  const lower = prompt.toLowerCase();
  const additions: string[] = [];
  for (const item of loras) {
    const trigger = item?.trigger?.trim();
    if (!trigger) continue;
    if (!lower.includes(trigger.toLowerCase()) && !additions.some((a) => a.toLowerCase() === trigger.toLowerCase())) {
      additions.push(trigger);
    }
  }
  if (!additions.length) return prompt;
  return prompt.trim() ? `${prompt.trim()}, ${additions.join(', ')}` : additions.join(', ');
}
