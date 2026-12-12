import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAsBlob } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mirrorOrigin, type StreamPreferences } from '../shared/streamPolicy';

export class LanMirror {
  private origin?: string;
  constructor(settings: StreamPreferences, private timeout = 450) {
    if (settings.mirrorEnabled) this.origin = mirrorOrigin(settings.mirrorUrl);
  }

  private path(id: string, type: 'flac' | 'jsonl') {
    const key = createHash('sha256').update(id).digest('hex');
    return this.origin + (type === 'flac' ? '/audio/' : '/lyrics/') + key + '.' + type;
  }

  async audio(id: string, signal?: AbortSignal) {
    if (!this.origin || !id) return;
    const url = this.path(id, 'flac');
    const timeout = AbortSignal.timeout(this.timeout);
    try {
      const response = await fetch(url, { redirect: 'error', headers: { Range: 'bytes=0-3' },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      const reader = response.body?.getReader();
      if (!reader) return;
      try {
        const prefix = Buffer.alloc(4);
        let offset = 0;
        while (response.ok && offset < 4) {
          const chunk = await reader.read();
          if (chunk.done) break;
          offset += Buffer.from(chunk.value).copy(prefix, offset);
        }
        if (prefix.toString() === 'fLaC') return url;
      } finally { void reader.cancel().catch(() => {}); }
    } catch { /* Continue with normal routing. */ }
  }

  async lyrics(id: string) {
    if (!this.origin || !id) return;
    try {
      const response = await fetch(this.path(id, 'jsonl'), { signal: AbortSignal.timeout(this.timeout), redirect: 'error' });
      if (!response.ok || !response.body) { await response.body?.cancel(); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      const reader = response.body.getReader();
      while (true) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        size += chunk.length;
        if (size > 512 * 1024) { await reader.cancel(); return; }
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks).toString();
    } catch { return; }
  }

  private async put(url: string, body: string | Blob) {
    try {
      const response = await fetch(url, { method: 'PUT', body, redirect: 'error',
        signal: AbortSignal.timeout(60000),
        headers: { 'Content-Type': typeof body === 'string' ? 'application/x-ndjson' : 'audio/flac' } });
      await response.body?.cancel();
      return response.ok;
    } catch { return false; }
  }

  async uploadLyrics(content: string, id?: string) {
    if (!this.origin) return false;
    return this.put(id ? this.path(id, 'jsonl') : this.origin + '/lyrics/archive.jsonl', content);
  }

  async uploadAudio(id: string, file: string) {
    if (!this.origin || !id) return false;
    let temporary: string | undefined;
    try {
      // Offline saves use Matroska. Only remux genuine FLAC streams.
      if (file.endsWith('.mka')) {
        temporary = await mkdtemp(join(tmpdir(), 'at-mirror-'));
        const output = join(temporary, 'audio.flac');
        await promisify(execFile)('ffmpeg', ['-nostdin', '-v', 'error', '-i', file,
          '-map', '0:a:0', '-c:a', 'copy', '-f', 'flac', output], { timeout: 30000 });
        file = output;
      }
      return await this.put(this.path(id, 'flac'), await openAsBlob(file));
    } catch { return false; }
    finally { if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => {}); }
  }
}
