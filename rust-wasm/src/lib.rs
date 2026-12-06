use core::cell::UnsafeCell;
use core::f32::consts::TAU;

pub const MAX_BANDS: usize = 64;
pub const MAX_WAVE: usize = 128;
pub const MAX_PCM: usize = 256;

struct VisualizerState {
    num_bands: usize,
    bands: [f32; MAX_BANDS],
    peaks: [f32; MAX_BANDS],
    peak_hold: [f32; MAX_BANDS],
    waveform: [f32; MAX_WAVE],
    pcm: [f32; MAX_PCM],
    bass: f32,
    mid: f32,
    treble: f32,
    beat: f32,
    prev_bass: f32,
    phase: f32,
}

impl VisualizerState {
    const fn new() -> Self {
        Self {
            num_bands: 48,
            bands: [0.0; MAX_BANDS],
            peaks: [0.0; MAX_BANDS],
            peak_hold: [0.0; MAX_BANDS],
            waveform: [0.0; MAX_WAVE],
            pcm: [0.0; MAX_PCM],
            bass: 0.0,
            mid: 0.0,
            treble: 0.0,
            beat: 0.0,
            prev_bass: 0.0,
            phase: 0.0,
        }
    }

    fn reset(&mut self, num_bands: usize) {
        self.num_bands = num_bands.clamp(4, MAX_BANDS);
        self.bands = [0.0; MAX_BANDS];
        self.peaks = [0.0; MAX_BANDS];
        self.peak_hold = [0.0; MAX_BANDS];
        self.waveform = [0.0; MAX_WAVE];
        self.pcm = [0.0; MAX_PCM];
        self.bass = 0.0;
        self.mid = 0.0;
        self.treble = 0.0;
        self.beat = 0.0;
        self.prev_bass = 0.0;
        self.phase = 0.0;
    }

    fn update_band_smoothing(&mut self, targets: &[f32], dt: f32) {
        let dt = dt.clamp(0.001, 0.1);
        let attack = 1.0 - (-dt * 28.0).exp();
        let release = 1.0 - (-dt * 9.5).exp();
        let peak_gravity = dt * 0.55;

        let n = self.num_bands;
        let mut bass_sum = 0.0f32;
        let mut mid_sum = 0.0f32;
        let mut treble_sum = 0.0f32;

        let bass_end = (n / 5).max(1);
        let mid_end = ((n * 3) / 5).max(bass_end + 1);

        for i in 0..n {
            let target = targets[i].clamp(0.0, 1.0);
            let cur = self.bands[i];
            let coeff = if target > cur { attack } else { release };
            let next = cur + (target - cur) * coeff;
            self.bands[i] = next;

            if next >= self.peaks[i] {
                self.peaks[i] = next;
                self.peak_hold[i] = 0.22; // hold peak for 220ms
            } else if self.peak_hold[i] > 0.0 {
                self.peak_hold[i] -= dt;
            } else {
                self.peaks[i] = (self.peaks[i] - peak_gravity).max(next);
            }

            if i < bass_end {
                bass_sum += next;
            } else if i < mid_end {
                mid_sum += next;
            } else {
                treble_sum += next;
            }
        }

        self.bass = bass_sum / bass_end as f32;
        self.mid = mid_sum / (mid_end - bass_end).max(1) as f32;
        self.treble = treble_sum / (n - mid_end).max(1) as f32;

        // Beat onset detection on bass rise
        let delta = self.bass - self.prev_bass;
        if delta > 0.045 && self.bass > 0.25 {
            self.beat = (self.beat + delta * 3.2).min(1.0);
        } else {
            self.beat = (self.beat - dt * 3.8).max(0.0);
        }
        self.prev_bass = self.bass;
    }

    fn process_pcm(&mut self, sample_count: usize, dt: f32) {
        let count = sample_count.clamp(16, MAX_PCM);
        let mut targets = [0.0f32; MAX_BANDS];

        // Copy downsampled waveform
        for i in 0..MAX_WAVE {
            let idx = (i * count) / MAX_WAVE;
            self.waveform[i] = self.pcm[idx].clamp(-1.0, 1.0);
        }

        // Compute Hann-windowed DFT bins (DC+1 .. count/2)
        let half = count / 2;
        let mut mags = [0.0f32; MAX_PCM / 2];
        let inv_n = 1.0 / count as f32;

        for k in 1..half {
            let mut re = 0.0f32;
            let mut im = 0.0f32;
            let omega = TAU * k as f32 * inv_n;
            for n in 0..count {
                // Hann window
                let w = 0.5 * (1.0 - (TAU * n as f32 * inv_n).cos());
                let sample = self.pcm[n] * w;
                let angle = omega * n as f32;
                re += sample * angle.cos();
                im -= sample * angle.sin();
            }
            let mag = (re * re + im * im).sqrt() * (2.0 * inv_n);
            mags[k] = mag;
        }

        // Map linear DFT bins to logarithmic visualizer bands
        let nb = self.num_bands;
        for b in 0..nb {
            let t0 = b as f32 / nb as f32;
            let t1 = (b + 1) as f32 / nb as f32;
            // Exponential frequency mapping
            let f0 = (1.0 + t0 * t0 * (half.saturating_sub(2)) as f32) as usize;
            let f1 = ((1.0 + t1 * t1 * (half.saturating_sub(2)) as f32) as usize).max(f0 + 1);
            let mut peak_mag = 0.0f32;
            for k in f0..f1.min(half) {
                if mags[k] > peak_mag {
                    peak_mag = mags[k];
                }
            }
            // Perceptual log compression
            let db_scaled = (1.0 + peak_mag * 14.0).ln() / 2.7;
            targets[b] = db_scaled.clamp(0.0, 1.0);
        }

        self.update_band_smoothing(&targets, dt);
    }

    fn process_telemetry(
        &mut self,
        dt: f32,
        is_playing: bool,
        position_sec: f32,
        volume: f32,
        speed: f32,
        track_hash: u32,
    ) {
        let mut targets = [0.0f32; MAX_BANDS];
        let vol = volume.clamp(0.0, 1.0);
        let spd = speed.clamp(0.5, 2.0);

        if is_playing && vol > 0.005 {
            self.phase += dt * spd;
            let t = position_sec.max(0.0) * spd + self.phase * 0.15;

            // Derive deterministic per-track groove parameters from track_hash
            let h1 = ((track_hash & 0xff) as f32) / 255.0;
            let h2 = (((track_hash >> 8) & 0xff) as f32) / 255.0;
            let h3 = (((track_hash >> 16) & 0xff) as f32) / 255.0;

            let bpm = 96.0 + h1 * 42.0; // 96..138 BPM feel
            let beat_freq = bpm / 60.0;
            let beat_phase = (t * beat_freq).fract();
            let kick_env = (-beat_phase * 5.5).exp();
            let snare_phase = (t * beat_freq * 0.5 + 0.5).fract();
            let snare_env = (-snare_phase * 7.0).exp();

            let nb = self.num_bands;
            for i in 0..nb {
                let x = i as f32 / nb as f32;
                let sub = (1.0 - x * 3.2).max(0.0) * kick_env * 0.85;
                let body = (-((x - 0.35 - h2 * 0.15) * 3.8).powi(2)).exp()
                    * (0.45 + 0.45 * snare_env + 0.25 * (t * (3.1 + h3)).sin().abs());
                let air = (x * 1.15).powi(2)
                    * (0.28 + 0.42 * (t * (7.3 + x * 9.0 + h1 * 4.0)).sin().abs());
                let ripple = 0.12 * (t * (4.2 + i as f32 * 0.37) + h2 * 6.28).sin().abs();

                let raw = (sub + body + air + ripple) * (0.42 + 0.58 * vol);
                targets[i] = raw.clamp(0.04, 1.0);
            }

            // Update reactive waveform
            for i in 0..MAX_WAVE {
                let u = i as f32 / MAX_WAVE as f32;
                let w1 = (u * TAU * 2.0 + t * 5.0).sin() * (0.35 + 0.45 * kick_env);
                let w2 = (u * TAU * 5.0 - t * 9.2 + h1 * 3.14).sin() * 0.25 * (0.5 + snare_env);
                let w3 = (u * TAU * 11.0 + t * 14.0).sin() * 0.12;
                let env = (u * core::f32::consts::PI).sin(); // taper edges cleanly
                self.waveform[i] = ((w1 + w2 + w3) * env * vol).clamp(-1.0, 1.0);
            }
        } else {
            // Decay waveform smoothly toward zero when paused
            let decay = (1.0 - dt * 10.0).clamp(0.0, 1.0);
            for w in self.waveform.iter_mut() {
                *w *= decay;
            }
        }

        self.update_band_smoothing(&targets, dt);
    }
}

struct SyncState(UnsafeCell<VisualizerState>);
unsafe impl Sync for SyncState {}

static STATE: SyncState = SyncState(UnsafeCell::new(VisualizerState::new()));

#[inline]
unsafe fn state_mut<'a>() -> &'a mut VisualizerState {
    &mut *STATE.0.get()
}

#[inline]
unsafe fn state_ref<'a>() -> &'a VisualizerState {
    &*STATE.0.get()
}

#[no_mangle]
pub extern "C" fn viz_init(num_bands: u32) {
    unsafe {
        state_mut().reset(num_bands as usize);
    }
}

#[no_mangle]
pub extern "C" fn viz_bands_ptr() -> *const f32 {
    unsafe { state_ref().bands.as_ptr() }
}

#[no_mangle]
pub extern "C" fn viz_peaks_ptr() -> *const f32 {
    unsafe { state_ref().peaks.as_ptr() }
}

#[no_mangle]
pub extern "C" fn viz_wave_ptr() -> *const f32 {
    unsafe { state_ref().waveform.as_ptr() }
}

#[no_mangle]
pub extern "C" fn viz_pcm_ptr() -> *mut f32 {
    unsafe { state_mut().pcm.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn viz_process_pcm(sample_count: u32, dt_sec: f32) {
    unsafe {
        state_mut().process_pcm(sample_count as usize, dt_sec);
    }
}

#[no_mangle]
pub extern "C" fn viz_process_telemetry(
    dt_sec: f32,
    is_playing: u32,
    position_sec: f32,
    volume: f32,
    speed: f32,
    track_hash: u32,
) {
    unsafe {
        state_mut().process_telemetry(
            dt_sec,
            is_playing != 0,
            position_sec,
            volume,
            speed,
            track_hash,
        );
    }
}

#[no_mangle]
pub extern "C" fn viz_get_bass() -> f32 {
    unsafe { state_ref().bass }
}

#[no_mangle]
pub extern "C" fn viz_get_mid() -> f32 {
    unsafe { state_ref().mid }
}

#[no_mangle]
pub extern "C" fn viz_get_treble() -> f32 {
    unsafe { state_ref().treble }
}

#[no_mangle]
pub extern "C" fn viz_get_beat() -> f32 {
    unsafe { state_ref().beat }
}

// ============================================================================
// Home Engines:
// 1. Mixes for you (History 30 / 60 / 90, 3x3 grid, 3 pages, no dupes)
// 2. Speed dial (YTM + Spotify semi-random discovery, 3x3 grid, 3 pages)
// ============================================================================

pub const MAX_HOME_CANDIDATES: usize = 512;
pub const HOME_PAGES: usize = 3;
pub const HOME_TILES_PER_PAGE: usize = 9;
pub const HOME_TOTAL_TILES: usize = HOME_PAGES * HOME_TILES_PER_PAGE;

struct FastRng(u32);

impl FastRng {
    fn new(seed: u32) -> Self {
        let mut s = seed.wrapping_add(0x9E3779B9);
        s ^= s >> 16;
        s = s.wrapping_mul(0x85EBCA6B);
        s ^= s >> 13;
        s = s.wrapping_mul(0xC2B2AE35);
        s ^= s >> 16;
        Self(if s == 0 { 0x9E3779B9 } else { s })
    }

    fn next_u32(&mut self) -> u32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        x
    }

    fn next_f32(&mut self) -> f32 {
        ((self.next_u32() >> 8) as f32 + 0.5) / 16777216.0
    }
}

fn is_track_hash_used(
    track_hash: u32,
    used_hashes: &[u32; HOME_TOTAL_TILES],
    used_hash_count: usize,
) -> bool {
    if track_hash == 0 {
        return false;
    }
    for i in 0..used_hash_count {
        if used_hashes[i] == track_hash {
            return true;
        }
    }
    false
}

fn is_artist_used(artist_hash: u32, used_artists: &[u32; HOME_TILES_PER_PAGE], count: usize) -> bool {
    for i in 0..count {
        if used_artists[i] == artist_hash {
            return true;
        }
    }
    false
}

/// Shared selector for a 9-tile page: enforces no cross-page duplicates,
/// artist diversity (Pass 1 unique artists, Pass 2 backfill), and proportional
/// Spotify/YouTube blending + interleaving.
#[allow(clippy::too_many_arguments)]
fn pick_page_diverse_blended(
    ordered_indices: &[usize],
    sources: &[u8; MAX_HOME_CANDIDATES],
    artist_hashes: &[u32; MAX_HOME_CANDIDATES],
    track_hashes: &[u32; MAX_HOME_CANDIDATES],
    used_idx: &mut [bool; MAX_HOME_CANDIDATES],
    used_hashes: &mut [u32; HOME_TOTAL_TILES],
    used_hash_count: &mut usize,
    spotify_ratio: u32,
    out_page: &mut [i32],
) -> u32 {
    for slot in out_page.iter_mut().take(HOME_TILES_PER_PAGE) {
        *slot = -1;
    }

    let ratio = spotify_ratio.min(100);
    let want_sp = ((HOME_TILES_PER_PAGE as u32 * ratio + 50) / 100) as usize;
    let want_yt = HOME_TILES_PER_PAGE - want_sp;

    let mut sp_picked = [0usize; HOME_TILES_PER_PAGE];
    let mut sp_count = 0usize;
    let mut yt_picked = [0usize; HOME_TILES_PER_PAGE];
    let mut yt_count = 0usize;

    let mut page_artists = [0u32; HOME_TILES_PER_PAGE];
    let mut page_artist_count = 0usize;

    let mark_picked = |idx: usize,
                       used_idx: &mut [bool; MAX_HOME_CANDIDATES],
                       used_hashes: &mut [u32; HOME_TOTAL_TILES],
                       used_hash_count: &mut usize| {
        used_idx[idx] = true;
        let th = track_hashes[idx];
        if th != 0 && *used_hash_count < HOME_TOTAL_TILES {
            used_hashes[*used_hash_count] = th;
            *used_hash_count += 1;
        }
    };

    // Pass 1: artist-diverse picks up to target source quotas
    for &idx in ordered_indices {
        if sp_count >= want_sp && yt_count >= want_yt {
            break;
        }
        if used_idx[idx] || is_track_hash_used(track_hashes[idx], used_hashes, *used_hash_count) {
            continue;
        }
        let ah = artist_hashes[idx];
        if is_artist_used(ah, &page_artists, page_artist_count) {
            continue;
        }
        let is_sp = sources[idx] == 1;
        if is_sp && sp_count < want_sp {
            sp_picked[sp_count] = idx;
            sp_count += 1;
            page_artists[page_artist_count] = ah;
            page_artist_count += 1;
            mark_picked(idx, used_idx, used_hashes, used_hash_count);
        } else if !is_sp && yt_count < want_yt {
            yt_picked[yt_count] = idx;
            yt_count += 1;
            page_artists[page_artist_count] = ah;
            page_artist_count += 1;
            mark_picked(idx, used_idx, used_hashes, used_hash_count);
        }
    }

    // Pass 2: backfill remaining slots (preferring unique artists first, then any unused)
    if sp_count + yt_count < HOME_TILES_PER_PAGE {
        for pass_unique_artist in [true, false] {
            if sp_count + yt_count >= HOME_TILES_PER_PAGE {
                break;
            }
            for &idx in ordered_indices {
                if sp_count + yt_count >= HOME_TILES_PER_PAGE {
                    break;
                }
                if used_idx[idx]
                    || is_track_hash_used(track_hashes[idx], used_hashes, *used_hash_count)
                {
                    continue;
                }
                let ah = artist_hashes[idx];
                if pass_unique_artist && is_artist_used(ah, &page_artists, page_artist_count) {
                    continue;
                }
                if sources[idx] == 1 {
                    sp_picked[sp_count] = idx;
                    sp_count += 1;
                } else {
                    yt_picked[yt_count] = idx;
                    yt_count += 1;
                }
                if page_artist_count < HOME_TILES_PER_PAGE {
                    page_artists[page_artist_count] = ah;
                    page_artist_count += 1;
                }
                mark_picked(idx, used_idx, used_hashes, used_hash_count);
            }
        }
    }

    // Smooth proportional interleaving
    let sp_frac = ratio as f32 / 100.0;
    let mut si = 0usize;
    let mut yi = 0usize;
    let mut out_len = 0usize;

    while (si < sp_count || yi < yt_count) && out_len < HOME_TILES_PER_PAGE {
        let cur_sp_frac = if out_len == 0 {
            0.0
        } else {
            si as f32 / out_len as f32
        };
        let pick_sp = si < sp_count && (yi >= yt_count || cur_sp_frac <= sp_frac);
        if pick_sp {
            out_page[out_len] = sp_picked[si] as i32;
            si += 1;
        } else if yi < yt_count {
            out_page[out_len] = yt_picked[yi] as i32;
            yi += 1;
        }
        out_len += 1;
    }

    out_len as u32
}

struct MixesState {
    sources: [u8; MAX_HOME_CANDIDATES],
    artist_hashes: [u32; MAX_HOME_CANDIDATES],
    track_hashes: [u32; MAX_HOME_CANDIDATES],
    out_indices: [i32; HOME_TOTAL_TILES],
    out_page_counts: [u32; HOME_PAGES],
}

impl MixesState {
    const fn new() -> Self {
        Self {
            sources: [0; MAX_HOME_CANDIDATES],
            artist_hashes: [0; MAX_HOME_CANDIDATES],
            track_hashes: [0; MAX_HOME_CANDIDATES],
            out_indices: [-1; HOME_TOTAL_TILES],
            out_page_counts: [0; HOME_PAGES],
        }
    }

    fn generate(&mut self, candidate_count: usize, spotify_ratio: u32, seed: u32) {
        let n = candidate_count.min(MAX_HOME_CANDIDATES);
        self.out_indices = [-1; HOME_TOTAL_TILES];
        self.out_page_counts = [0; HOME_PAGES];
        if n == 0 {
            return;
        }

        let windows = [30usize, 60usize, 90usize];
        let mut used_idx = [false; MAX_HOME_CANDIDATES];
        let mut used_hashes = [0u32; HOME_TOTAL_TILES];
        let mut used_hash_count = 0usize;
        let mut order = [0usize; MAX_HOME_CANDIDATES];

        for (page, &win) in windows.iter().enumerate() {
            let win_len = n.min(win);
            for (i, slot) in order.iter_mut().take(win_len).enumerate() {
                *slot = i;
            }
            let mut rng = FastRng::new(seed ^ ((page as u32 + 1).wrapping_mul(0x9E3779B9)));
            // Fisher-Yates shuffle within the 30 / 60 / 90 history window
            for i in (1..win_len).rev() {
                let j = (rng.next_u32() as usize) % (i + 1);
                order.swap(i, j);
            }

            let start = page * HOME_TILES_PER_PAGE;
            let count = pick_page_diverse_blended(
                &order[..win_len],
                &self.sources,
                &self.artist_hashes,
                &self.track_hashes,
                &mut used_idx,
                &mut used_hashes,
                &mut used_hash_count,
                spotify_ratio,
                &mut self.out_indices[start..start + HOME_TILES_PER_PAGE],
            );
            self.out_page_counts[page] = count;
        }
    }
}

struct SpeedDialState {
    sources: [u8; MAX_HOME_CANDIDATES],
    artist_hashes: [u32; MAX_HOME_CANDIDATES],
    track_hashes: [u32; MAX_HOME_CANDIDATES],
    weights: [f32; MAX_HOME_CANDIDATES],
    out_indices: [i32; HOME_TOTAL_TILES],
    out_page_counts: [u32; HOME_PAGES],
}

impl SpeedDialState {
    const fn new() -> Self {
        Self {
            sources: [0; MAX_HOME_CANDIDATES],
            artist_hashes: [0; MAX_HOME_CANDIDATES],
            track_hashes: [0; MAX_HOME_CANDIDATES],
            weights: [1.0; MAX_HOME_CANDIDATES],
            out_indices: [-1; HOME_TOTAL_TILES],
            out_page_counts: [0; HOME_PAGES],
        }
    }

    fn generate(&mut self, candidate_count: usize, spotify_ratio: u32, seed: u32) {
        let n = candidate_count.min(MAX_HOME_CANDIDATES);
        self.out_indices = [-1; HOME_TOTAL_TILES];
        self.out_page_counts = [0; HOME_PAGES];
        if n == 0 {
            return;
        }

        // Semi-random weighted ranking (serendipitous discovery, not strict recency)
        let mut rng = FastRng::new(seed ^ 0x517CC1B7);
        let mut scores = [0.0f32; MAX_HOME_CANDIDATES];
        let mut order = [0usize; MAX_HOME_CANDIDATES];
        for i in 0..n {
            order[i] = i;
            let w = self.weights[i].clamp(0.05, 10.0);
            // Weighted random jitter: high-affinity items are more likely near top,
            // but every re-roll surfaces a fresh semi-random mix.
            let u = rng.next_f32().max(1e-4);
            scores[i] = w * (0.35 + 1.3 * u) + rng.next_f32() * 0.45;
        }

        // Insertion/selection sort is fast for <= 512 elements in no_std/wasm
        for i in 1..n {
            let key_idx = order[i];
            let key_score = scores[key_idx];
            let mut j = i;
            while j > 0 && scores[order[j - 1]] < key_score {
                order[j] = order[j - 1];
                j -= 1;
            }
            order[j] = key_idx;
        }

        let mut used_idx = [false; MAX_HOME_CANDIDATES];
        let mut used_hashes = [0u32; HOME_TOTAL_TILES];
        let mut used_hash_count = 0usize;

        for page in 0..HOME_PAGES {
            let start = page * HOME_TILES_PER_PAGE;
            let count = pick_page_diverse_blended(
                &order[..n],
                &self.sources,
                &self.artist_hashes,
                &self.track_hashes,
                &mut used_idx,
                &mut used_hashes,
                &mut used_hash_count,
                spotify_ratio,
                &mut self.out_indices[start..start + HOME_TILES_PER_PAGE],
            );
            self.out_page_counts[page] = count;
        }
    }
}

struct SyncMixesState(UnsafeCell<MixesState>);
unsafe impl Sync for SyncMixesState {}
static MIXES_STATE: SyncMixesState = SyncMixesState(UnsafeCell::new(MixesState::new()));

struct SyncSpeedDialState(UnsafeCell<SpeedDialState>);
unsafe impl Sync for SyncSpeedDialState {}
static SD_STATE: SyncSpeedDialState = SyncSpeedDialState(UnsafeCell::new(SpeedDialState::new()));

#[no_mangle]
pub extern "C" fn mixes_sources_ptr() -> *mut u8 {
    unsafe { (*MIXES_STATE.0.get()).sources.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn mixes_artist_hashes_ptr() -> *mut u32 {
    unsafe { (*MIXES_STATE.0.get()).artist_hashes.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn mixes_track_hashes_ptr() -> *mut u32 {
    unsafe { (*MIXES_STATE.0.get()).track_hashes.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn mixes_generate(candidate_count: u32, spotify_ratio: u32, seed: u32) {
    unsafe {
        (*MIXES_STATE.0.get()).generate(candidate_count as usize, spotify_ratio, seed);
    }
}

#[no_mangle]
pub extern "C" fn mixes_out_indices_ptr() -> *const i32 {
    unsafe { (*MIXES_STATE.0.get()).out_indices.as_ptr() }
}

#[no_mangle]
pub extern "C" fn mixes_out_counts_ptr() -> *const u32 {
    unsafe { (*MIXES_STATE.0.get()).out_page_counts.as_ptr() }
}

#[no_mangle]
pub extern "C" fn sd_sources_ptr() -> *mut u8 {
    unsafe { (*SD_STATE.0.get()).sources.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn sd_artist_hashes_ptr() -> *mut u32 {
    unsafe { (*SD_STATE.0.get()).artist_hashes.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn sd_track_hashes_ptr() -> *mut u32 {
    unsafe { (*SD_STATE.0.get()).track_hashes.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn sd_weights_ptr() -> *mut f32 {
    unsafe { (*SD_STATE.0.get()).weights.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn sd_generate(candidate_count: u32, spotify_ratio: u32, seed: u32) {
    unsafe {
        (*SD_STATE.0.get()).generate(candidate_count as usize, spotify_ratio, seed);
    }
}

#[no_mangle]
pub extern "C" fn sd_out_indices_ptr() -> *const i32 {
    unsafe { (*SD_STATE.0.get()).out_indices.as_ptr() }
}

#[no_mangle]
pub extern "C" fn sd_out_counts_ptr() -> *const u32 {
    unsafe { (*SD_STATE.0.get()).out_page_counts.as_ptr() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn telemetry_produces_active_bands_and_decays_on_pause() {
        let mut st = VisualizerState::new();
        st.reset(32);

        for i in 0..20 {
            st.process_telemetry(0.016, true, i as f32 * 0.05, 0.8, 1.0, 0x123456);
        }

        let active_sum: f32 = st.bands[..32].iter().sum();
        assert!(active_sum > 1.0, "expected active bands > 1.0, got {active_sum}");
        assert!(st.bass > 0.0);

        for _ in 0..80 {
            st.process_telemetry(0.03, false, 1.0, 0.8, 1.0, 0x123456);
        }

        let paused_sum: f32 = st.bands[..32].iter().sum();
        assert!(paused_sum < 0.05, "expected bands to decay when paused, got {paused_sum}");
    }

    #[test]
    fn pcm_fft_detects_low_vs_high_frequency_sine() {
        let mut st = VisualizerState::new();
        st.reset(24);

        // Low-frequency sine wave (bin ~2)
        for n in 0..128 {
            st.pcm[n] = (TAU * 2.0 * n as f32 / 128.0).sin();
        }
        for _ in 0..10 {
            st.process_pcm(128, 0.016);
        }
        let low_bass = st.bass;
        let low_treble = st.treble;
        assert!(low_bass > low_treble, "low sine should excite bass ({low_bass}) > treble ({low_treble})");

        // High-frequency sine wave (bin ~48)
        st.reset(24);
        for n in 0..128 {
            st.pcm[n] = (TAU * 48.0 * n as f32 / 128.0).sin();
        }
        for _ in 0..10 {
            st.process_pcm(128, 0.016);
        }
        assert!(st.treble > st.bass, "high sine should excite treble ({}) > bass ({})", st.treble, st.bass);
    }

    #[test]
    fn mixes_for_you_enforces_30_60_90_windows_and_no_cross_page_dupes() {
        let mut st = MixesState::new();
        for i in 0..100 {
            st.sources[i] = if i % 2 == 0 { 1 } else { 0 };
            st.artist_hashes[i] = 1000 + i as u32;
            st.track_hashes[i] = 5000 + i as u32;
        }
        st.generate(100, 50, 42);

        assert_eq!(st.out_page_counts, [9, 9, 9]);

        let mut seen = [false; 100];
        for page in 0..3 {
            let max_idx = (page + 1) * 30;
            let start = page * HOME_TILES_PER_PAGE;
            let mut sp_count = 0usize;
            for slot in 0..HOME_TILES_PER_PAGE {
                let idx = st.out_indices[start + slot];
                assert!(idx >= 0 && (idx as usize) < max_idx, "page {page} picked {idx} >= {max_idx}");
                assert!(!seen[idx as usize], "duplicate index {idx} across pages");
                seen[idx as usize] = true;
                if st.sources[idx as usize] == 1 {
                    sp_count += 1;
                }
            }
            assert!((4..=5).contains(&sp_count), "expected ~50% spotify on page {page}, got {sp_count}");
        }
    }

    #[test]
    fn speed_dial_produces_27_unique_semi_random_tiles_and_rerolls() {
        let mut st1 = SpeedDialState::new();
        let mut st2 = SpeedDialState::new();
        for i in 0..80 {
            let src = if i % 2 == 0 { 1 } else { 0 };
            let ah = 2000 + i as u32;
            let th = 9000 + i as u32;
            let w = 0.5 + (i % 5) as f32 * 0.3;
            st1.sources[i] = src;
            st1.artist_hashes[i] = ah;
            st1.track_hashes[i] = th;
            st1.weights[i] = w;
            st2.sources[i] = src;
            st2.artist_hashes[i] = ah;
            st2.track_hashes[i] = th;
            st2.weights[i] = w;
        }

        st1.generate(80, 50, 1);
        st2.generate(80, 50, 2);

        assert_eq!(st1.out_page_counts, [9, 9, 9]);
        assert_eq!(st2.out_page_counts, [9, 9, 9]);

        let mut seen = [false; 80];
        for &idx in st1.out_indices.iter() {
            assert!(idx >= 0 && (idx as usize) < 80);
            assert!(!seen[idx as usize], "duplicate index {idx} in speed dial");
            seen[idx as usize] = true;
        }

        assert_ne!(st1.out_indices, st2.out_indices, "re-roll with new seed should vary Speed Dial");
    }
}
