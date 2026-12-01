mod acoustic;

use std::{cell::RefCell, f64::consts::PI};

const MAX_ACOUSTIC_SAMPLES: usize = 4_194_304;
const SMALL_STAGE_TWIDDLES_LEN: usize = 508; // Sum of half = 4 + 8 + 16 + 32 + 64 + 128 + 256 for width 8..=512

pub(crate) struct Fft {
    pub(crate) real: Vec<f32>,
    pub(crate) imaginary: Vec<f32>,
    pub(crate) hann: Vec<f32>,
    pub(crate) reverse: Vec<u16>,
    pub(crate) twiddles: Vec<(f64, f64)>,
    pub(crate) small_stage_twiddles: Vec<(f64, f64)>,
}

impl Fft {
    fn new(size: usize) -> Self {
        let bits = size.trailing_zeros();
        let reverse = (0..size)
            .map(|index| (index.reverse_bits() >> (usize::BITS - bits)) as u16)
            .collect();
        let twiddles: Vec<(f64, f64)> = (0..size / 2)
            .map(|index| {
                let angle = -2.0 * PI * index as f64 / size as f64;
                let (sine, cosine) = angle.sin_cos();
                (cosine, sine)
            })
            .collect();
        let hann = (0..size)
            .map(|index| {
                let angle = 2.0 * PI * index as f64 / (size - 1) as f64;
                (0.5 * (1.0 - angle.cos())) as f32
            })
            .collect();
        let mut small_stage_twiddles = Vec::new();
        if size == acoustic::FFT_SIZE {
            small_stage_twiddles.reserve_exact(SMALL_STAGE_TWIDDLES_LEN);
            let mut width = 8;
            while width <= 512 {
                let half = width / 2;
                let stride = size / width;
                for offset in 0..half {
                    small_stage_twiddles.push(twiddles[offset * stride]);
                }
                width *= 2;
            }
        }
        Self {
            real: vec![0.0; size],
            imaginary: vec![0.0; size],
            hann,
            reverse,
            twiddles,
            small_stage_twiddles,
        }
    }

    fn transform(&mut self) {
        self.imaginary.fill(0.0);
        for (index, &reversed) in self.reverse.iter().enumerate() {
            let reversed = usize::from(reversed);
            if index < reversed {
                self.real.swap(index, reversed);
            }
        }

        let size = self.real.len();
        let mut width = 2;
        while width <= size {
            let half = width / 2;
            let stride = size / width;
            for (real, imaginary) in self
                .real
                .chunks_exact_mut(width)
                .zip(self.imaginary.chunks_exact_mut(width))
            {
                let (real_left, real_right) = real.split_at_mut(half);
                let (imaginary_left, imaginary_right) = imaginary.split_at_mut(half);
                for offset in 0..half {
                    let (cosine, sine) = self.twiddles[offset * stride];
                    let left_real = f64::from(real_left[offset]);
                    let left_imaginary = f64::from(imaginary_left[offset]);
                    let right_real = f64::from(real_right[offset]);
                    let right_imaginary = f64::from(imaginary_right[offset]);
                    let real = right_real * cosine - right_imaginary * sine;
                    let imaginary = right_real * sine + right_imaginary * cosine;
                    real_left[offset] = (left_real + real) as f32;
                    imaginary_left[offset] = (left_imaginary + imaginary) as f32;
                    real_right[offset] = (left_real - real) as f32;
                    imaginary_right[offset] = (left_imaginary - imaginary) as f32;
                }
            }
            width *= 2;
        }
    }
}

struct AcousticAudit {
    samples: Vec<f32>,
    fft: Option<Fft>,
    result: [f64; 5],
}

thread_local! {
    static FFT: RefCell<Option<Fft>> = const { RefCell::new(None) };
    static ACOUSTIC_AUDIT: RefCell<AcousticAudit> = const { RefCell::new(AcousticAudit {
        samples: Vec::new(),
        fft: None,
        result: [0.0; 5],
    }) };
}

// The host owns no allocations. Pointer offsets stay valid until the next prepare call,
// but any allocating call may grow WebAssembly memory and detach existing JS TypedArray views;
// JS callers must recreate views from the current memory.buffer after each call.
#[unsafe(no_mangle)]
pub extern "C" fn prepare(size: usize) -> *const f32 {
    if !matches!(size, 512 | 1024 | 4096) {
        return std::ptr::null();
    }
    FFT.with(|slot| {
        let mut current = slot.borrow_mut();
        if current.as_ref().is_none_or(|fft| fft.real.len() != size) {
            *current = Some(Fft::new(size));
        }
        current.as_ref().unwrap().real.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn imaginary() -> *const f32 {
    FFT.with(|slot| {
        slot.borrow()
            .as_ref()
            .map_or(std::ptr::null(), |fft| fft.imaginary.as_ptr())
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn hann_window() -> *const f32 {
    FFT.with(|slot| {
        slot.borrow()
            .as_ref()
            .map_or(std::ptr::null(), |fft| fft.hann.as_ptr())
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn transform() {
    FFT.with(|slot| {
        if let Some(fft) = slot.borrow_mut().as_mut() {
            fft.transform();
        }
    });
}

/// Returns a writable buffer for `length` mono PCM samples on the calling thread.
/// The caller fills it before auditing and stops using it at the next prepare call.
/// Allocation may grow WebAssembly memory and detach previously created JS TypedArray views.
#[unsafe(no_mangle)]
pub extern "C" fn prepare_acoustic_samples(length: usize) -> *mut f32 {
    ACOUSTIC_AUDIT.with(|slot| {
        let mut state = slot.borrow_mut();
        let samples = &mut state.samples;
        samples.clear();
        if !(1..=MAX_ACOUSTIC_SAMPLES).contains(&length)
            || samples.try_reserve_exact(length).is_err()
        {
            return std::ptr::null_mut();
        }

        samples.resize(length, 0.0);
        samples.as_mut_ptr()
    })
}

/// Returns five f64 values in ABI order, valid until the next acoustic ABI call.
/// First invocation may allocate the internal 4096-point FFT and grow WebAssembly memory.
#[unsafe(no_mangle)]
pub extern "C" fn audit_acoustic(sample_rate: f64) -> *const f64 {
    if !sample_rate.is_finite() || sample_rate <= 0.0 {
        return std::ptr::null();
    }

    ACOUSTIC_AUDIT.with(|slot| {
        let mut state = slot.borrow_mut();
        let AcousticAudit {
            samples,
            fft,
            result,
        } = &mut *state;
        if samples.is_empty() {
            return std::ptr::null();
        }

        let fft = fft.get_or_insert_with(|| Fft::new(acoustic::FFT_SIZE));
        let Some(report) = acoustic::analyze(samples, sample_rate, fft) else {
            return std::ptr::null();
        };
        *result = report;
        result.as_ptr()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fft_impulse_has_a_flat_spectrum_at_each_supported_size() {
        assert!(prepare(2048).is_null());
        for size in [512, 1024, 4096] {
            FFT.with(|slot| {
                assert_eq!(prepare(size), slot.borrow().as_ref().unwrap().real.as_ptr());
                let mut state = slot.borrow_mut();
                let fft = state.as_mut().unwrap();
                fft.real.fill(0.0);
                fft.real[0] = 1.0;
            });
            transform();
            FFT.with(|slot| {
                let state = slot.borrow();
                let fft = state.as_ref().unwrap();
                assert!(fft.real.iter().all(|&bin| bin == 1.0));
                assert!(fft.imaginary.iter().all(|&bin| bin == 0.0));
            });
        }
    }

    #[test]
    fn acoustic_audit_respects_frame_boundary_and_recovers_after_invalid_pcm() {
        let length = acoustic::FFT_SIZE + acoustic::FFT_SIZE / 2;
        let rate = 48_000.0;
        assert!(!prepare_acoustic_samples(length - 1).is_null());
        assert!(!audit_acoustic(rate).is_null());
        ACOUSTIC_AUDIT.with(|slot| {
            assert_eq!(slot.borrow().result, [0.0, 0.0, rate / 2.0, 0.0, 0.0]);
        });

        assert!(!prepare_acoustic_samples(length).is_null());
        ACOUSTIC_AUDIT.with(|slot| {
            for (index, sample) in slot.borrow_mut().samples.iter_mut().enumerate() {
                *sample = (2.0 * PI * 1000.0 * index as f64 / rate).sin() as f32;
            }
        });
        assert!(!audit_acoustic(rate).is_null());
        ACOUSTIC_AUDIT.with(|slot| {
            let mut state = slot.borrow_mut();
            assert!((950.0..=1050.0).contains(&state.result[1]));
            state.samples[0] = f32::NAN;
        });

        assert!(audit_acoustic(rate).is_null());
        assert!(audit_acoustic(0.0).is_null());
        assert!(!prepare_acoustic_samples(length).is_null());
        assert!(!audit_acoustic(rate).is_null());
        ACOUSTIC_AUDIT.with(|slot| {
            assert_eq!(slot.borrow().result, [0.0, 0.0, rate / 2.0, 0.0, 0.0]);
        });
        assert!(prepare_acoustic_samples(MAX_ACOUSTIC_SAMPLES + 1).is_null());
        assert!(audit_acoustic(rate).is_null());
    }
}
