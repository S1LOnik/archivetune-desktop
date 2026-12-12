/**
 * wasmVisualizer.ts — Loader and zero-copy typed-array bridge for the Rust WASM DSP engine.
 */

export interface WasmVizExports {
  memory: WebAssembly.Memory;
  viz_init: (numBands: number) => void;
  viz_bands_ptr: () => number;
  viz_peaks_ptr: () => number;
  viz_wave_ptr: () => number;
  viz_pcm_ptr: () => number;
  viz_process_pcm: (sampleCount: number, dtSec: number) => void;
  viz_process_telemetry: (
    dtSec: number,
    isPlaying: number,
    positionSec: number,
    volume: number,
    speed: number,
    trackHash: number
  ) => void;
  viz_get_bass: () => number;
  viz_get_mid: () => number;
  viz_get_treble: () => number;
  viz_get_beat: () => number;
  mixes_sources_ptr: () => number;
  mixes_artist_hashes_ptr: () => number;
  mixes_track_hashes_ptr: () => number;
  mixes_generate_sized?: (candidateCount: number, spotifyRatio: number, seed: number, tileCount: number) => void;
  mixes_out_indices_ptr: () => number;
  mixes_out_counts_ptr: () => number;
  sd_sources_ptr: () => number;
  sd_artist_hashes_ptr: () => number;
  sd_track_hashes_ptr: () => number;
  sd_weights_ptr: () => number;
  sd_generate_sized?: (candidateCount: number, spotifyRatio: number, seed: number, tileCount: number) => void;
  sd_out_indices_ptr: () => number;
  sd_out_counts_ptr: () => number;
}

export interface VisualizerFrame {
  bands: Float32Array;
  peaks: Float32Array;
  waveform: Float32Array;
  bass: number;
  mid: number;
  treble: number;
  beat: number;
}

const MAX_WAVE = 128;
// Matches HOME_TILES_PER_PAGE in rust-wasm/src/lib.rs, including unused output slots.
export const WASM_HOME_PAGE_STRIDE = 25;

function clampBandCount(numBands: number): number {
  return Number.isFinite(numBands) ? Math.max(4, Math.min(64, Math.trunc(numBands))) : 48;
}

let instancePromise: Promise<WasmVizExports | null> | null = null;
let cachedExports: WasmVizExports | null = null;
let currentBandCount = 48;

export function hashTrackId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export async function initWasmVisualizer(numBands = 48): Promise<WasmVizExports | null> {
  currentBandCount = clampBandCount(numBands);
  if (cachedExports) {
    cachedExports.viz_init(currentBandCount);
    return cachedExports;
  }

  if (!instancePromise) {
    instancePromise = (async () => {
      try {
        const res = await fetch('./archivetune_viz.wasm');
        if (!res.ok) throw new Error(`Failed to fetch wasm: ${res.status}`);
        const bytes = await res.arrayBuffer();
        const { instance } = await WebAssembly.instantiate(bytes, {});
        const exports = instance.exports as unknown as WasmVizExports;
        exports.viz_init(currentBandCount);
        cachedExports = exports;
        return exports;
      } catch (err) {
        console.warn('Rust WASM visualizer failed to load, using fallback:', err);
        return null;
      }
    })();
  }

  return instancePromise;
}

export function getWasmExports(): WasmVizExports | null {
  return cachedExports;
}

export async function ensureWasmLoaded(): Promise<WasmVizExports | null> {
  if (cachedExports) return cachedExports;
  return initWasmVisualizer(currentBandCount);
}

export function stepWasmVisualizer(
  dtSec: number,
  isPlaying: boolean,
  positionSec: number,
  volume: number,
  speed: number,
  trackHash: number,
  numBands = 48
): VisualizerFrame | null {
  const exp = cachedExports;
  if (!exp) return null;

  const clampedBands = clampBandCount(numBands);
  if (clampedBands !== currentBandCount) {
    currentBandCount = clampedBands;
    exp.viz_init(clampedBands);
  }

  exp.viz_process_telemetry(
    Number.isFinite(dtSec) ? Math.max(0, Math.min(0.1, dtSec)) : 1 / 60,
    isPlaying ? 1 : 0,
    Number.isFinite(positionSec) ? Math.max(0, positionSec) : 0,
    Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0,
    Number.isFinite(speed) && speed > 0 ? speed : 1,
    trackHash >>> 0
  );

  const mem = exp.memory.buffer;
  const bandsPtr = exp.viz_bands_ptr();
  const peaksPtr = exp.viz_peaks_ptr();
  const wavePtr = exp.viz_wave_ptr();

  return {
    bands: new Float32Array(mem, bandsPtr, currentBandCount),
    peaks: new Float32Array(mem, peaksPtr, currentBandCount),
    waveform: new Float32Array(mem, wavePtr, MAX_WAVE),
    bass: exp.viz_get_bass(),
    mid: exp.viz_get_mid(),
    treble: exp.viz_get_treble(),
    beat: exp.viz_get_beat(),
  };
}
