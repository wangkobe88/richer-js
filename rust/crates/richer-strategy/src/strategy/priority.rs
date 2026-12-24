//! Stable priority sort matching V8 `Array.prototype.sort((a,b) => a.priority - b.priority)`.
//!
//! The comparator can be non-transitive for mixed types / NaN priorities (`diff` NaN -> 0),
//! so a plain key sort does NOT match JS. We reproduce V8's TimSort mechanics:
//! `ComputeMinRunLength`, `CountAndMakeRun`, `BinaryInsertionSort` (upper-bound `<= 0`
//! branch), run stack `MergeCollapse` / `MergeForceCollapse`, and `MergeAt` with
//! galloping merges (kMinGallop = 7).

use std::cmp::Ordering;

use super::value::js_priority_compare;
use super::value::JsVal;

const K_MIN_GALLOP: usize = 7;

#[derive(Debug, Clone, Copy)]
struct Run {
    base: usize,
    len: usize,
}

struct Sorter<'a> {
    keys: &'a [JsVal],
    idx: Vec<usize>,
    runs: Vec<Run>,
    #[allow(dead_code)]
    min_gallop: usize,
}

impl<'a> Sorter<'a> {
    fn new(keys: &'a [JsVal]) -> Self {
        Self {
            keys,
            idx: (0..keys.len()).collect(),
            runs: Vec::new(),
            min_gallop: K_MIN_GALLOP,
        }
    }

    fn cmp(&self, a_idx: usize, b_idx: usize) -> Ordering {
        js_priority_compare(&self.keys[a_idx], &self.keys[b_idx])
    }

    fn count_and_make_run(&mut self, low: usize, high: usize) -> usize {
        let remaining = high - low;
        if remaining < 2 {
            return 1;
        }
        let mut run_len = 2usize;
        let element_low = self.idx[low];
        let mut element_high = self.idx[low + 1];
        let descending = self.cmp(element_low, element_high) == Ordering::Greater;
        while run_len < remaining {
            let next = self.idx[low + run_len];
            if descending {
                if self.cmp(element_high, next) != Ordering::Greater {
                    break;
                }
            } else if self.cmp(element_high, next) == Ordering::Greater {
                break;
            }
            element_high = next;
            run_len += 1;
        }
        if descending {
            self.idx[low..low + run_len].reverse();
        }
        run_len
    }

    fn binary_insertion_sort(&mut self, low: usize, start: usize, high: usize) {
        for s in start..high {
            let pivot = self.idx[s];
            let mut left = low;
            let mut right = s;
            while left < right {
                let mid = (left + right) >> 1;
                if self.cmp(self.idx[mid], pivot) != Ordering::Greater {
                    left = mid + 1;
                } else {
                    right = mid;
                }
            }
            let mut k = s;
            while k > left {
                self.idx[k] = self.idx[k - 1];
                k -= 1;
            }
            self.idx[left] = pivot;
        }
    }

    // ── Galloping search (Java TimSort port) ─────────────────────────────

    /// Forward gallop on idx[base..base+len] for first index with arr[idx] > key.
    fn gallop_right_range(
        &self,
        key: usize,
        base: usize,
        len: usize,
        hint_arg: usize,
    ) -> usize {
        if len == 0 {
            return 0;
        }
        let hint = hint_arg.min(len - 1);
        let mut last_ofs: isize = 0;
        let mut ofs: isize = 1;
        if self.cmp(key, self.idx[base + hint]) == Ordering::Less {
            let max_ofs = (hint + 1) as isize;
            while ofs < max_ofs
                && self.cmp(key, self.idx[base + (hint as isize - ofs) as usize])
                    == Ordering::Less
            {
                last_ofs = ofs;
                ofs = (ofs << 1) + 1;
            }
            if ofs > max_ofs {
                ofs = max_ofs;
            }
            let tmp = last_ofs;
            last_ofs = hint as isize - ofs;
            ofs = hint as isize - tmp;
        } else {
            let max_ofs = (len - hint) as isize;
            while ofs < max_ofs
                && self.cmp(key, self.idx[base + hint + ofs as usize]) != Ordering::Less
            {
                last_ofs = ofs;
                ofs = (ofs << 1) + 1;
            }
            if ofs > max_ofs {
                ofs = max_ofs;
            }
            last_ofs += hint as isize;
            ofs += hint as isize;
        }
        last_ofs += 1;
        while last_ofs < ofs {
            let m = last_ofs + ((ofs - last_ofs) >> 1);
            if self.cmp(key, self.idx[base + m as usize]) == Ordering::Less {
                ofs = m;
            } else {
                last_ofs = m + 1;
            }
        }
        ofs as usize
    }

    /// Forward gallop on idx[base..base+len] for first index with arr[idx] >= key.
    fn gallop_left_range(
        &self,
        key: usize,
        base: usize,
        len: usize,
        hint_arg: usize,
    ) -> usize {
        if len == 0 {
            return 0;
        }
        let hint = hint_arg.min(len - 1);
        let mut last_ofs: isize = 0;
        let mut ofs: isize = 1;
        if self.cmp(self.idx[base + hint], key) == Ordering::Less {
            let max_ofs = (len - hint) as isize;
            while ofs < max_ofs
                && self.cmp(self.idx[base + hint + ofs as usize], key) == Ordering::Less
            {
                last_ofs = ofs;
                ofs = (ofs << 1) + 1;
            }
            if ofs > max_ofs {
                ofs = max_ofs;
            }
            last_ofs += hint as isize;
            ofs += hint as isize;
        } else {
            let max_ofs = (hint + 1) as isize;
            while ofs < max_ofs
                && self.cmp(self.idx[base + (hint as isize - ofs) as usize], key)
                    != Ordering::Less
            {
                last_ofs = ofs;
                ofs = (ofs << 1) + 1;
            }
            if ofs > max_ofs {
                ofs = max_ofs;
            }
            let tmp = last_ofs;
            last_ofs = hint as isize - ofs;
            ofs = hint as isize - tmp;
        }
        last_ofs += 1;
        while last_ofs < ofs {
            let m = last_ofs + ((ofs - last_ofs) >> 1);
            if self.cmp(self.idx[base + m as usize], key) == Ordering::Less {
                last_ofs = m + 1;
            } else {
                ofs = m;
            }
        }
        ofs as usize
    }

    // Gallop on an arbitrary slice of indices `arr` (used for tmp array in merges).
    #[allow(dead_code)]
    fn gallop_right_slice(
        &self,
        key: usize,
        arr: &[usize],
        len: usize,
        hint_arg: usize,
    ) -> usize {
        if len == 0 {
            return 0;
        }
        let hint = hint_arg.min(len - 1);
        let mut last_ofs: isize = 0;
        let mut ofs: isize = 1;
        if self.cmp(key, arr[hint]) == Ordering::Less {
            let max_ofs = (hint + 1) as isize;
            while ofs < max_ofs
                && self.cmp(key, arr[(hint as isize - ofs) as usize]) == Ordering::Less
            {
                last_ofs = ofs;
                ofs = (ofs << 1) + 1;
            }
            if ofs > max_ofs {
                ofs = max_ofs;
            }
            let tmp = last_ofs;
            last_ofs = hint as isize - ofs;
            ofs = hint as isize - tmp;
        } else {
            let max_ofs = (len - hint) as isize;
            while ofs < max_ofs && self.cmp(key, arr[hint + ofs as usize]) != Ordering::Less {
                last_ofs = ofs;
                ofs = (ofs << 1) + 1;
            }
            if ofs > max_ofs {
                ofs = max_ofs;
            }
            last_ofs += hint as isize;
            ofs += hint as isize;
        }
        last_ofs += 1;
        while last_ofs < ofs {
            let m = last_ofs + ((ofs - last_ofs) >> 1);
            if self.cmp(key, arr[m as usize]) == Ordering::Less {
                ofs = m;
            } else {
                last_ofs = m + 1;
            }
        }
        ofs as usize
    }

    #[allow(dead_code)]
    fn gallop_left_slice(
        &self,
        key: usize,
        arr: &[usize],
        len: usize,
        hint_arg: usize,
    ) -> usize {
        if len == 0 {
            return 0;
        }
        let hint = hint_arg.min(len - 1);
        let mut last_ofs: isize = 0;
        let mut ofs: isize = 1;
        if self.cmp(arr[hint], key) == Ordering::Less {
            let max_ofs = (len - hint) as isize;
            while ofs < max_ofs && self.cmp(arr[hint + ofs as usize], key) == Ordering::Less {
                last_ofs = ofs;
                ofs = (ofs << 1) + 1;
            }
            if ofs > max_ofs {
                ofs = max_ofs;
            }
            last_ofs += hint as isize;
            ofs += hint as isize;
        } else {
            let max_ofs = (hint + 1) as isize;
            while ofs < max_ofs
                && self.cmp(arr[(hint as isize - ofs) as usize], key) != Ordering::Less
            {
                last_ofs = ofs;
                ofs = (ofs << 1) + 1;
            }
            if ofs > max_ofs {
                ofs = max_ofs;
            }
            let tmp = last_ofs;
            last_ofs = hint as isize - ofs;
            ofs = hint as isize - tmp;
        }
        last_ofs += 1;
        while last_ofs < ofs {
            let m = last_ofs + ((ofs - last_ofs) >> 1);
            if self.cmp(arr[m as usize], key) == Ordering::Less {
                last_ofs = m + 1;
            } else {
                ofs = m;
            }
        }
        ofs as usize
    }

    fn merge_low(&mut self, base1: usize, len1: usize, base2: usize, len2: usize) {
        let tmp: Vec<usize> = self.idx[base1..base1 + len1].to_vec();
        let mut i = 0usize;
        let mut j = base2;
        let mut k = base1;
        while i < len1 && j < base2 + len2 {
            if self.cmp(tmp[i], self.idx[j]) == Ordering::Greater {
                self.idx[k] = self.idx[j];
                j += 1;
            } else {
                self.idx[k] = tmp[i];
                i += 1;
            }
            k += 1;
        }
        while i < len1 {
            self.idx[k] = tmp[i];
            i += 1;
            k += 1;
        }
    }

    fn merge_high(&mut self, base1: usize, len1: usize, base2: usize, len2: usize) {
        let tmp: Vec<usize> = self.idx[base2..base2 + len2].to_vec();
        let mut i = base1 + len1;
        let mut j = len2;
        let mut k = base1 + len1 + len2;
        while i > base1 && j > 0 {
            if self.cmp(tmp[j - 1], self.idx[i - 1]) == Ordering::Less {
                i -= 1;
                k -= 1;
                self.idx[k] = self.idx[i];
            } else {
                j -= 1;
                k -= 1;
                self.idx[k] = tmp[j];
            }
        }
        while j > 0 {
            j -= 1;
            k -= 1;
            self.idx[k] = tmp[j];
        }
    }

    fn merge_at(&mut self, i: usize) {
        let base1 = self.runs[i].base;
        let len1 = self.runs[i].len;
        let base2 = self.runs[i + 1].base;
        let len2 = self.runs[i + 1].len;
        self.runs[i].len = len1 + len2;
        self.runs.remove(i + 1);

        let k = self.gallop_right_range(self.idx[base2], base1, len1, 0);
        let base1 = base1 + k;
        let len1 = len1 - k;
        if len1 == 0 {
            return;
        }
        let k = self.gallop_left_range(self.idx[base1 + len1 - 1], base2, len2, len2 - 1);
        let len2 = k;
        if len2 == 0 {
            return;
        }
        if len1 <= len2 {
            self.merge_low(base1, len1, base2, len2);
        } else {
            self.merge_high(base1, len1, base2, len2);
        }
    }

    fn push_run(&mut self, base: usize, len: usize) {
        self.runs.push(Run { base, len });
    }

    fn merge_collapse(&mut self) {
        while self.runs.len() > 1 {
            let mut n = self.runs.len() - 2;
            if n > 0 && self.runs[n - 1].len <= self.runs[n].len + self.runs[n + 1].len {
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

    fn tim_sort(mut self) -> Vec<usize> {
        let len = self.keys.len();
        if len < 2 {
            return self.idx;
        }
        let mut remaining = len;
        let mut low = 0usize;
        let min_run = compute_min_run_length(remaining);
        while remaining != 0 {
            let mut current_run = self.count_and_make_run(low, len);
            if current_run < min_run {
                let forced = min_run.min(remaining);
                self.binary_insertion_sort(low, low + current_run, low + forced);
                current_run = forced;
            }
            self.push_run(low, current_run);
            self.merge_collapse();
            low += current_run;
            remaining -= current_run;
        }
        self.merge_force_collapse();
        self.idx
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

/// Return the permutation that V8's `Array.prototype.sort` with
/// `(a,b) => a.priority - b.priority` would produce for `priorities`.
pub fn sort_permutation_by_priority(priorities: &[JsVal]) -> Vec<usize> {
    Sorter::new(priorities).tim_sort()
}
