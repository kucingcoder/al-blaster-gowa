use chrono::{DateTime, Duration, NaiveTime, TimeZone, Utc};
use chrono_tz::Tz;
use rand::Rng;
use std::collections::HashMap;

/// Parse an IANA timezone string, falling back to `Asia/Jakarta` then `UTC`.
pub fn parse_timezone(tz_name: &str) -> Tz {
    tz_name
        .trim()
        .parse::<Tz>()
        .unwrap_or(chrono_tz::Asia::Jakarta)
}

/// Today's calendar date string (`YYYY-MM-DD`) in the configured timezone.
pub fn current_date_in_tz(tz_name: &str, now: DateTime<Utc>) -> String {
    let tz = parse_timezone(tz_name);
    now.with_timezone(&tz).format("%Y-%m-%d").to_string()
}

/// Normalize phone numbers or preserve WhatsApp JIDs (`@g.us`, `status@broadcast`, `@newsletter`).
///
/// Examples with `default_country_code = "62"`:
/// - `"0812-3456-7890"` -> `"6281234567890"`
/// - `"+62 812 3456 7890"` -> `"6281234567890"`
/// - `"6281234567890@s.whatsapp.net"` -> `"6281234567890"`
/// - `"120363024512399999@g.us"` -> `"120363024512399999@g.us"`
pub fn normalize_recipient(raw: &str, default_country_code: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Recipient phone number cannot be empty".to_string());
    }

    if trimmed.eq_ignore_ascii_case("status@broadcast") {
        return Ok("status@broadcast".to_string());
    }

    if let Some((user, domain)) = trimmed.split_once('@') {
        let domain_lower = domain.trim().to_ascii_lowercase();
        if matches!(
            domain_lower.as_str(),
            "g.us" | "newsletter" | "broadcast" | "lid"
        ) {
            let clean_user = user.trim();
            if clean_user.is_empty() {
                return Err(format!("Invalid JID: {trimmed}"));
            }
            return Ok(format!("{clean_user}@{domain_lower}"));
        }

        if domain_lower == "s.whatsapp.net" || domain_lower == "c.us" {
            return normalize_digits(user, default_country_code);
        }

        return Err(format!("Unknown JID domain: {domain}"));
    }

    normalize_digits(trimmed, default_country_code)
}

fn normalize_digits(input: &str, default_country_code: &str) -> Result<String, String> {
    let digits: String = input.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() < 7 || digits.len() > 16 {
        return Err(format!("Invalid phone number format: '{input}'"));
    }

    let cc: String = default_country_code
        .chars()
        .filter(|c| c.is_ascii_digit())
        .collect();

    if let Some(rest) = digits.strip_prefix('0') {
        if !cc.is_empty() {
            return Ok(format!("{cc}{rest}"));
        }
    }

    Ok(digits)
}

/// Render a message template containing:
/// - Double-brace variables: `{{name}}` (replaced with variable value or empty string)
/// - Nested spintax: `{Hello|Hi|Good {morning|afternoon}}` (picks a random option)
/// - Single-brace variables when no `|` is present and key exists in `variables`: `{name}`
pub fn render_message<R: Rng + ?Sized>(
    template: &str,
    variables: &HashMap<String, String>,
    rng: &mut R,
) -> String {
    let (spun, _) = parse_text(template, 0, false, variables, rng);
    replace_double_brace_vars(&spun, variables)
}

fn replace_double_brace_vars(input: &str, variables: &HashMap<String, String>) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;

    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after_open = &rest[start + 2..];
        if let Some(end) = after_open.find("}}") {
            let key = after_open[..end].trim();
            if let Some(val) = variables.get(key) {
                out.push_str(val);
            }
            rest = &after_open[end + 2..];
        } else {
            out.push_str("{{");
            rest = after_open;
        }
    }

    out.push_str(rest);
    out
}

fn parse_text<R: Rng + ?Sized>(
    src: &str,
    mut idx: usize,
    inside_group: bool,
    variables: &HashMap<String, String>,
    rng: &mut R,
) -> (String, usize) {
    let bytes = src.as_bytes();
    let mut options: Vec<String> = Vec::new();
    let mut current = String::new();

    while idx < bytes.len() {
        if idx + 1 < bytes.len() && bytes[idx] == b'{' && bytes[idx + 1] == b'{' {
            if let Some(rel_end) = src[idx + 2..].find("}}") {
                let end_idx = idx + 2 + rel_end + 2;
                current.push_str(&src[idx..end_idx]);
                idx = end_idx;
                continue;
            }
        }

        if inside_group && bytes[idx] == b'|' {
            options.push(std::mem::take(&mut current));
            idx += 1;
            continue;
        }

        if inside_group && bytes[idx] == b'}' {
            options.push(current);
            if options.len() == 1 {
                let single = &options[0];
                let trimmed = single.trim();
                let resolved = if let Some(val) = variables.get(trimmed) {
                    val.clone()
                } else {
                    format!("{{{single}}}")
                };
                return (resolved, idx + 1);
            }
            let pick = rng.gen_range(0..options.len());
            return (options.swap_remove(pick), idx + 1);
        }

        if bytes[idx] == b'{' {
            let (inner, next_idx) = parse_text(src, idx + 1, true, variables, rng);
            if next_idx > idx + 1 && src.as_bytes().get(next_idx - 1) == Some(&b'}') {
                current.push_str(&inner);
                idx = next_idx;
                continue;
            }
            // Unclosed brace fallback: emit literally
            current.push('{');
            idx += 1;
            continue;
        }

        let ch = src[idx..].chars().next().expect("valid utf8 boundary");
        current.push(ch);
        idx += ch.len_utf8();
    }

    // Reached EOF while inside an unclosed group: reconstruct raw tokens cleanly
    if inside_group {
        options.push(current);
        return (options.join("|"), idx);
    }

    (current, idx)
}

/// Compute human-like randomized delay in milliseconds.
/// Averages two uniform samples (triangular distribution) so delays cluster naturally
/// while covering `[min_ms, max_ms]`, plus subtle message-length variance up to +1500ms.
pub fn compute_send_delay_ms<R: Rng + ?Sized>(
    min_ms: i64,
    max_ms: i64,
    message_len: usize,
    rng: &mut R,
) -> u64 {
    let low = min_ms.max(500);
    let high = max_ms.max(low);

    let base = if low == high {
        low
    } else {
        let a = rng.gen_range(low..=high);
        let b = rng.gen_range(low..=high);
        (a + b) / 2
    };

    let len_bonus = ((message_len as i64) * 6).min(1500);
    (base + len_bonus).max(500) as u64
}

/// Compute randomized batch cooldown in seconds.
pub fn compute_batch_cooldown_sec<R: Rng + ?Sized>(
    min_sec: i64,
    max_sec: i64,
    rng: &mut R,
) -> i64 {
    let low = min_sec.max(10);
    let high = max_sec.max(low);
    if low == high {
        low
    } else {
        rng.gen_range(low..=high)
    }
}

/// Active-hours check result with next window opening timestamp if currently closed.
#[derive(Debug, Clone)]
pub struct ActiveHoursStatus {
    pub is_open: bool,
    pub next_open_at: Option<DateTime<Utc>>,
}

/// Check whether `now` falls within `[start_hhmm, end_hhmm)` in `tz_name`.
/// Supports both daytime (`08:00`..`21:00`) and overnight (`22:00`..`06:00`) windows.
pub fn check_active_hours(
    enabled: bool,
    start_hhmm: &str,
    end_hhmm: &str,
    tz_name: &str,
    now: DateTime<Utc>,
) -> ActiveHoursStatus {
    if !enabled {
        return ActiveHoursStatus {
            is_open: true,
            next_open_at: None,
        };
    }

    let start = NaiveTime::parse_from_str(start_hhmm.trim(), "%H:%M")
        .unwrap_or_else(|_| NaiveTime::from_hms_opt(8, 0, 0).expect("valid time"));
    let end = NaiveTime::parse_from_str(end_hhmm.trim(), "%H:%M")
        .unwrap_or_else(|_| NaiveTime::from_hms_opt(21, 0, 0).expect("valid time"));

    if start == end {
        return ActiveHoursStatus {
            is_open: true,
            next_open_at: None,
        };
    }

    let tz = parse_timezone(tz_name);
    let local_now = now.with_timezone(&tz);
    let local_time = local_now.time();

    let is_open = if start < end {
        local_time >= start && local_time < end
    } else {
        local_time >= start || local_time < end
    };

    if is_open {
        return ActiveHoursStatus {
            is_open: true,
            next_open_at: None,
        };
    }

    let target_date = if start < end && local_time >= end {
        local_now.date_naive() + Duration::days(1)
    } else {
        local_now.date_naive()
    };

    let naive_dt = target_date.and_time(start);
    let next_local = tz
        .from_local_datetime(&naive_dt)
        .earliest()
        .or_else(|| tz.from_local_datetime(&naive_dt).latest())
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or_else(|| now + Duration::minutes(15));

    ActiveHoursStatus {
        is_open: false,
        next_open_at: Some(next_local),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::SeedableRng;
    use rand::rngs::StdRng;

    #[test]
    fn normalizes_indonesian_and_international_numbers() {
        assert_eq!(
            normalize_recipient("0812-3456-7890", "62").unwrap(),
            "6281234567890"
        );
        assert_eq!(
            normalize_recipient("+62 812 3456 7890", "62").unwrap(),
            "6281234567890"
        );
        assert_eq!(
            normalize_recipient("6289685028129@s.whatsapp.net", "62").unwrap(),
            "6289685028129"
        );
        assert_eq!(
            normalize_recipient("120363024512399999@g.us", "62").unwrap(),
            "120363024512399999@g.us"
        );
        assert!(normalize_recipient("1234", "62").is_err());
    }

    #[test]
    fn renders_nested_spintax_and_variables() {
        let mut rng = StdRng::seed_from_u64(42);
        let mut vars = HashMap::new();
        vars.insert("name".to_string(), "Alice".to_string());
        vars.insert("code".to_string(), "9981".to_string());

        let tpl = "{Hello|Hi {Friend|Buddy}} {{name}}, your verification code is {code}.";
        let out = render_message(tpl, &vars, &mut rng);

        assert!(out.contains("Alice"));
        assert!(out.contains("9981"));
        assert!(!out.contains('|'));
        assert!(!out.contains("{{"));
    }

    #[test]
    fn active_hours_handles_daytime_and_overnight_windows() {
        // 2026-11-29 03:00 UTC == 10:00 WIB (Asia/Jakarta)
        let morning_wib = DateTime::parse_from_rfc3339("2026-11-29T03:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let status_open =
            check_active_hours(true, "08:00", "21:00", "Asia/Jakarta", morning_wib);
        assert!(status_open.is_open);

        // 2026-11-29 15:00 UTC == 22:00 WIB (Asia/Jakarta)
        let night_wib = DateTime::parse_from_rfc3339("2026-11-29T15:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let status_closed =
            check_active_hours(true, "08:00", "21:00", "Asia/Jakarta", night_wib);
        assert!(!status_closed.is_open);
        assert!(status_closed.next_open_at.unwrap() > night_wib);

        let overnight =
            check_active_hours(true, "21:00", "06:00", "Asia/Jakarta", night_wib);
        assert!(overnight.is_open);
    }

    #[test]
    fn compute_delay_stays_within_bounds() {
        let mut rng = StdRng::seed_from_u64(7);
        for _ in 0..50 {
            let d = compute_send_delay_ms(3000, 9000, 100, &mut rng);
            assert!((3600..=9600).contains(&d));
        }
    }
}
