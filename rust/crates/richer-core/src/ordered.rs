//! Minimal insertion-ordered map matching JS `Map` semantics:
//! - iteration order = first insertion order
//! - `insert` on an existing key replaces the value in place (keeps position)
//! - `remove` deletes; a later insert appends at the end.

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct OrderedMap<T> {
    entries: Vec<(String, T)>,
}

impl<T> Default for OrderedMap<T> {
    fn default() -> Self {
        Self {
            entries: Vec::new(),
        }
    }
}

impl<T> OrderedMap<T> {
    pub(crate) fn new() -> Self {
        Self {
            entries: Vec::new(),
        }
    }

    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }

    pub(crate) fn position(&self, key: &str) -> Option<usize> {
        self.entries.iter().position(|(k, _)| k == key)
    }

    pub(crate) fn get(&self, key: &str) -> Option<&T> {
        self.entries
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
    }

    pub(crate) fn get_mut(&mut self, key: &str) -> Option<&mut T> {
        self.entries
            .iter_mut()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
    }

    pub(crate) fn entry_mut(&mut self, pos: usize) -> &mut T {
        &mut self.entries[pos].1
    }

    pub(crate) fn insert(&mut self, key: String, value: T) -> Option<T> {
        if let Some(pos) = self.position(&key) {
            let old = std::mem::replace(&mut self.entries[pos].1, value);
            return Some(old);
        }
        self.entries.push((key, value));
        None
    }

    pub(crate) fn remove(&mut self, key: &str) -> Option<T> {
        let pos = self.position(key)?;
        let (_, v) = self.entries.remove(pos);
        Some(v)
    }

    pub(crate) fn clear(&mut self) {
        self.entries.clear();
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = (&String, &T)> {
        self.entries.iter().map(|(k, v)| (k, v))
    }

    pub(crate) fn into_entries(self) -> Vec<(String, T)> {
        self.entries
    }

    pub(crate) fn entries_snapshot(&self) -> Vec<(String, T)>
    where
        T: Clone,
    {
        self.entries.clone()
    }

    pub(crate) fn from_entries(entries: Vec<(String, T)>) -> Self {
        Self { entries }
    }
}
