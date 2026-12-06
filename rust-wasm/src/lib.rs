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
}
