//! JavaScript's numeric semantics, so Rust computes exactly what the
//! TypeScript volume pipeline computed: Math.min/max with their NaN and
//! signed-zero rules, V8's Math.hypot, and fdlibm's sin, cos and atan2, which
//! V8 uses. These match Node bit for bit (checked on millions of inputs) and
//! give the same answers on every platform, unlike the system math library.

// fdlibm's constants are kept exactly as published.
#![allow(clippy::excessive_precision, clippy::approx_constant)]

/// Math.max(a, b): NaN if either is NaN; +0 is larger than -0.
pub fn max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a == b {
        if a.is_sign_negative() {
            b
        } else {
            a
        }
    } else if a > b {
        a
    } else {
        b
    }
}

/// Math.min(a, b): NaN if either is NaN; -0 is smaller than +0.
pub fn min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a == b {
        if a.is_sign_negative() {
            a
        } else {
            b
        }
    } else if a < b {
        a
    } else {
        b
    }
}

/// THREE.MathUtils.clamp: Math.max(low, Math.min(high, value)).
pub fn clamp(value: f64, low: f64, high: f64) -> f64 {
    max(low, min(high, value))
}

/// V8's Math.hypot: normalize by the largest magnitude, then Kahan-sum.
pub fn hypot(values: &[f64]) -> f64 {
    let mut magnitudes = [0f64; 3];
    let (mut largest, mut nan) = (0f64, false);
    for (slot, &value) in magnitudes.iter_mut().zip(values) {
        if value.is_nan() {
            nan = true;
        } else {
            *slot = value.abs();
            if *slot > largest {
                largest = *slot;
            }
        }
    }
    if largest == f64::INFINITY {
        return f64::INFINITY;
    }
    if nan {
        return f64::NAN;
    }
    if largest == 0. {
        return 0.;
    }
    let (mut sum, mut compensation) = (0f64, 0f64);
    for &magnitude in &magnitudes[..values.len()] {
        let n = magnitude / largest;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * largest
}

fn high(x: f64) -> i32 {
    (x.to_bits() >> 32) as i32
}
fn low(x: f64) -> u32 {
    x.to_bits() as u32
}

fn kernel_sin(x: f64, y: f64, iy: i32) -> f64 {
    const S1: f64 = -1.66666666666666324348e-01;
    const S2: f64 = 8.33333333332248946124e-03;
    const S3: f64 = -1.98412698298579493134e-04;
    const S4: f64 = 2.75573137070700676789e-06;
    const S5: f64 = -2.50507602534068634195e-08;
    const S6: f64 = 1.58969099521155010221e-10;
    if high(x) & 0x7fffffff < 0x3e400000 && x as i32 == 0 {
        return x;
    }
    let z = x * x;
    let v = z * x;
    let r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
    if iy == 0 {
        x + v * (S1 + z * r)
    } else {
        x - ((z * (0.5 * y - v * r) - y) - v * S1)
    }
}

fn kernel_cos(x: f64, y: f64) -> f64 {
    const C1: f64 = 4.16666666666666019037e-02;
    const C2: f64 = -1.38888888888741095749e-03;
    const C3: f64 = 2.48015872894767294178e-05;
    const C4: f64 = -2.75573143513906633035e-07;
    const C5: f64 = 2.08757232129817482790e-09;
    const C6: f64 = -1.13596475577881948265e-11;
    let ix = high(x) & 0x7fffffff;
    if ix < 0x3e400000 && x as i32 == 0 {
        return 1.;
    }
    let z = x * x;
    let r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))));
    if ix < 0x3fd33333 {
        return 1. - (0.5 * z - (z * r - x * y));
    }
    let qx = if ix > 0x3fe90000 {
        0.28125
    } else {
        f64::from_bits(((ix - 0x00200000) as u64) << 32)
    };
    let hz = 0.5 * z - qx;
    let a = 1. - qx;
    a - (hz - (z * r - x * y))
}

/// x reduced by multiples of pi/2: (n, head, tail). Arguments up to about
/// 2^19 pi/2 use fdlibm's exact medium-size reduction; larger ones, which no
/// caller produces, fall back to the platform's own reduction.
fn rem_pio2(x: f64) -> (i32, f64, f64) {
    const INVPIO2: f64 = 6.36619772367581382433e-01;
    const PIO2_1: f64 = 1.57079632673412561417e+00;
    const PIO2_1T: f64 = 6.07710050650619224932e-11;
    const PIO2_2: f64 = 6.07710050630396597660e-11;
    const PIO2_2T: f64 = 2.02226624879595063154e-21;
    const PIO2_3: f64 = 2.02226624871116645580e-21;
    const PIO2_3T: f64 = 8.47842766036889956997e-32;
    let hx = high(x);
    let ix = hx & 0x7fffffff;
    if ix <= 0x3fe921fb {
        return (0, x, 0.);
    }
    if ix < 0x4002d97c {
        // |x| < 3pi/4: one quarter turn.
        let (sign, n) = if hx > 0 { (1., 1) } else { (-1., -1) };
        let mut z = x - sign * PIO2_1;
        if ix != 0x3ff921fb {
            let y0 = z - sign * PIO2_1T;
            return (n, y0, (z - y0) - sign * PIO2_1T);
        }
        z -= sign * PIO2_2;
        let y0 = z - sign * PIO2_2T;
        return (n, y0, (z - y0) - sign * PIO2_2T);
    }
    if ix > 0x413921fb {
        let n = (x / std::f64::consts::FRAC_PI_2).round();
        return (n as i64 as i32, x - n * std::f64::consts::FRAC_PI_2, 0.);
    }
    let t = x.abs();
    let n = (t * INVPIO2 + 0.5) as i32;
    let f = n as f64;
    let mut r = t - f * PIO2_1;
    let mut w = f * PIO2_1T;
    let j = ix >> 20;
    let mut y0 = r - w;
    // A second (and third) round only when cancellation lost precision;
    // fdlibm's table shortcut skips this check where it cannot trigger.
    if j - ((high(y0) >> 20) & 0x7ff) > 16 {
        let t = r;
        w = f * PIO2_2;
        r = t - w;
        w = f * PIO2_2T - ((t - r) - w);
        y0 = r - w;
        if j - ((high(y0) >> 20) & 0x7ff) > 49 {
            let t = r;
            w = f * PIO2_3;
            r = t - w;
            w = f * PIO2_3T - ((t - r) - w);
            y0 = r - w;
        }
    }
    let y1 = (r - y0) - w;
    if hx < 0 {
        (-n, -y0, -y1)
    } else {
        (n, y0, y1)
    }
}

pub fn sin(x: f64) -> f64 {
    if high(x) & 0x7fffffff <= 0x3fe921fb {
        return kernel_sin(x, 0., 0);
    }
    if !x.is_finite() {
        return f64::NAN; // sin and cos of an infinity or NaN
    }
    let (n, a, b) = rem_pio2(x);
    match n & 3 {
        0 => kernel_sin(a, b, 1),
        1 => kernel_cos(a, b),
        2 => -kernel_sin(a, b, 1),
        _ => -kernel_cos(a, b),
    }
}

pub fn cos(x: f64) -> f64 {
    if high(x) & 0x7fffffff <= 0x3fe921fb {
        return kernel_cos(x, 0.);
    }
    if !x.is_finite() {
        return f64::NAN; // sin and cos of an infinity or NaN
    }
    let (n, a, b) = rem_pio2(x);
    match n & 3 {
        0 => kernel_cos(a, b),
        1 => -kernel_sin(a, b, 1),
        2 => -kernel_cos(a, b),
        _ => kernel_sin(a, b, 1),
    }
}

fn atan(input: f64) -> f64 {
    const ATANHI: [f64; 4] = [
        4.63647609000806093515e-01,
        7.85398163397448278999e-01,
        9.82793723247329054082e-01,
        1.57079632679489655800e+00,
    ];
    const ATANLO: [f64; 4] = [
        2.26987774529616870924e-17,
        3.06161699786838301793e-17,
        1.39033110312309984516e-17,
        6.12323399573676603587e-17,
    ];
    const AT: [f64; 11] = [
        3.33333333333329318027e-01,
        -1.99999999998764832476e-01,
        1.42857142725034663711e-01,
        -1.11111104054623557880e-01,
        9.09088713343650656196e-02,
        -7.69187620504482999495e-02,
        6.66107313738753120669e-02,
        -5.83357013379057348645e-02,
        4.97687799461593236017e-02,
        -3.65315727442169155270e-02,
        1.62858201153657823623e-02,
    ];
    let hx = high(input);
    let ix = hx & 0x7fffffff;
    let mut x = input;
    if ix >= 0x44100000 {
        if x.is_nan() {
            return x + x;
        }
        return if hx > 0 {
            ATANHI[3] + ATANLO[3]
        } else {
            -ATANHI[3] - ATANLO[3]
        };
    }
    let id: usize;
    if ix < 0x3fdc0000 {
        if ix < 0x3e200000 && 1.0e300 + x > 1. {
            return x;
        }
        let z = x * x;
        let w = z * z;
        let s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
        let s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
        return x - x * (s1 + s2);
    }
    x = x.abs();
    if ix < 0x3ff30000 {
        if ix < 0x3fe60000 {
            id = 0;
            x = (2. * x - 1.) / (2. + x);
        } else {
            id = 1;
            x = (x - 1.) / (x + 1.);
        }
    } else if ix < 0x40038000 {
        id = 2;
        x = (x - 1.5) / (1. + 1.5 * x);
    } else {
        id = 3;
        x = -1. / x;
    }
    let z = x * x;
    let w = z * z;
    let s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
    let s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
    let z = ATANHI[id] - ((x * (s1 + s2) - ATANLO[id]) - x);
    if hx < 0 {
        -z
    } else {
        z
    }
}

pub fn atan2(y: f64, x: f64) -> f64 {
    const TINY: f64 = 1.0e-300;
    const PI_O_4: f64 = 7.8539816339744827900e-01;
    const PI_O_2: f64 = 1.5707963267948965580e+00;
    const PI: f64 = 3.1415926535897931160e+00;
    const PI_LO: f64 = 1.2246467991473531772e-16;
    let (hx, lx) = (high(x), low(x));
    let (hy, ly) = (high(y), low(y));
    let (ix, iy) = (hx & 0x7fffffff, hy & 0x7fffffff);
    if x.is_nan() || y.is_nan() {
        return x + y;
    }
    if hx == 0x3ff00000 && lx == 0 {
        return atan(y);
    }
    let m = ((hy >> 31) & 1) | ((hx >> 30) & 2);
    if (iy as u32 | ly) == 0 {
        return match m {
            0 | 1 => y,
            2 => PI + TINY,
            _ => -PI - TINY,
        };
    }
    if (ix as u32 | lx) == 0 {
        return if hy < 0 {
            -PI_O_2 - TINY
        } else {
            PI_O_2 + TINY
        };
    }
    if ix == 0x7ff00000 {
        if iy == 0x7ff00000 {
            return match m {
                0 => PI_O_4 + TINY,
                1 => -PI_O_4 - TINY,
                2 => 3. * PI_O_4 + TINY,
                _ => -3. * PI_O_4 - TINY,
            };
        }
        return match m {
            0 => 0.,
            1 => -0.,
            2 => PI + TINY,
            _ => -PI - TINY,
        };
    }
    if iy == 0x7ff00000 {
        return if hy < 0 {
            -PI_O_2 - TINY
        } else {
            PI_O_2 + TINY
        };
    }
    let k = (iy - ix) >> 20;
    let z = if k > 60 {
        PI_O_2 + 0.5 * PI_LO
    } else if hx < 0 && k < -60 {
        0.
    } else {
        atan((y / x).abs())
    };
    match m {
        0 => z,
        1 => -z,
        2 => PI - (z - PI_LO),
        _ => (z - PI_LO) - PI,
    }
}

fn words(high: i32, low: u32) -> f64 {
    f64::from_bits(((high as u32 as u64) << 32) | low as u64)
}
fn clear_low(x: f64) -> f64 {
    words(high(x), 0)
}

/// V8 `Math.pow` / `**` (its fdlibm e_pow.c port, src/base/ieee754.cc).
/// Neither `x*x*x` nor Rust's `powf` reproduces it for `x**3`.
#[allow(clippy::many_single_char_names)]
pub fn pow(x: f64, y: f64) -> f64 {
    const BP: [f64; 2] = [1.0, 1.5];
    const DP_H: [f64; 2] = [0.0, 5.84962487220764160156e-01];
    const DP_L: [f64; 2] = [0.0, 1.35003920212974897128e-08];
    const TWO53: f64 = 9007199254740992.0;
    const HUGE: f64 = 1.0e300;
    const TINY: f64 = 1.0e-300;
    const L1: f64 = 5.99999999999994648725e-01;
    const L2: f64 = 4.28571428578550184252e-01;
    const L3: f64 = 3.33333329818377432918e-01;
    const L4: f64 = 2.72728123808534006489e-01;
    const L5: f64 = 2.30660745775561754067e-01;
    const L6: f64 = 2.06975017800338417784e-01;
    const P1: f64 = 1.66666666666666019037e-01;
    const P2: f64 = -2.77777777770155933842e-03;
    const P3: f64 = 6.61375632143793436117e-05;
    const P4: f64 = -1.65339022054652515390e-06;
    const P5: f64 = 4.13813679705723846039e-08;
    const LG2: f64 = 6.93147180559945286227e-01;
    const LG2_H: f64 = 6.93147182464599609375e-01;
    const LG2_L: f64 = -1.90465429995776804525e-09;
    const OVT: f64 = 8.0085662595372944372e-17;
    const CP: f64 = 9.61796693925975554329e-01;
    const CP_H: f64 = 9.61796700954437255859e-01;
    const CP_L: f64 = -7.02846165095275826516e-09;
    const IVLN2: f64 = 1.44269504088896338700e+00;
    const IVLN2_H: f64 = 1.44269502162933349609e+00;
    const IVLN2_L: f64 = 1.92596299112661746887e-08;

    // V8 answers these before fdlibm.
    if y.is_nan() || (y.is_infinite() && (x == 1. || x == -1.)) {
        return f64::NAN;
    }
    let (hx, lx, hy, ly) = (high(x), low(x), high(y), low(y));
    let (mut ix, iy) = (hx & 0x7fffffff, hy & 0x7fffffff);
    if (iy as u32 | ly) == 0 {
        return 1.;
    }
    if ix > 0x7ff00000
        || (ix == 0x7ff00000 && lx != 0)
        || iy > 0x7ff00000
        || (iy == 0x7ff00000 && ly != 0)
    {
        return x + y;
    }
    // 0: y is not an integer, 1: odd integer, 2: even integer.
    let mut yisint = 0;
    if hx < 0 {
        if iy >= 0x43400000 {
            yisint = 2;
        } else if iy >= 0x3ff00000 {
            let k = (iy >> 20) - 0x3ff;
            if k > 20 {
                let j = ly >> (52 - k);
                if (j << (52 - k)) == ly {
                    yisint = 2 - (j & 1) as i32;
                }
            } else if ly == 0 {
                let j = iy >> (20 - k);
                if (j << (20 - k)) == iy {
                    yisint = 2 - (j & 1);
                }
            }
        }
    }
    if ly == 0 {
        if iy == 0x7ff00000 {
            return if ((ix - 0x3ff00000) as u32 | lx) == 0 {
                f64::NAN // inf ** ±1
            } else if ix >= 0x3ff00000 {
                if hy >= 0 {
                    y
                } else {
                    0.
                }
            } else if hy < 0 {
                -y
            } else {
                0.
            };
        }
        if iy == 0x3ff00000 {
            return if hy < 0 { 1. / x } else { x };
        }
        if hy == 0x40000000 {
            return x * x;
        }
        if hy == 0x3fe00000 && hx >= 0 {
            return x.sqrt();
        }
    }
    let mut ax = x.abs();
    if lx == 0 && (ix == 0x7ff00000 || ix == 0 || ix == 0x3ff00000) {
        let mut z = ax;
        if hy < 0 {
            z = 1. / z;
        }
        if hx < 0 {
            if ((ix - 0x3ff00000) | yisint) == 0 {
                z = f64::NAN;
            } else if yisint == 1 {
                z = -z;
            }
        }
        return z;
    }
    let mut n = ((hx as u32) >> 31) as i32 ^ 1;
    if (n | yisint) == 0 {
        return f64::NAN;
    }
    let s = if (n | (yisint - 1)) == 0 { -1. } else { 1. };
    let (t1, t2);
    if iy > 0x41e00000 {
        if iy > 0x43f00000 {
            if ix <= 0x3fefffff {
                return if hy < 0 { HUGE * HUGE } else { TINY * TINY };
            }
            if ix >= 0x3ff00000 {
                return if hy > 0 { HUGE * HUGE } else { TINY * TINY };
            }
        }
        if ix < 0x3fefffff {
            return if hy < 0 {
                s * HUGE * HUGE
            } else {
                s * TINY * TINY
            };
        }
        if ix > 0x3ff00000 {
            return if hy > 0 {
                s * HUGE * HUGE
            } else {
                s * TINY * TINY
            };
        }
        let t = ax - 1.;
        let w = (t * t) * (0.5 - t * (0.3333333333333333333333 - t * 0.25));
        let u = IVLN2_H * t;
        let v = t * IVLN2_L - w * IVLN2;
        t1 = clear_low(u + v);
        t2 = v - (t1 - u);
    } else {
        n = 0;
        if ix < 0x00100000 {
            ax *= TWO53;
            n -= 53;
            ix = high(ax);
        }
        n += (ix >> 20) - 0x3ff;
        let j = ix & 0x000fffff;
        ix = j | 0x3ff00000;
        let k = if j <= 0x3988E {
            0
        } else if j < 0xBB67A {
            1
        } else {
            n += 1;
            ix -= 0x00100000;
            0
        };
        ax = words(ix, low(ax));
        let u = ax - BP[k];
        let v = 1. / (ax + BP[k]);
        let ss = u * v;
        let s_h = clear_low(ss);
        let t_h = words(
            ((ix >> 1) | 0x20000000) + 0x00080000 + ((k as i32) << 18),
            0,
        );
        let t_l = ax - (t_h - BP[k]);
        let s_l = v * ((u - s_h * t_h) - s_h * t_l);
        let mut s2 = ss * ss;
        let mut r = s2 * s2 * (L1 + s2 * (L2 + s2 * (L3 + s2 * (L4 + s2 * (L5 + s2 * L6)))));
        r += s_l * (s_h + ss);
        s2 = s_h * s_h;
        let t_h = clear_low(3.0 + s2 + r);
        let t_l = r - ((t_h - 3.0) - s2);
        let u = s_h * t_h;
        let v = s_l * t_h + t_l * ss;
        let p_h = clear_low(u + v);
        let p_l = v - (p_h - u);
        let z_h = CP_H * p_h;
        let z_l = CP_L * p_h + p_l * CP + DP_L[k];
        let t = n as f64;
        t1 = clear_low(((z_h + z_l) + DP_H[k]) + t);
        t2 = z_l - (((t1 - t) - DP_H[k]) - z_h);
    }
    let y1 = clear_low(y);
    let p_l = (y - y1) * t1 + y * t2;
    let mut p_h = y1 * t1;
    let z = p_l + p_h;
    let (j, i) = (high(z), low(z));
    if j >= 0x40900000 {
        if ((j - 0x40900000) as u32 | i) != 0 || p_l + OVT > z - p_h {
            return s * HUGE * HUGE;
        }
    } else if (j & 0x7fffffff) >= 0x4090cc00
        && (((j as u32).wrapping_sub(0xc090cc00) | i) != 0 || p_l <= z - p_h)
    {
        return s * TINY * TINY;
    }
    let i = j & 0x7fffffff;
    let mut k = (i >> 20) - 0x3ff;
    let mut n = 0;
    if i > 0x3fe00000 {
        n = j + (0x00100000 >> (k + 1));
        k = ((n & 0x7fffffff) >> 20) - 0x3ff;
        let t = words(n & !(0x000fffff >> k), 0);
        n = ((n & 0x000fffff) | 0x00100000) >> (20 - k);
        if j < 0 {
            n = -n;
        }
        p_h -= t;
    }
    let t = clear_low(p_l + p_h);
    let u = t * LG2_H;
    let v = (p_l - (t - p_h)) * LG2 + t * LG2_L;
    let mut z = u + v;
    let w = v - (z - u);
    let t = z * z;
    let t1 = z - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
    // V8's grouping; fdlibm has `(z * t1) / (t1 - 2.) - (w + z * w)`.
    let r = (z * t1) / ((t1 - 2.) - (w + z * w));
    z = 1. - (r - z);
    let j = high(z).wrapping_add(n << 20);
    z = if (j >> 20) <= 0 {
        scalbn(z, n)
    } else {
        words(j, low(z))
    };
    s * z
}

fn scalbn(x: f64, n: i32) -> f64 {
    // Exact for the reachable range: split so each factor is representable.
    let mut y = x;
    let mut n = n;
    while n > 1023 {
        y *= f64::from_bits(0x7fe0000000000000);
        n -= 1023;
    }
    while n < -1022 {
        y *= f64::from_bits(0x0010000000000000) * 9007199254740992.0;
        n += 1022 - 53;
    }
    y * f64::from_bits(((0x3ff + n) as u64) << 52)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn javascript_min_max_rules() {
        assert!(max(-0., 0.).is_sign_positive() && max(0., -0.).is_sign_positive());
        assert!(min(-0., 0.).is_sign_negative() && min(0., -0.).is_sign_negative());
        assert!(max(1., f64::NAN).is_nan() && min(f64::NAN, 1.).is_nan());
        assert_eq!(clamp(2., 0., 1.), 1.);
    }

    #[test]
    fn hypot_and_trig_agree_with_the_platform_closely() {
        assert_eq!(hypot(&[3., 4.]), 5.);
        assert_eq!(hypot(&[0., -0.]), 0.);
        assert!(hypot(&[f64::NAN, f64::INFINITY]).is_infinite());
        let mut x = -7.0f64;
        while x < 7. {
            for (ours, platform) in [
                (sin(x), x.sin()),
                (cos(x), x.cos()),
                (atan2(x, 0.37), x.atan2(0.37)),
                (atan2(-1.3, x), (-1.3f64).atan2(x)),
            ] {
                assert!(
                    (ours - platform).abs() <= 2. * f64::EPSILON * platform.abs().max(1e-300),
                    "{x}: {ours} vs {platform}"
                );
            }
            x += 0.0137;
        }
        assert!(atan2(0., -0.) == std::f64::consts::PI && atan2(-0., 0.).is_sign_negative());
    }

    #[test]
    fn pow_matches_v8_where_fdlibm_and_multiplication_do_not() {
        // Values printed by V8 (Node 22) for `x ** 3`.
        assert_eq!(pow(14484.881956118208, 3.), 3039099232519.662);
        assert_eq!(pow(27.48088773888466, 3.), 20753.544186091585);
        assert_eq!(pow(2., -149.), f64::from_bits(874 << 52));
        assert!(pow(1., f64::INFINITY).is_nan() && pow(-8., 0.5).is_nan());
        assert_eq!(pow(-2., 3.), -8.);
        assert_eq!(pow(0., -1.), f64::INFINITY);
    }
}
