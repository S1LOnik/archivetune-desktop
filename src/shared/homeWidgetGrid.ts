const HOME_WIDGET_GRID_SIZES = {
  3: { columns: 3, tileCount: 9 },
  4: { columns: 4, tileCount: 16 },
  5: { columns: 5, tileCount: 25 },
} as const;

export type HomeWidgetTileCount = (typeof HOME_WIDGET_GRID_SIZES)[3 | 4 | 5]['tileCount'];

export const MAX_HOME_WIDGET_TILES = HOME_WIDGET_GRID_SIZES[5].tileCount;

export function getHomeWidgetGridSize(windowWidth: number) {
  if (windowWidth < 1050) return HOME_WIDGET_GRID_SIZES[3];
  if (windowWidth < 1850) return HOME_WIDGET_GRID_SIZES[4];
  return HOME_WIDGET_GRID_SIZES[5];
}
