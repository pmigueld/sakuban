use std::fs;

use xtask::bundle::Plan;
use xtask::host::Repository;
use xtask::macos::lay_out;

use crate::support::{Said, Scratch};

const DEVELOPER: [(&str, &str); 4] = [
    ("APPLE_SIGN_IDENTITY", "Developer ID Application: Someone"),
    ("APPLE_NOTARY_KEY", "key.p8"),
    ("APPLE_NOTARY_KEY_ID", "ID"),
    ("APPLE_NOTARY_ISSUER", "ISSUER"),
];
const SECRETS: [(&str, &str); 6] = [
    ("APPLE_CERTIFICATE", "Q0VSVElGSUNBVEU="),
    ("APPLE_CERTIFICATE_PASSWORD", "open sesame"),
    ("APPLE_SIGN_IDENTITY", "Developer ID Application: Someone"),
    ("APPLE_NOTARY_KEY", "PRIVATE KEY"),
    ("APPLE_NOTARY_KEY_ID", "ID"),
    ("APPLE_NOTARY_ISSUER", "ISSUER"),
];

fn mac() -> Scratch {
    let mac = Scratch::new();
    mac.write("Sakuban.app/Contents/MacOS/sakuban", "program");
    mac.program("codesign", r#"case "$*" in *--test-requirement*) [ -z "${FOREIGN:-}" ] ;; esac"#);
    mac.program(
        "ditto",
        r#"case $1 in
  -c) echo packed > "${@: -1}" ;;
  -x) mkdir -p "${@: -1}"; cp -R "$SCRATCH/Sakuban.app" "${@: -1}/" ;;
  *) cp -R "$1" "$2" ;;
esac"#,
    );
    mac.program("hdiutil", r#"if [ "$1" = create ]; then printf '%s' "${IMAGE-image}" > "${@: -1}"; fi"#);
    mac.program("xcrun", r#"if [ "$1" = notarytool ]; then echo "{\"id\":\"1\",\"status\":\"${APPLE_SAYS:-Accepted}\"}"; fi"#);
    mac
}

fn sign(mac: &Scratch, settings: &[(&str, &str)]) -> Said {
    let script = Repository::find().unwrap().packaging("macos/sign.sh");
    mac.run(&script, &["Sakuban.app", "Sakuban-1-macos-aarch64", "zip", "dmg"], settings)
}

#[test]
fn without_a_certificate_the_names_say_that_the_files_are_unsigned() {
    let mac = mac();
    let old = ["Sakuban-1-macos-aarch64.zip", "Sakuban-1-macos-aarch64.dmg"].map(|name| mac.write(name, "an older one"));
    let said = sign(&mac, &[("APPLE_SIGN_IDENTITY", "")]);
    assert!(said.well, "{}", said.err);
    assert_eq!(said.out, "Sakuban-1-macos-aarch64-unsigned.zip\nSakuban-1-macos-aarch64-unsigned.dmg\n");
    assert!(said.out.lines().all(|name| mac.has(name)) && old.iter().all(|path| !path.exists()));
    let calls = mac.read("calls");
    assert!(calls.contains("codesign --force --sign - Sakuban.app") && !calls.contains("xcrun"), "{calls}");
}

#[test]
fn with_a_certificate_apple_checks_the_app_and_the_image_and_both_are_verified() {
    let mac = mac();
    let said = sign(&mac, &DEVELOPER);
    assert!(said.well, "{}", said.err);
    assert_eq!(said.out, "Sakuban-1-macos-aarch64.zip\nSakuban-1-macos-aarch64.dmg\n");
    let calls = mac.read("calls");
    let told = |call: &str| calls.lines().filter(|line| line.starts_with(call)).count();
    assert_eq!((told("xcrun notarytool submit"), told("xcrun stapler staple"), told("xcrun stapler validate")), (2, 2, 3), "{calls}");
    assert_eq!(calls.matches("--test-requirement =anchor apple generic").count(), 3, "{calls}");
    let place = |call: &str| calls.lines().position(|line| line.starts_with(call)).unwrap();
    assert!(place("xcrun stapler staple Sakuban.app") < place("ditto -c -k --keepParent --sequesterRsrc Sakuban.app Sakuban-1-macos-aarch64.zip"));
}

#[test]
fn half_of_the_settings_or_a_refusal_makes_nothing() {
    for (missing, _) in DEVELOPER {
        let mac = mac();
        let settings = DEVELOPER.into_iter().filter(|(name, _)| *name != missing).collect::<Vec<_>>();
        let said = sign(&mac, &settings);
        assert!(!said.well && said.err.contains(&format!("missing: {missing}\n")), "{missing}: {}", said.err);
        assert_eq!((said.out.as_str(), mac.read("calls").as_str()), ("", ""));
    }
    for trouble in [("APPLE_SAYS", "Invalid"), ("FOREIGN", "yes"), ("IMAGE", "")] {
        let mac = mac();
        let said = sign(&mac, &[&DEVELOPER[..], &[trouble]].concat());
        assert!(!said.well && !said.out.contains("dmg"), "{trouble:?}: {} {}", said.out, said.err);
    }
}

fn with_certificate(mac: &Scratch, settings: &[(&str, &str)]) -> Said {
    mac.program("security", "");
    let look = mac.write(
        "look.sh",
        r#"echo "identity=${APPLE_SIGN_IDENTITY:-} certificate=${APPLE_CERTIFICATE:-}${APPLE_CERTIFICATE_PASSWORD:-}"
[ -z "${APPLE_NOTARY_KEY:-}" ] || { cat "$APPLE_NOTARY_KEY"; echo; echo "$APPLE_NOTARY_KEY" > "$SCRATCH/where"; }
exit "${ENDS:-0}""#,
    );
    let script = Repository::find().unwrap().packaging("macos/with-certificate.sh");
    mac.run(&script, &["/bin/bash", look.to_str().unwrap()], settings)
}

#[test]
fn the_certificate_is_there_only_while_the_app_is_signed() {
    for ends in ["0", "3"] {
        let mac = Scratch::new();
        let said = with_certificate(&mac, &[&SECRETS[..], &[("ENDS", ends)]].concat());
        assert_eq!(said.well, ends == "0", "{}", said.err);
        assert_eq!(said.out, "identity=Developer ID Application: Someone certificate=\nPRIVATE KEY\n");
        let calls = mac.read("calls");
        assert!(calls.contains("security import") && calls.lines().last().unwrap().starts_with("security delete-keychain"), "{calls}");
        assert!(!fs::exists(mac.read("where").trim()).unwrap());
    }
}

#[test]
fn no_secrets_mean_an_unsigned_app_and_some_mean_a_mistake() {
    let mac = Scratch::new();
    let said = with_certificate(&mac, &SECRETS.map(|(name, _)| (name, "")));
    assert_eq!((said.well, said.out.as_str(), mac.read("calls").as_str()), (true, "identity= certificate=\n", ""), "{}", said.err);
    for (missing, _) in SECRETS {
        let mac = Scratch::new();
        let settings = SECRETS.map(|(name, value)| (name, if name == missing { "" } else { value }));
        let said = with_certificate(&mac, &settings);
        assert!(!said.well && said.err.contains(&format!("missing: {missing}\n")) && !said.err.contains("sesame"), "{missing}: {}", said.err);
        assert_eq!((said.out.as_str(), mac.read("calls").as_str()), ("", ""));
    }
}

#[test]
fn the_app_carries_the_licences_of_the_work_of_others() {
    let mac = Scratch::new();
    let repository = Repository::find().unwrap();
    let binary = mac.write("sakuban", "program");
    let plan =
        Plan { repository: &repository, version: "1.2.3".into(), arch: "aarch64".into(), binary, stage: mac.folder.join("stage"), notices: "Theirs.".into() };
    let app = mac.folder.join("Sakuban.app");
    lay_out(&plan, &app).unwrap();
    assert_eq!(mac.read("Sakuban.app/Contents/Resources/Third-party licences.txt"), "Theirs.");
    assert_eq!(mac.read("Sakuban.app/Contents/MacOS/sakuban"), "program");
    assert!(mac.has("Sakuban.app/Contents/Resources/sakuban.icns") && mac.read("Sakuban.app/Contents/Info.plist").contains("<string>1.2.3</string>"));
}
