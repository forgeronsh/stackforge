//! What a server keeps for each of its addresses, by first label (`notes`), shared by the parts
//! that need it: an app installed while the server runs is seen by all of them at once.

use std::collections::BTreeMap;
use std::sync::{Arc, PoisonError, RwLock};

/// A map by label, shared: a clone is the same map.
#[derive(Debug)]
pub struct ByLabel<T>(Arc<RwLock<BTreeMap<String, T>>>);

impl<T> Clone for ByLabel<T> {
    fn clone(&self) -> Self {
        Self(Arc::clone(&self.0))
    }
}

impl<T> Default for ByLabel<T> {
    fn default() -> Self {
        Self(Arc::new(RwLock::new(BTreeMap::new())))
    }
}

impl<T: Clone> ByLabel<T> {
    #[must_use]
    pub fn get(&self, label: &str) -> Option<T> {
        self.0
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .get(label)
            .cloned()
    }

    /// Everything, as it is now, in the order of the labels.
    #[must_use]
    pub fn all(&self) -> BTreeMap<String, T> {
        self.0
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    #[must_use]
    pub fn labels(&self) -> Vec<String> {
        self.0
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .keys()
            .cloned()
            .collect()
    }

    pub fn insert(&self, label: impl Into<String>, value: T) {
        self.0
            .write()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(label.into(), value);
    }

    pub fn remove(&self, label: &str) -> Option<T> {
        self.0
            .write()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(label)
    }
}

impl<T> From<BTreeMap<String, T>> for ByLabel<T> {
    fn from(map: BTreeMap<String, T>) -> Self {
        Self(Arc::new(RwLock::new(map)))
    }
}
