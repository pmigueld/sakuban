use js_sys::futures::JsFuture;
use js_sys::{Array, Function, Object, Promise, Reflect};
use wasm_bindgen::prelude::*;
use web_sys::DomException;

use crate::storage::StorageError;

#[wasm_bindgen]
extern "C" {
    pub type Picker;
    #[wasm_bindgen(method, catch, js_name = showDirectoryPicker)]
    pub fn show_directory_picker(this: &Picker, options: &JsValue) -> Result<Promise, JsValue>;

    pub type Permitted;
    #[wasm_bindgen(method, catch, js_name = queryPermission)]
    pub fn query_permission(this: &Permitted, descriptor: &JsValue) -> Result<Promise, JsValue>;
    #[wasm_bindgen(method, catch, js_name = requestPermission)]
    pub fn request_permission(this: &Permitted, descriptor: &JsValue) -> Result<Promise, JsValue>;
    #[wasm_bindgen(method, catch, js_name = isSameEntry)]
    pub fn is_same_entry(this: &Permitted, other: &JsValue) -> Result<Promise, JsValue>;

    type Locks;
    #[wasm_bindgen(method, catch)]
    fn request(this: &Locks, name: &str, callback: &JsValue) -> Result<Promise, JsValue>;
}

pub fn window() -> web_sys::Window {
    web_sys::window().expect("the editor runs in a page")
}

pub fn has(target: &JsValue, name: &str) -> bool {
    Reflect::has(target, &name.into()).unwrap_or(false)
}

pub fn field(target: &JsValue, name: &str) -> JsValue {
    Reflect::get(target, &name.into()).unwrap_or(JsValue::UNDEFINED)
}

pub fn object(fields: &[(&str, JsValue)]) -> JsValue {
    let object = Object::new();
    for (name, value) in fields {
        Reflect::set(&object, &(*name).into(), value).ok();
    }
    object.into()
}

pub async fn settle(promise: Promise) -> Result<JsValue, StorageError> {
    JsFuture::from(promise).await.map_err(|error| storage_error(&error))
}

pub fn storage_error(error: &JsValue) -> StorageError {
    let exception = error.dyn_ref::<DomException>();
    match exception.map(DomException::name).as_deref() {
        Some("NotFoundError") => StorageError::Gone,
        Some("NotAllowedError" | "SecurityError") => StorageError::Denied,
        Some("QuotaExceededError") => StorageError::Full,
        _ => StorageError::Failed(message(error)),
    }
}

pub fn was_cancelled(error: &JsValue) -> bool {
    error.dyn_ref::<DomException>().is_some_and(|error| error.name() == "AbortError")
}

pub fn message(error: &JsValue) -> String {
    field(error, "message").as_string().filter(|text| !text.is_empty()).unwrap_or_else(|| "The browser gave no reason.".into())
}

pub fn once(start: impl FnOnce(&Function, &Function)) -> Promise {
    let mut start = Some(start);
    Promise::new(&mut |resolve, reject| {
        if let Some(start) = start.take() {
            start(&resolve, &reject);
        }
    })
}

pub struct Turn {
    release: Option<Function>,
}

impl Turn {
    pub async fn take(name: &str) -> Self {
        let navigator = window().navigator();
        if !has(&navigator, "locks") {
            return Self { release: None };
        }
        let locks: Locks = field(&navigator, "locks").unchecked_into();
        let mut release = None;
        let held = once(|resolve, _| release = Some(resolve.clone()));
        let mut asked = None;
        let granted = once(|resolve, _| {
            let resolve = resolve.clone();
            let callback = Closure::once_into_js(move |_lock: JsValue| {
                resolve.call0(&JsValue::NULL).ok();
                held
            });
            asked = locks.request(name, &callback).ok();
        });
        let Some(asked) = asked else { return Self { release: None } };
        let first = Promise::race(&Array::of2(&granted, &asked));
        let release = if JsFuture::from(first).await.is_ok() { release } else { None };
        Self { release }
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        if let Some(release) = &self.release {
            release.call0(&JsValue::NULL).ok();
        }
    }
}
