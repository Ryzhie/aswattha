//! Small helpers for reading Loro maps/lists of JSON strings.

use std::collections::BTreeMap;

use loro::{LoroMap, LoroValue, ValueOrContainer};

pub(crate) fn value_as_str(v: &ValueOrContainer) -> Option<String> {
    match v {
        ValueOrContainer::Value(LoroValue::String(s)) => Some(s.as_ref().to_string()),
        _ => None,
    }
}

pub(crate) fn read_str(map: &LoroMap, key: &str) -> Option<String> {
    match map.get(key) {
        Some(ValueOrContainer::Value(LoroValue::String(s))) => Some(s.as_ref().to_string()),
        _ => None,
    }
}

pub(crate) fn read_i64(map: &LoroMap, key: &str) -> Option<i64> {
    match map.get(key) {
        Some(ValueOrContainer::Value(LoroValue::I64(v))) => Some(v),
        Some(ValueOrContainer::Value(LoroValue::Double(v))) => Some(v as i64),
        _ => None,
    }
}

pub(crate) fn read_json<T: serde::de::DeserializeOwned>(map: &LoroMap, key: &str) -> Option<T> {
    let s = read_str(map, key)?;
    serde_json::from_str(&s).ok()
}

pub(crate) fn string_map(map: &LoroMap) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    map.for_each(|k, v| {
        if let Some(s) = value_as_str(&v) {
            out.insert(k.to_string(), s);
        }
    });
    out
}

pub(crate) fn json_map<T: serde::de::DeserializeOwned>(map: &LoroMap) -> BTreeMap<String, T> {
    let mut out = BTreeMap::new();
    map.for_each(|k, v| {
        if let Some(s) = value_as_str(&v) {
            if let Ok(parsed) = serde_json::from_str::<T>(&s) {
                out.insert(k.to_string(), parsed);
            }
        }
    });
    out
}
