#![forbid(unsafe_code)]

pub mod desk;
pub mod leaving;
pub mod links;
pub mod names;
pub mod place;
pub mod queue;
pub mod recent;
pub mod storage;
pub mod texts;
pub mod zip;

#[cfg(target_arch = "wasm32")]
#[cfg_attr(feature = "probe", allow(dead_code))]
mod browser;
#[cfg(all(target_arch = "wasm32", feature = "probe"))]
mod probe;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen(start)]
pub fn start() {
    #[cfg(not(feature = "probe"))]
    browser::start();
    #[cfg(feature = "probe")]
    probe::start();
}
