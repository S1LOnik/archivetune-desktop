const HOME_WIDGET_GRID_SIZES = {
  9: { columns: 3, rows: 3, tileCount: 9 },
  12: { columns: 4, rows: 3, tileCount: 12 },
  16: { columns: 4, rows: 4, tileCount: 16 },
  18: { columns: 6, rows: 3, tileCount: 18 },
  24: { columns: 8, rows: 3, tileCount: 24 },
} as const;

export type HomeWidgetTileCount = keyof typeof HOME_WIDGET_GRID_SIZES;

export const MAX_HOME_WIDGET_TILES = HOME_WIDGET_GRID_SIZES[24].tileCount;

export function getHomeWidgetGridSize(windowWidth: number, windowHeight: number) {
  if (windowWidth < 1050) return HOME_WIDGET_GRID_SIZES[9];
  if (windowWidth < 1700) return HOME_WIDGET_GRID_SIZES[windowHeight < 1200 ? 12 : 16];
  if (windowWidth < 2200) return HOME_WIDGET_GRID_SIZES[18];
  return HOME_WIDGET_GRID_SIZES[24];
}
