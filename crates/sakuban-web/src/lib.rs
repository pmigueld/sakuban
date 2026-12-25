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
mod browser;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen(start)]
pub fn start() {
    browser::start();
}
