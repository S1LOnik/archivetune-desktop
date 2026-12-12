export interface EditorLine {
  time: number;
  text: string;
  words?: { startTime: number; endTime: number; text: string }[];
}
export type EditAction = 'save' | 'lrc' | 'jsonl';

export function retime(line: EditorLine, seconds: number): EditorLine {
  const time = Math.max(0, Math.round(seconds * 1000) / 1000);
  const shift = (value: number) => Math.max(0, value + time - line.time);
  return { ...line, time, words: line.words?.map(word => ({
    ...word, startTime: shift(word.startTime), endTime: shift(word.endTime),
  })) };
}

export function nudge(lines: EditorLine[], ms: number, index?: number) {
  return lines.map((line, i) => index === undefined || index === i ? retime(line, line.time + ms / 1000) : line);
}

export function formatLrc(lines: EditorLine[]) {
  return lines.map(({ time, text }, i) => {
    if (!Number.isFinite(time) || time < 0 || !text.trim() || /[\r\n]/.test(text) || (i && time < lines[i - 1].time))
      throw new Error(`Check line ${i + 1}. Enter text and use increasing timestamps.`);
    const ms = Math.round(time * 1000);
    const pad = (n: number, length = 2) => String(n).padStart(length, '0');
    return `[${pad(Math.floor(ms / 60000))}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}]${text.trim()}\n`;
  }).join('');
}
