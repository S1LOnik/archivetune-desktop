export function resolveVisualizerColor(context: CanvasRenderingContext2D, color: string | null | undefined): string {
  context.save();
  context.fillStyle = '#cbb9f5';
  if (color) context.fillStyle = color;
  const resolved = context.fillStyle as string;
  context.restore();
  return resolved;
}
