export interface DownloadAuditStatus {
  phase: 'idle' | 'running' | 'completed' | 'cancelled';
  total: number;
  scanned: number;
  failed: number;
}

export interface SmartDjBackgroundStatus {
  phase: 'off' | 'waiting' | 'paused' | 'analyzing' | 'complete';
  total: number;
  manuallyPaused?: boolean;
  oneShot?: boolean;
  analyzed: number;
  failed: number;
}
