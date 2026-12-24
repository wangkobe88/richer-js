//! ECMAScript `Number::toString(10)` — shortest round-trip digits via `zmij`
//! (Schubfach/yy), re-formatted with ES exponent thresholds.

/// Parse zmij output into `(shortest_digits, decimal_exponent)` where
/// `value = 0.digits × 10^(dec_exp + 1)` i.e. first digit has place `10^dec_exp`.
pub(crate) fn parse_decimal(s: &str) -> (String, i32) {
    let mut t = s;
    if let Some(rest) = t.strip_prefix('-') {
        t = rest;
    }
    let (mant, exp) = match t.find(['e', 'E']) {
        Some(i) => {
            let e = t[i + 1..].parse::<i32>().unwrap_or(0);
            (&t[..i], e)
        }
        None => (t, 0),
    };
    let (int_part, frac_part) = match mant.find('.') {
        Some(i) => (&mant[..i], &mant[i + 1..]),
        None => (mant, ""),
    };
    let combined = format!("{}{}", int_part, frac_part);
    let bytes = combined.as_bytes();
    let first = match bytes.iter().position(|&b| b != b'0') {
        Some(i) => i,
        None => return ("0".to_string(), 0),
    };
    let raw = int_part.len() as i32 - first as i32 - 1;
    let dec_exp = raw + exp;
    let mut digits = combined[first..].to_string();
    while digits.ends_with('0') {
        digits.pop();
    }
    if digits.is_empty() {
        digits.push('0');
    }
    (digits, dec_exp)
}

/// Shortest decimal digits of a positive finite double (`hours` no sign).
pub(crate) fn shortest_digits(abs_x: f64) -> (String, i32) {
    let mut buf = zmij::Buffer::new();
    let s = buf.format_finite(abs_x);
    parse_decimal(s)
}

pub fn number_to_string(x: f64) -> String {
    if x.is_nan() {
        return "NaN".to_string();
    }
    if x == f64::INFINITY {
        return "Infinity".to_string();
    }
    if x == f64::NEG_INFINITY {
        return "-Infinity".to_string();
    }
    if x == 0.0 {
        return "0".to_string();
    }
    let neg = x < 0.0;
    let (digits, dec_exp) = shortest_digits(x.abs());
    let k = digits.len() as i32;
    let n = dec_exp + 1;
    let mut out = String::new();
    if k <= n && n <= 21 {
        out.push_str(&digits);
        for _ in 0..(n - k) {
            out.push('0');
        }
    } else if 0 < n && n <= 21 {
        let n_usize = n as usize;
        out.push_str(&digits[..n_usize]);
        out.push('.');
        out.push_str(&digits[n_usize..]);
    } else if -6 < n && n <= 0 {
        out.push_str("0.");
        for _ in 0..(-n) {
            out.push('0');
        }
        out.push_str(&digits);
    } else {
        if k == 1 {
            out.push_str(&digits);
        } else {
            out.push_str(&digits[..1]);
            out.push('.');
            out.push_str(&digits[1..]);
        }
        out.push('e');
        let e = n - 1;
        if e >= 0 {
            out.push('+');
        }
        out.push_str(&e.to_string());
    }
    if neg {
        format!("-{}", out)
    } else {
        out
    }
}
