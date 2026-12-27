use std::fs;

use xtask::host::Repository;

fn workflow(name: &str) -> String {
    fs::read_to_string(Repository::find().unwrap().root.join(".github/workflows").join(name)).unwrap()
}

fn jobs(text: &str) -> Vec<(String, String)> {
    let mut jobs: Vec<(String, String)> = Vec::new();
    for line in text.split("\njobs:\n").nth(1).unwrap().lines() {
        match line.strip_prefix("  ").filter(|rest| !rest.starts_with(' ')).and_then(|rest| rest.strip_suffix(':')) {
            Some(job) => jobs.push((job.into(), String::new())),
            None => jobs.last_mut().unwrap().1.extend([line, "\n"]),
        }
    }
    jobs
}

#[test]
fn every_action_is_pinned_to_a_commit_and_its_step_names_the_version() {
    for name in ["ci.yml", "release.yml"] {
        let text = workflow(name);
        let steps = text.split("\n      - ").skip(1).filter(|step| step.contains("uses: ")).collect::<Vec<_>>();
        assert!(steps.len() > 3);
        for step in steps {
            let used = step.lines().find_map(|line| line.trim().strip_prefix("uses: ")).unwrap();
            let (action, commit) = used.split_once('@').unwrap();
            assert!(commit.len() == 40 && commit.bytes().all(|byte| byte.is_ascii_hexdigit()), "{name}: {used}");
            assert!(step.starts_with(&format!("name: {action} v")), "{name}: {step}");
        }
    }
}

#[test]
fn only_the_job_that_signs_sees_the_certificate_and_it_builds_nothing() {
    let jobs = jobs(&workflow("release.yml"));
    let signing = jobs.iter().filter(|(_, text)| text.contains("secrets.")).map(|(job, _)| job.as_str()).collect::<Vec<_>>();
    assert_eq!(signing, ["macos-sign"]);
    let writing = jobs.iter().filter(|(_, text)| text.contains("contents: write")).map(|(job, _)| job.as_str()).collect::<Vec<_>>();
    assert_eq!(writing, ["draft"]);
    for (job, text) in jobs.iter().filter(|(job, _)| ["macos-sign", "draft"].contains(&job.as_str())) {
        assert!(!["cargo", "rustup", "npm"].iter().any(|tool| text.contains(tool)), "{job}");
    }
}

#[test]
fn the_packaging_image_runs_nothing_it_has_not_checked() {
    let image = fs::read_to_string(Repository::find().unwrap().packaging("linux/Dockerfile")).unwrap();
    assert!(image.lines().next().unwrap().contains("@sha256:"));
    assert!(!image.contains("| sh ") && image.matches("sha256sum --check --strict").count() == image.matches("RUN set -eu;").count());
    let toolchain = fs::read_to_string(Repository::find().unwrap().root.join("rust-toolchain.toml")).unwrap();
    let rust = image.lines().find_map(|line| line.strip_prefix("ARG RUST=")).unwrap();
    assert!(toolchain.contains(&format!("channel = \"{rust}\"")));
}
