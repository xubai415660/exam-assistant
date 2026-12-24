pub mod catalog;
pub mod router;
pub mod store;
pub mod telemetry;

use router::{build_http_client, FailoverPolicy};

pub struct ModelService {
    pub client: reqwest::Client,
    pub policy: FailoverPolicy,
}

impl Default for ModelService {
    fn default() -> Self {
        Self::new()
    }
}

impl ModelService {
    pub fn new() -> Self {
        Self {
            client: build_http_client(),
            policy: FailoverPolicy::default(),
        }
    }
}
