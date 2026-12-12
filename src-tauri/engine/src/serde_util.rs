//! Serde helpers.

/// Distinguishes "field absent" (`None`) from "field is `null`" (`Some(None)`).
/// The tweak database uses this for `defaultValue`: absent = unknown default,
/// `null` = "the value does not exist by default".
pub mod double_option {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub fn deserialize<'de, T, D>(d: D) -> Result<Option<Option<T>>, D::Error>
    where
        T: Deserialize<'de>,
        D: Deserializer<'de>,
    {
        Option::<T>::deserialize(d).map(Some)
    }

    pub fn serialize<T, S>(v: &Option<Option<T>>, s: S) -> Result<S::Ok, S::Error>
    where
        T: Serialize,
        S: Serializer,
    {
        match v {
            None => s.serialize_none(), // skipped by `skip_serializing_if`
            Some(inner) => inner.serialize(s),
        }
    }
}
