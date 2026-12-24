//! V8 `Array.prototype.sort` (TimSort) port for non-transitive / NaN comparators.
//!
//! Adapted from `richer-strategy::strategy::priority` (literal translation of
//! `third_party/v8/builtins/array-sort.tq`). Used where JS sort comparators
//! (`(a,b)=>a-b`, `(a,b)=>b.x-a.x`) can see strings/NaN and produce orderings
//! that differ from Rust's stable merge sort.

use std::cmp::Ordering;

const K_MIN_GALLOP_WINS: usize = 7;

#[derive(Debug, Clone, Copy)]
struct Run {
    base: usize,
    len: usize,
}

struct Sorter<F: Fn(usize, usize) -> Ordering> {
    cmp: F,
    work: Vec<usize>,
    temp: Vec<usize>,
    runs: Vec<Run>,
    /// Persistent `SortState.minGallop` (initial 7, carried across merges).
    min_gallop: usize,
}

impl<F: Fn(usize, usize) -> Ordering> Sorter<F> {
    fn new(n: usize, cmp: F) -> Self {
        Self {
            cmp,
            work: (0..n).collect(),
            temp: Vec::new(),
            runs: Vec::new(),
            min_gallop: K_MIN_GALLOP_WINS,
        }
    }

    fn cmp(&self, a: usize, b: usize) -> Ordering {
        (self.cmp)(a, b)
    }

    fn count_and_make_run(&mut self, low_arg: usize, high: usize) -> usize {
        let low = low_arg + 1;
        if low == high {
            return 1;
        }
        let mut run_len = 2usize;
        let element_low = self.work[low];
        let element_low_pred = self.work[low - 1];
        let order = self.cmp(element_low, element_low_pred);
        let descending = order == Ordering::Less;
        let mut previous = element_low;
        for idx in (low + 1)..high {
            let current = self.work[idx];
            let order = self.cmp(current, previous);
            if descending {
                if order != Ordering::Less {
                    break;
                }
            } else if order == Ordering::Less {
                break;
            }
            previous = current;
            run_len += 1;
        }
        if descending {
            self.work[low_arg..low_arg + run_len].reverse();
        }
        run_len
    }

    fn binary_insertion_sort(&mut self, low: usize, start_arg: usize, high: usize) {
        let mut start = if low == start_arg { start_arg + 1 } else { start_arg };
        while start < high {
            let mut left = low;
            let mut right = start;
            let pivot = self.work[right];
            while left < right {
                let mid = left + ((right - left) >> 1);
                let order = self.cmp(pivot, self.work[mid]);
                if order == Ordering::Less {
                    right = mid;
                } else {
                    left = mid + 1;
                }
            }
            let mut p = start;
            while p > left {
                self.work[p] = self.work[p - 1];
                p -= 1;
            }
            self.work[left] = pivot;
            start += 1;
        }
    }

    /// `GallopLeft(array, key, base, length, hint)`.
    fn gallop_left(&self, arr: &[usize], key: usize, base: usize, length: usize, hint: usize) -> usize {
        let mut last_ofs: isize = 0;
        let mut offset: isize = 1;

        let base_hint_element = arr[base + hint];
        let mut order = self.cmp(base_hint_element, key);

        if order == Ordering::Less {
            // a[base + hint] < key: gallop right.
            let max_ofs = (length - hint) as isize;
            while offset < max_ofs {
                let offset_element = arr[base + hint + offset as usize];
                order = self.cmp(offset_element, key);
                if order != Ordering::Less {
                    break;
                }
                last_ofs = offset;
                offset = (offset << 1) + 1;
                if offset <= 0 {
                    offset = max_ofs;
                }
            }
            if offset > max_ofs {
                offset = max_ofs;
            }
            last_ofs += hint as isize;
            offset += hint as isize;
        } else {
            // key <= a[base + hint]: gallop left.
            let max_ofs = (hint + 1) as isize;
            while offset < max_ofs {
                let offset_element = arr[base + hint - offset as usize];
                order = self.cmp(offset_element, key);
                if order == Ordering::Less {
                    break;
                }
                last_ofs = offset;
                offset = (offset << 1) + 1;
                if offset <= 0 {
                    offset = max_ofs;
                }
            }
            if offset > max_ofs {
                offset = max_ofs;
            }
            let tmp = last_ofs;
            last_ofs = hint as isize - offset;
            offset = hint as isize - tmp;
        }

        last_ofs += 1;
        while last_ofs < offset {
            let m = last_ofs + ((offset - last_ofs) >> 1);
            order = self.cmp(arr[base + m as usize], key);
            if order == Ordering::Less {
                last_ofs = m + 1;
            } else {
                offset = m;
            }
        }
        offset as usize
    }

    /// `GallopRight(array, key, base, length, hint)`.
    fn gallop_right(&self, arr: &[usize], key: usize, base: usize, length: usize, hint: usize) -> usize {
        let mut last_ofs: isize = 0;
        let mut offset: isize = 1;

        let base_hint_element = arr[base + hint];
        let mut order = self.cmp(key, base_hint_element);

        if order == Ordering::Less {
            // key < a[base + hint]: gallop left.
            let max_ofs = (hint + 1) as isize;
            while offset < max_ofs {
                let offset_element = arr[base + hint - offset as usize];
                order = self.cmp(key, offset_element);
                if order != Ordering::Less {
                    break;
                }
                last_ofs = offset;
                offset = (offset << 1) + 1;
                if offset <= 0 {
                    offset = max_ofs;
                }
            }
            if offset > max_ofs {
                offset = max_ofs;
            }
            let tmp = last_ofs;
            last_ofs = hint as isize - offset;
            offset = hint as isize - tmp;
        } else {
            // a[base + hint] <= key: gallop right.
            let max_ofs = (length - hint) as isize;
            while offset < max_ofs {
                let offset_element = arr[base + hint + offset as usize];
                order = self.cmp(key, offset_element);
                if order == Ordering::Less {
                    break;
                }
                last_ofs = offset;
                offset = (offset << 1) + 1;
                if offset <= 0 {
                    offset = max_ofs;
                }
            }
            if offset > max_ofs {
                offset = max_ofs;
            }
            last_ofs += hint as isize;
            offset += hint as isize;
        }

        last_ofs += 1;
        while last_ofs < offset {
            let m = last_ofs + ((offset - last_ofs) >> 1);
            order = self.cmp(key, arr[base + m as usize]);
            if order == Ordering::Less {
                offset = m;
            } else {
                last_ofs = m + 1;
            }
        }
        offset as usize
    }

    fn merge_at(&mut self, i: usize) {
        let stack_size = self.runs.len();

        let base_a = self.runs[i].base;
        let mut length_a = self.runs[i].len;
        let base_b = self.runs[i + 1].base;
        let mut length_b = self.runs[i + 1].len;

        // Record combined length; if i is the 3rd-last run, slide the last run over.
        self.runs[i].len = length_a + length_b;
        if stack_size >= 3 && i == stack_size - 3 {
            let base = self.runs[i + 2].base;
            let length = self.runs[i + 2].len;
            self.runs[i + 1] = Run { base, len: length };
        }
        self.runs.pop();

        let key_right = self.work[base_b];
        let k = self.gallop_right(&self.work, key_right, base_a, length_a, 0);
        let base_a = base_a + k;
        length_a -= k;
        if length_a == 0 {
            return;
        }

        let key_left = self.work[base_a + length_a - 1];
        length_b = self.gallop_left(&self.work, key_left, base_b, length_b, length_b - 1);
        if length_b == 0 {
            return;
        }

        if length_a <= length_b {
            self.merge_low(base_a, length_a, base_b, length_b);
        } else {
            self.merge_high(base_a, length_a, base_b, length_b);
        }
    }

    fn merge_low(&mut self, base_a: usize, length_a_arg: usize, base_b: usize, length_b_arg: usize) {
        let mut length_a = length_a_arg;
        let mut length_b = length_b_arg;

        // tempArray = copy of workArray[baseA..baseA+lengthA]
        self.temp.clear();
        self.temp.extend_from_slice(&self.work[base_a..base_a + length_a]);

        let mut dest = base_a;
        let mut cursor_temp = 0usize;
        let mut cursor_b = base_b;

        self.work[dest] = self.work[cursor_b];
        dest += 1;
        cursor_b += 1;

        #[derive(PartialEq)]
        enum End {
            Succeed,
            CopyB,
        }

        let end = 'outer: {
            length_b -= 1;
            if length_b == 0 {
                break 'outer End::Succeed;
            }
            if length_a == 1 {
                break 'outer End::CopyB;
            }

            let mut min_gallop = self.min_gallop;
            loop {
                let mut nof_wins_a: usize = 0;
                let mut nof_wins_b: usize = 0;

                // Straightforward merge until one run wins consistently.
                loop {
                    let order = self.cmp(self.work[cursor_b], self.temp[cursor_temp]);
                    if order == Ordering::Less {
                        self.work[dest] = self.work[cursor_b];
                        dest += 1;
                        cursor_b += 1;
                        nof_wins_b += 1;
                        length_b -= 1;
                        nof_wins_a = 0;
                        if length_b == 0 {
                            break 'outer End::Succeed;
                        }
                        if nof_wins_b >= min_gallop {
                            break;
                        }
                    } else {
                        self.work[dest] = self.temp[cursor_temp];
                        dest += 1;
                        cursor_temp += 1;
                        nof_wins_a += 1;
                        length_a -= 1;
                        nof_wins_b = 0;
                        if length_a == 1 {
                            break 'outer End::CopyB;
                        }
                        if nof_wins_a >= min_gallop {
                            break;
                        }
                    }
                }

                // Gallop mode.
                min_gallop += 1;
                let mut first_iteration = true;
                while nof_wins_a >= K_MIN_GALLOP_WINS
                    || nof_wins_b >= K_MIN_GALLOP_WINS
                    || first_iteration
                {
                    first_iteration = false;
                    min_gallop = min_gallop.saturating_sub(1).max(1);
                    self.min_gallop = min_gallop;

                    let key = self.work[cursor_b];
                    nof_wins_a =
                        self.gallop_right(&self.temp, key, cursor_temp, length_a, 0);
                    if nof_wins_a > 0 {
                        self.work[dest..dest + nof_wins_a]
                            .copy_from_slice(&self.temp[cursor_temp..cursor_temp + nof_wins_a]);
                        dest += nof_wins_a;
                        cursor_temp += nof_wins_a;
                        length_a -= nof_wins_a;
                        if length_a == 1 {
                            break 'outer End::CopyB;
                        }
                        if length_a == 0 {
                            break 'outer End::Succeed;
                        }
                    }
                    self.work[dest] = self.work[cursor_b];
                    dest += 1;
                    cursor_b += 1;
                    length_b -= 1;
                    if length_b == 0 {
                        break 'outer End::Succeed;
                    }

                    let key = self.temp[cursor_temp];
                    nof_wins_b =
                        self.gallop_left(&self.work, key, cursor_b, length_b, 0);
                    if nof_wins_b > 0 {
                        self.work.copy_within(cursor_b..cursor_b + nof_wins_b, dest);
                        dest += nof_wins_b;
                        cursor_b += nof_wins_b;
                        length_b -= nof_wins_b;
                        if length_b == 0 {
                            break 'outer End::Succeed;
                        }
                    }
                    self.work[dest] = self.temp[cursor_temp];
                    dest += 1;
                    cursor_temp += 1;
                    length_a -= 1;
                    if length_a == 1 {
                        break 'outer End::CopyB;
                    }
                }
                min_gallop += 1;
                self.min_gallop = min_gallop;
            }
        };

        match end {
            End::Succeed => {
                if length_a > 0 {
                    self.work[dest..dest + length_a]
                        .copy_from_slice(&self.temp[cursor_temp..cursor_temp + length_a]);
                }
            }
            End::CopyB => {
                self.work.copy_within(cursor_b..cursor_b + length_b, dest);
                self.work[dest + length_b] = self.temp[cursor_temp];
            }
        }
    }

    fn merge_high(&mut self, base_a: usize, length_a_arg: usize, base_b: usize, length_b_arg: usize) {
        let mut length_a = length_a_arg;
        let mut length_b = length_b_arg;

        // tempArray = copy of workArray[baseB..baseB+lengthB]
        self.temp.clear();
        self.temp.extend_from_slice(&self.work[base_b..base_b + length_b]);

        let mut dest: isize = (base_b + length_b - 1) as isize;
        let mut cursor_temp: isize = (length_b - 1) as isize;
        let mut cursor_a: isize = (base_a + length_a - 1) as isize;

        self.work[dest as usize] = self.work[cursor_a as usize];
        dest -= 1;
        cursor_a -= 1;

        #[derive(PartialEq)]
        enum End {
            Succeed,
            CopyA,
        }

        let end = 'outer: {
            length_a -= 1;
            if length_a == 0 {
                break 'outer End::Succeed;
            }
            if length_b == 1 {
                break 'outer End::CopyA;
            }

            let mut min_gallop = self.min_gallop;
            loop {
                let mut nof_wins_a: usize = 0;
                let mut nof_wins_b: usize = 0;

                loop {
                    let order = self.cmp(
                        self.temp[cursor_temp as usize],
                        self.work[cursor_a as usize],
                    );
                    if order == Ordering::Less {
                        self.work[dest as usize] = self.work[cursor_a as usize];
                        dest -= 1;
                        cursor_a -= 1;
                        nof_wins_a += 1;
                        length_a -= 1;
                        nof_wins_b = 0;
                        if length_a == 0 {
                            break 'outer End::Succeed;
                        }
                        if nof_wins_a >= min_gallop {
                            break;
                        }
                    } else {
                        self.work[dest as usize] = self.temp[cursor_temp as usize];
                        dest -= 1;
                        cursor_temp -= 1;
                        nof_wins_b += 1;
                        length_b -= 1;
                        nof_wins_a = 0;
                        if length_b == 1 {
                            break 'outer End::CopyA;
                        }
                        if nof_wins_b >= min_gallop {
                            break;
                        }
                    }
                }

                min_gallop += 1;
                let mut first_iteration = true;
                while nof_wins_a >= K_MIN_GALLOP_WINS
                    || nof_wins_b >= K_MIN_GALLOP_WINS
                    || first_iteration
                {
                    first_iteration = false;
                    min_gallop = min_gallop.saturating_sub(1).max(1);
                    self.min_gallop = min_gallop;

                    let key = self.temp[cursor_temp as usize];
                    let k = self.gallop_right(
                        &self.work,
                        key,
                        base_a,
                        length_a,
                        length_a - 1,
                    );
                    nof_wins_a = length_a - k;
                    if nof_wins_a > 0 {
                        dest -= nof_wins_a as isize;
                        cursor_a -= nof_wins_a as isize;
                        let src = (cursor_a + 1) as usize;
                        let dst = (dest + 1) as usize;
                        self.work.copy_within(src..src + nof_wins_a, dst);
                        length_a -= nof_wins_a;
                        if length_a == 0 {
                            break 'outer End::Succeed;
                        }
                    }
                    self.work[dest as usize] = self.temp[cursor_temp as usize];
                    dest -= 1;
                    cursor_temp -= 1;
                    length_b -= 1;
                    if length_b == 1 {
                        break 'outer End::CopyA;
                    }

                    let key = self.work[cursor_a as usize];
                    let k = self.gallop_left(
                        &self.temp,
                        key,
                        0,
                        length_b,
                        length_b - 1,
                    );
                    nof_wins_b = length_b - k;
                    if nof_wins_b > 0 {
                        dest -= nof_wins_b as isize;
                        cursor_temp -= nof_wins_b as isize;
                        let src = (cursor_temp + 1) as usize;
                        let dst = (dest + 1) as usize;
                        self.work[dst..dst + nof_wins_b]
                            .copy_from_slice(&self.temp[src..src + nof_wins_b]);
                        length_b -= nof_wins_b;
                        if length_b == 1 {
                            break 'outer End::CopyA;
                        }
                        if length_b == 0 {
                            break 'outer End::Succeed;
                        }
                    }
                    self.work[dest as usize] = self.work[cursor_a as usize];
                    dest -= 1;
                    cursor_a -= 1;
                    length_a -= 1;
                    if length_a == 0 {
                        break 'outer End::Succeed;
                    }
                }
                min_gallop += 1;
                self.min_gallop = min_gallop;
            }
        };

        match end {
            End::Succeed => {
                if length_b > 0 {
                    let dst = dest - (length_b as isize - 1);
                    self.work[dst as usize..dst as usize + length_b]
                        .copy_from_slice(&self.temp[0..length_b]);
                }
            }
            End::CopyA => {
                dest -= length_a as isize;
                cursor_a -= length_a as isize;
                let src = (cursor_a + 1) as usize;
                let dst = (dest + 1) as usize;
                self.work.copy_within(src..src + length_a, dst);
                self.work[dest as usize] = self.temp[cursor_temp as usize];
            }
        }
    }

    fn run_invariant_established(&self, n: usize) -> bool {
        if n < 2 {
            return true;
        }
        self.runs[n - 2].len > self.runs[n - 1].len + self.runs[n].len
    }

    fn merge_collapse(&mut self) {
        while self.runs.len() > 1 {
            let mut n = self.runs.len() - 2;
            if !self.run_invariant_established(n + 1) || !self.run_invariant_established(n) {
                if self.runs[n - 1].len < self.runs[n + 1].len {
                    n -= 1;
                }
                self.merge_at(n);
            } else if self.runs[n].len <= self.runs[n + 1].len {
                self.merge_at(n);
            } else {
                break;
            }
        }
    }

    fn merge_force_collapse(&mut self) {
        while self.runs.len() > 1 {
            let mut n = self.runs.len() - 2;
            if n > 0 && self.runs[n - 1].len < self.runs[n + 1].len {
                n -= 1;
            }
            self.merge_at(n);
        }
    }

    fn tim_sort(mut self, len: usize) -> Vec<usize> {
        if len < 2 {
            return self.work;
        }
        let mut remaining = len;
        let mut low = 0usize;
        let min_run = compute_min_run_length(remaining);
        while remaining != 0 {
            let mut current_run = self.count_and_make_run(low, low + remaining);
            if current_run < min_run {
                let forced = min_run.min(remaining);
                self.binary_insertion_sort(low, low + current_run, low + forced);
                current_run = forced;
            }
            self.runs.push(Run { base: low, len: current_run });
            self.merge_collapse();
            low += current_run;
            remaining -= current_run;
        }
        self.merge_force_collapse();
        self.work
    }
}

fn compute_min_run_length(mut n: usize) -> usize {
    let mut r = 0usize;
    while n >= 64 {
        r |= n & 1;
        n >>= 1;
    }
    n + r
}


/// Sort indices `0..n` with V8 `Array.prototype.sort(cmp)` semantics (translated
/// TimSort; handles non-transitive / NaN comparators deterministically exactly
/// like V8). `cmp` must return `Ordering` equivalent to JS comparefn result
/// (NaN normalized to Equal).
pub fn v8_sort_indices<F: Fn(usize, usize) -> Ordering>(n: usize, cmp: F) -> Vec<usize> {
    if n < 2 {
        return (0..n).collect();
    }
    Sorter::new(n, cmp).tim_sort(n)
}

/// In-place V8-stable sort of a Vec with comparator `cmp` (`None`/Equal semantics
/// as `Ordering`; JS NaN comparefn result -> `Ordering::Equal`).
///
/// Contract note (N11): JS `Array.prototype.sort` moves `undefined` elements to
/// the end without invoking the comparator; this generic wrapper cannot detect
/// `undefined` for arbitrary `T`, so callers must not pass arrays containing
/// JS `undefined` elements (all production snapshot/mapper arrays are filtered
/// to defined ticks/wallets).
pub fn v8_sort_by<T, F: Fn(&T, &T) -> Ordering>(arr: &mut Vec<T>, cmp: F) {
    let n = arr.len();
    if n < 2 {
        return;
    }
    let order = {
        let slice: &[T] = arr.as_slice();
        v8_sort_indices(n, |a, b| cmp(&slice[a], &slice[b]))
    };
    let mut slots: Vec<Option<T>> = arr.drain(..).map(Some).collect();
    for i in order {
        if let Some(v) = slots[i].take() {
            arr.push(v);
        }
    }
}
