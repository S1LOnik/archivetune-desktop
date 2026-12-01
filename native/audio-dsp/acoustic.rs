//! Rust port of `runAcousticAuditFft` for `native/audio-dsp`.
//!
//! Review notes:
//! - Exact parity: Uses `FFT_SIZE = 4096`, `STEP = 2048`, and `num_frames = (len - 4096) / 2048`
//!   (no `+ 1`). Applies `f32` Hann windowing into `fft.real`, runs the existing 4096 `Fft`,
//!   accumulates `f64` magnitudes `sqrt(re^2 + im^2)` and energies `mag * mag` across `2048` bins,
//!   and matches JS `Math.round` via `f64::round` on non-negative frequencies.
//! - Allocation: Performs zero heap allocations; `sum_mag` and `sum_energy` live on the stack
//!   (32 KiB total) and `fft` buffers are reused in-place across frames.
//! - Unsupported / fallback cases: Returns `None` if `fft` is not prepared for 4096 samples, if
//!   `sample_rate` is non-finite or `<= 0.0`, if `bin_hz` or bin-bound divisions are non-finite,
//!   if any input sample is non-finite, or if `f32` FFT overflow produces non-finite magnitudes or
//!   energy totals.
//! - Cutoff and energy edge conditions: Short inputs (`len < 6144`, i.e., `num_frames == 0`) and
//!   all-zero inputs (`max_mag == 0.0`) return `Some([0.0, 0.0, nyquist_hz, 0.0, 0.0])`. Signals
//!   below `1e-8` preserve the JS `+ 1e-8` / `.max(1e-8)` dB floor behavior. When `k15k >= 2048`
//!   (e.g., `sample_rate <= 30000`), JS reads past `sumEnergy` (`undefined` -> `NaN`) and takes the
//!   `ratio = 0` branch; Rust mirrors `ratio = 0.0` directly without out-of-bounds indexing.

pub(super) const FFT_SIZE: usize = 4096;
const STEP: usize = FFT_SIZE / 2;
const NUM_BINS: usize = FFT_SIZE / 2;
const QUARTER_TURN_TWIDDLE_IDX: usize = FFT_SIZE / 4;

const MAX_DB_DROP: f64 = 42.0;
const DB_FLOOR: f64 = 1e-8;
const ROLLOFF_ENERGY_FRACTION: f64 = 0.99;

const VERDICT_SUSPECTED_FAKE: f64 = 0.0;
const VERDICT_UPSCALED_LOSSY: f64 = 1.0;
const VERDICT_TRUE_LOSSLESS: f64 = 2.0;

#[inline]
fn window_bitrev_radix4(
    window: &[f32; FFT_SIZE],
    hann: &[f32; FFT_SIZE],
    reverse: &[u16; FFT_SIZE],
    quarter_turn: (f64, f64),
    real: &mut [f32; FFT_SIZE],
    imag: &mut [f32; FFT_SIZE],
) {
    let (cosine_q, sine_q) = quarter_turn;
    for chunk_idx in 0..(FFT_SIZE / 4) {
        let base = chunk_idx * 4;
        // Bit-masking proves < FFT_SIZE for safe, bounds-check-free indexing.
        let r0 = usize::from(reverse[base]) & (FFT_SIZE - 1);
        let r1 = usize::from(reverse[base + 1]) & (FFT_SIZE - 1);
        let r2 = usize::from(reverse[base + 2]) & (FFT_SIZE - 1);
        let r3 = usize::from(reverse[base + 3]) & (FFT_SIZE - 1);

        let x0 = f64::from(window[r0] * hann[r0]);
        let x1 = f64::from(window[r1] * hann[r1]);
        let x2 = f64::from(window[r2] * hann[r2]);
        let x3 = f64::from(window[r3] * hann[r3]);

        // Stage 1 (width = 2): twiddle (1.0, -0.0) and zero imaginary input.
        let a0 = f64::from((x0 + x1) as f32);
        let a1 = f64::from((x0 - x1) as f32);
        let a2 = f64::from((x2 + x3) as f32);
        let a3 = f64::from((x2 - x3) as f32);

        // Stage 2 (width = 4): even pair uses (1.0, -0.0), odd pair uses quarter-turn twiddle.
        let r3_rot = a3 * cosine_q;
        let i3_rot = a3 * sine_q;

        real[base] = (a0 + a2) as f32;
        real[base + 2] = (a0 - a2) as f32;
        imag[base] = 0.0;
        imag[base + 2] = 0.0;

        real[base + 1] = (a1 + r3_rot) as f32;
        real[base + 3] = (a1 - r3_rot) as f32;
        imag[base + 1] = i3_rot as f32;
        imag[base + 3] = (0.0 - i3_rot) as f32;
    }
}

#[inline]
fn stage_8(real: &mut [f32; FFT_SIZE], imag: &mut [f32; FFT_SIZE], twiddles: &[(f64, f64)]) {
    let (c0, s0) = twiddles[0];
    let (c1, s1) = twiddles[1];
    let (c2, s2) = twiddles[2];
    let (c3, s3) = twiddles[3];
    let (real_chunks, _) = real.as_chunks_mut::<8>();
    let (imag_chunks, _) = imag.as_chunks_mut::<8>();
    for (re_chunk, im_chunk) in real_chunks.iter_mut().zip(imag_chunks) {
        for (offset, (cosine, sine)) in [(0, (c0, s0)), (1, (c1, s1)), (2, (c2, s2)), (3, (c3, s3))]
        {
            let lr = f64::from(re_chunk[offset]);
            let li = f64::from(im_chunk[offset]);
            let rr = f64::from(re_chunk[offset + 4]);
            let ri = f64::from(im_chunk[offset + 4]);
            let r = rr * cosine - ri * sine;
            let i = rr * sine + ri * cosine;
            re_chunk[offset] = (lr + r) as f32;
            im_chunk[offset] = (li + i) as f32;
            re_chunk[offset + 4] = (lr - r) as f32;
            im_chunk[offset + 4] = (li - i) as f32;
        }
    }
}

#[inline]
fn butterfly_stage<'a, I>(
    real: &mut [f32; FFT_SIZE],
    imag: &mut [f32; FFT_SIZE],
    width: usize,
    make_twiddles: impl Fn() -> I,
) where
    I: Iterator<Item = &'a (f64, f64)>,
{
    let half = width / 2;
    for (re_chunk, im_chunk) in real
        .chunks_exact_mut(width)
        .zip(imag.chunks_exact_mut(width))
    {
        let (re_l, re_r) = re_chunk.split_at_mut(half);
        let (im_l, im_r) = im_chunk.split_at_mut(half);
        for (((lr_p, li_p), (rr_p, ri_p)), &(cosine, sine)) in re_l
            .iter_mut()
            .zip(im_l.iter_mut())
            .zip(re_r.iter_mut().zip(im_r.iter_mut()))
            .zip(make_twiddles())
        {
            let lr = f64::from(*lr_p);
            let li = f64::from(*li_p);
            let rr = f64::from(*rr_p);
            let ri = f64::from(*ri_p);
            let r = rr * cosine - ri * sine;
            let i = rr * sine + ri * cosine;
            *lr_p = (lr + r) as f32;
            *li_p = (li + i) as f32;
            *rr_p = (lr - r) as f32;
            *ri_p = (li - i) as f32;
        }
    }
}

#[inline]
fn accumulate_final_stage(
    real: &[f32; FFT_SIZE],
    imag: &[f32; FFT_SIZE],
    twiddles: &[(f64, f64)],
    sum_mag: &mut [f64; NUM_BINS],
    sum_energy: &mut [f64; NUM_BINS],
) -> bool {
    // Only bins 0..NUM_BINS are read by the acoustic audit; skip the redundant upper half.
    let (re_l, re_r) = real.split_at(NUM_BINS);
    let (im_l, im_r) = imag.split_at(NUM_BINS);
    for (((((&lr_v, &li_v), (&rr_v, &ri_v)), &(cosine, sine)), mag_acc), energy_acc) in re_l
        .iter()
        .zip(im_l.iter())
        .zip(re_r.iter().zip(im_r.iter()))
        .zip(twiddles.iter())
        .zip(sum_mag.iter_mut())
        .zip(sum_energy.iter_mut())
    {
        let lr = f64::from(lr_v);
        let li = f64::from(li_v);
        let rr = f64::from(rr_v);
        let ri = f64::from(ri_v);
        let r = rr * cosine - ri * sine;
        let i = rr * sine + ri * cosine;
        let re = f64::from((lr + r) as f32);
        let im = f64::from((li + i) as f32);
        let mag = (re * re + im * im).sqrt();
        if !mag.is_finite() {
            return false;
        }
        *mag_acc += mag;
        *energy_acc += mag * mag;
    }
    true
}

/// Analyzes mono PCM samples using the prepared 4096-point FFT and returns
/// `[cutoffHz, rollOffHz, nyquistHz, highBandEnergyRatio, verdictId]`, or `None`
/// when inputs are unsupported/non-finite and require TypeScript fallback.
pub(super) fn analyze(samples: &[f32], sample_rate: f64, fft: &mut super::Fft) -> Option<[f64; 5]> {
    if fft.real.len() != FFT_SIZE
        || fft.imaginary.len() != FFT_SIZE
        || fft.hann.len() != FFT_SIZE
        || fft.reverse.len() != FFT_SIZE
        || fft.twiddles.len() != NUM_BINS
        || fft.small_stage_twiddles.len() != super::SMALL_STAGE_TWIDDLES_LEN
    {
        return None;
    }
    if !sample_rate.is_finite() || sample_rate <= 0.0 {
        return None;
    }

    let nyquist_hz = sample_rate / 2.0;
    let bin_hz = nyquist_hz / (NUM_BINS as f64);
    if !bin_hz.is_finite() || bin_hz <= 0.0 {
        return None;
    }

    let k1k_f = (1000.0 / bin_hz).floor();
    let k15k_f = (15000.0 / bin_hz).floor();
    let k20_5k_f = (20500.0 / bin_hz).floor();
    let k22k_f = (22050.0 / bin_hz).floor();
    if !k1k_f.is_finite() || !k15k_f.is_finite() || !k20_5k_f.is_finite() || !k22k_f.is_finite() {
        return None;
    }

    if samples.iter().any(|sample| !sample.is_finite()) {
        return None;
    }

    // Match JS `Math.floor((samples.length - 4096) / 2048)` without `+ 1`.
    let num_frames = if samples.len() >= FFT_SIZE {
        (samples.len() - FFT_SIZE) / STEP
    } else {
        0
    };
    if num_frames == 0 {
        return Some([0.0, 0.0, nyquist_hz, 0.0, VERDICT_SUSPECTED_FAKE]);
    }

    let quarter_turn = fft.twiddles[QUARTER_TURN_TWIDDLE_IDX];
    let real: &mut [f32; FFT_SIZE] = (&mut fft.real[..FFT_SIZE]).try_into().ok()?;
    let imag: &mut [f32; FFT_SIZE] = (&mut fft.imaginary[..FFT_SIZE]).try_into().ok()?;
    let hann: &[f32; FFT_SIZE] = (&fft.hann[..FFT_SIZE]).try_into().ok()?;
    let reverse: &[u16; FFT_SIZE] = (&fft.reverse[..FFT_SIZE]).try_into().ok()?;
    let twiddles = &fft.twiddles[..NUM_BINS];
    let small_twiddles = &fft.small_stage_twiddles[..super::SMALL_STAGE_TWIDDLES_LEN];

    let mut sum_mag = [0.0_f64; NUM_BINS];
    let mut sum_energy = [0.0_f64; NUM_BINS];

    for frame in 0..num_frames {
        let offset = frame * STEP;
        let window: &[f32; FFT_SIZE] = (&samples[offset..offset + FFT_SIZE]).try_into().ok()?;
        window_bitrev_radix4(window, hann, reverse, quarter_turn, real, imag);
        stage_8(real, imag, &small_twiddles[..4]);

        let mut tw_offset = 4usize;
        let mut width = 16usize;
        while width <= 512 {
            let half = width / 2;
            let stage_tw = &small_twiddles[tw_offset..tw_offset + half];
            tw_offset += half;
            butterfly_stage(real, imag, width, || stage_tw.iter());
            width *= 2;
        }
        butterfly_stage(real, imag, 1024, || twiddles.iter().step_by(4));
        butterfly_stage(real, imag, 2048, || twiddles.iter().step_by(2));

        if !accumulate_final_stage(real, imag, twiddles, &mut sum_mag, &mut sum_energy) {
            return None;
        }
    }

    let frames_f64 = num_frames as f64;
    let mut max_mag = 0.0_f64;
    for &mag in &sum_mag {
        let avg = mag / frames_f64;
        if avg > max_mag {
            max_mag = avg;
        }
    }
    if max_mag == 0.0 {
        return Some([0.0, 0.0, nyquist_hz, 0.0, VERDICT_SUSPECTED_FAKE]);
    }

    let max_db = 20.0 * max_mag.max(DB_FLOOR).log10();
    let threshold_db = max_db - MAX_DB_DROP;

    let mut highest_active_bin: Option<usize> = None;
    for (bin, &mag) in sum_mag.iter().enumerate() {
        let avg_db = 20.0 * (mag / frames_f64 + DB_FLOOR).log10();
        if avg_db > threshold_db {
            highest_active_bin = Some(bin);
        }
    }
    let cutoff_hz = highest_active_bin.map_or(0.0, |bin| ((bin as f64) * bin_hz).round());

    let mut total_energy = 0.0_f64;
    for &energy in &sum_energy {
        total_energy += energy;
    }
    if !total_energy.is_finite() {
        return None;
    }

    let rolloff_target = total_energy * ROLLOFF_ENERGY_FRACTION;
    let mut accum = 0.0_f64;
    let mut roll_off_bin = 0_usize;
    for (bin, &energy) in sum_energy.iter().enumerate() {
        accum += energy;
        if accum >= rolloff_target {
            roll_off_bin = bin;
            break;
        }
    }
    let roll_off_hz = ((roll_off_bin as f64) * bin_hz).round();

    // When `k15k >= NUM_BINS`, JS reads `undefined` from `sumEnergy` (`midE = NaN`), yielding `0`.
    let ratio = if k15k_f < NUM_BINS as f64 {
        let k1k = k1k_f as usize;
        let k15k = k15k_f as usize;
        let mut mid_e = 0.0_f64;
        for &energy in &sum_energy[k1k..=k15k] {
            mid_e += energy;
        }
        if mid_e > 0.0 {
            let k20_5k = k20_5k_f as usize;
            let k22k = (k22k_f as usize).min(NUM_BINS - 1);
            let mut high_e = 0.0_f64;
            if k20_5k <= k22k {
                for &energy in &sum_energy[k20_5k..=k22k] {
                    high_e += energy;
                }
            }
            high_e / mid_e
        } else {
            0.0
        }
    } else {
        0.0
    };

    if !ratio.is_finite() {
        return None;
    }

    let verdict_id = if cutoff_hz >= 20_200.0 || (roll_off_hz >= 19_500.0 && ratio > 1e-6) {
        VERDICT_TRUE_LOSSLESS
    } else if cutoff_hz < 16_200.0 {
        VERDICT_SUSPECTED_FAKE
    } else {
        VERDICT_UPSCALED_LOSSY
    };

    Some([cutoff_hz, roll_off_hz, nyquist_hz, ratio, verdict_id])
}
