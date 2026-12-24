//! Port of `src/collectors/router-events.js` (spec §8).

use serde_json::{Map, Value};

use crate::abi::is_address_shaped_word_utf16;
use crate::types::truthy;

pub const GMGN_ROUTER_ADDRESS: &str = "0x1de460f363af910f51726def188f9004276bf4bc";
pub const ROUTER_SWAP_TOPIC0: &str =
    "0x8619026a40d38bedb4002fe511cea4bc4a9b336710efe8f21a61869a7ee0f02a";
pub const ROUTER_FEE_TOPIC0: &str =
    "0x205442d60b70af1203d43cab62352c3b69b94f091be32fe683198057282b5c92";

pub const R3508_ROUTER_ADDRESS: &str = "0x3508dca95a64c9378cb07ef6f40553a50905372a";
pub const R01A2_ROUTER_ADDRESS: &str = "0x01a21c857a3219991fba2b1a2824b1b758966b54";
pub const R01A2_EVT1_TOPIC0: &str =
    "0xb4ebd56706d27fa01a1b393765021ba216f704b12bb50a87bf257d3ba6cd7bdc";
pub const R01A2_EVT2_TOPIC0: &str =
    "0xb948f731b5e342e038ab722853f67007c439a74137633184c1d0513b21bf5a64";
pub const R01A2_EVT3_TOPIC0: &str =
    "0x21b6fec1f2802e62136bec4c68f458c7ca5573dbc108f9e80233f840f0ff1587";
pub const RD36B_ROUTER_ADDRESS: &str = "0xd36b6d646ac6e23672e9eedec558164c7f2d6deb";
pub const R296B_ROUTER_ADDRESS: &str = "0x296b00198dc7ec3410e12da814d9267bb8df506a";
pub const ANON_SWAP_TOPIC0: &str =
    "0x20efd6d5195b7b50273f01cd79a27989255356f9f13293edc53ee142accfdb75";
pub const FRONT5994_ADDRESS: &str = "0x5994814f2c4040b863a0125a45de152a8c2a4dec";
pub const FRONT5994_TOPIC0: &str =
    "0x1bb43f2da90e35f7b0cf38521ca95a49e68eb42fac49924930a5bd73cdf7576c";

/// Subscription source addresses (GMGN first).
pub const ROUTER_EVENT_SOURCE_ADDRS: [&str; 6] = [
    GMGN_ROUTER_ADDRESS,
    R3508_ROUTER_ADDRESS,
    R01A2_ROUTER_ADDRESS,
    RD36B_ROUTER_ADDRESS,
    R296B_ROUTER_ADDRESS,
    FRONT5994_ADDRESS,
];

/// topic0 whitelist in spec order.
pub const ROUTER_EVENT_TOPIC0_WHITELIST: [&str; 7] = [
    ROUTER_SWAP_TOPIC0,
    ROUTER_FEE_TOPIC0,
    R01A2_EVT1_TOPIC0,
    R01A2_EVT2_TOPIC0,
    R01A2_EVT3_TOPIC0,
    ANON_SWAP_TOPIC0,
    FRONT5994_TOPIC0,
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RouterSpec {
    Topics(Vec<usize>),
    Data(Vec<usize>),
}

/// `ROUTER_EVENT_SPECS` values for a given lower address (None if unknown).
pub fn specs_for_address(addr_lower: &str) -> Option<Vec<(&'static str, RouterSpec)>> {
    match addr_lower {
        GMGN_ROUTER_ADDRESS | R3508_ROUTER_ADDRESS => Some(vec![
            (ROUTER_SWAP_TOPIC0, RouterSpec::Topics(vec![1, 2])),
            (ROUTER_FEE_TOPIC0, RouterSpec::Topics(vec![2])),
        ]),
        R01A2_ROUTER_ADDRESS => Some(vec![
            (R01A2_EVT1_TOPIC0, RouterSpec::Topics(vec![1])),
            (R01A2_EVT2_TOPIC0, RouterSpec::Topics(vec![1])),
            (R01A2_EVT3_TOPIC0, RouterSpec::Topics(vec![1])),
        ]),
        RD36B_ROUTER_ADDRESS | R296B_ROUTER_ADDRESS => {
            Some(vec![(ANON_SWAP_TOPIC0, RouterSpec::Data(vec![0, 3]))])
        }
        FRONT5994_ADDRESS => Some(vec![(FRONT5994_TOPIC0, RouterSpec::Data(vec![2]))]),
        _ => None,
    }
}

/// `ROUTER_EVENT_SUBSCRIPTION` JSON object.
pub fn router_event_subscription() -> Value {
    let mut m = Map::new();
    m.insert(
        "address".to_string(),
        Value::Array(
            ROUTER_EVENT_SOURCE_ADDRS
                .iter()
                .map(|a| Value::String(a.to_string()))
                .collect(),
        ),
    );
    m.insert(
        "topics".to_string(),
        Value::Array(vec![Value::Array(
            ROUTER_EVENT_TOPIC0_WHITELIST
                .iter()
                .map(|t| Value::String(t.to_string()))
                .collect(),
        )]),
    );
    Value::Object(m)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RouterUsers {
    pub tx_hash: String,
    pub users: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RouterDecodeError {
    /// JS `TypeError` thrown by `topics[0].toLowerCase()` (known source address,
    /// malformed/missing topic0). Message excludes the `TypeError: ` prefix
    /// (fixture `messageContains` matching).
    TypeError(String),
}

impl RouterDecodeError {
    pub fn name(&self) -> &'static str {
        match self {
            RouterDecodeError::TypeError(_) => "TypeError",
        }
    }
    pub fn message(&self) -> &str {
        match self {
            RouterDecodeError::TypeError(m) => m,
        }
    }
}

fn data_word_at(data: Option<&Value>, i: usize) -> Option<Vec<u16>> {
    // JS String.length/slice operate on UTF-16 code units; operate on Vec<u16>
    // to avoid slicing through multi-byte UTF-8 sequences.
    match data {
        Some(Value::String(s)) if s.starts_with("0x") => {
            let units: Vec<u16> = s.encode_utf16().collect();
            let start = 2 + i * 64;
            if units.len() >= start + 64 {
                Some(units[start..start + 64].to_vec())
            } else {
                None
            }
        }
        _ => None,
    }
}

fn json_type_word(v: &Value) -> String {
    match v {
        Value::Array(_) => "object".to_string(),
        Value::Object(_) => "object".to_string(),
        Value::Bool(_) => "boolean".to_string(),
        Value::Number(_) => "number".to_string(),
        Value::String(_) => "string".to_string(),
        Value::Null => "null".to_string(),
    }
}

/// `extractRouterEventUsers(log)` (RE:147-169).
pub fn extract_router_event_users(log: &Value) -> Result<Option<RouterUsers>, RouterDecodeError> {
    let obj = match log {
        Value::Object(m) => m,
        _ => return Ok(None),
    };
    let topics = match obj.get("topics") {
        Some(Value::Array(a)) => a,
        _ => return Ok(None),
    };
    if topics.is_empty() {
        return Ok(None);
    }
    if !truthy(obj.get("transactionHash")) {
        return Ok(None);
    }
    let address = match obj.get("address") {
        Some(Value::String(s)) if !s.is_empty() => s.clone(),
        _ => return Ok(None),
    };
    let by_addr = specs_for_address(&address.to_lowercase());
    let spec = match by_addr {
        None => None,
        Some(list) => {
            // JS evaluates topics[0].toLowerCase() only when byAddr is truthy.
            let t0 = match topics.first() {
                Some(v) => v,
                None => {
                    return Err(RouterDecodeError::TypeError(
                        "Cannot read properties of undefined (reading 'toLowerCase')".to_string(),
                    ))
                }
            };
            let t0_lower = match t0 {
                Value::String(s) => s.to_lowercase(),
                Value::Null => {
                    return Err(RouterDecodeError::TypeError(
                        "Cannot read properties of null (reading 'toLowerCase')".to_string(),
                    ))
                }
                Value::Object(m) if m.len() == 1 && m.get("$jsUndefined").is_some() => {
                    return Err(RouterDecodeError::TypeError(
                        "Cannot read properties of undefined (reading 'toLowerCase')".to_string(),
                    ))
                }
                other => {
                    let _ty = json_type_word(other);
                    return Err(RouterDecodeError::TypeError(
                        "topics[0].toLowerCase is not a function".to_string(),
                    ));
                }
            };
            list.into_iter()
                .find(|(topic, _)| *topic == t0_lower.as_str())
                .map(|(_, spec)| spec)
        }
    };
    let spec = match spec {
        Some(s) => s,
        None => return Ok(None),
    };
    let mut users: Vec<String> = Vec::new();
    match spec {
        RouterSpec::Topics(slots) => {
            for slot in slots {
                match topics.get(slot) {
                    Some(v) if truthy(Some(v)) => match v {
                        Value::String(s) => {
                            // JS slice(26): UTF-16 code units.
                            let units: Vec<u16> = s.encode_utf16().collect();
                            let sliced = if units.len() > 26 {
                                String::from_utf16_lossy(&units[26..])
                            } else {
                                String::new()
                            };
                            users.push(format!("0x{}", sliced.to_lowercase()));
                        }
                        _ => {
                            return Err(RouterDecodeError::TypeError(
                                "topics[slot].slice is not a function".to_string(),
                            ))
                        }
                    },
                    _ => {}
                }
            }
        }
        RouterSpec::Data(words) => {
            for w in words {
                if let Some(word) = data_word_at(obj.get("data"), w) {
                    if is_address_shaped_word_utf16(&word) {
                        let tail = String::from_utf16_lossy(&word[24..]);
                        users.push(format!("0x{}", tail.to_lowercase()));
                        break;
                    }
                }
            }
        }
    }
    if users.is_empty() {
        return Ok(None);
    }
    let tx_hash = match obj.get("transactionHash") {
        Some(Value::String(s)) => s.to_lowercase(),
        Some(other) if truthy(Some(other)) => {
            return Err(RouterDecodeError::TypeError(
                "log.transactionHash.toLowerCase is not a function".to_string(),
            ))
        }
        _ => return Ok(None),
    };
    Ok(Some(RouterUsers { tx_hash, users }))
}
