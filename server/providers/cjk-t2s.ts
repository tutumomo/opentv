import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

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

export async function convertTraditionalToSimplified(text: string): Promise<string> {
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
