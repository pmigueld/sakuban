use std::process::Command;
use std::sync::mpsc;
use std::time::Duration;

use sakuban_app::signals::on_stop;

fn send(signal: &str, pid: u32) -> bool {
    Command::new("kill").args([signal, &pid.to_string()]).status().is_ok_and(|status| status.success())
}

#[test]
fn a_signal_to_stop_is_answered_and_a_child_can_still_be_stopped() {
    let (tell, told) = mpsc::channel();
    on_stop(move || tell.send(()).unwrap()).unwrap();
    let mut child = Command::new("sleep").arg("30").spawn().unwrap();
    assert!(send("-TERM", child.id()));
    assert!(!child.wait().unwrap().success());
    assert!(told.recv_timeout(Duration::from_millis(50)).is_err());

    assert!(send("-TERM", std::process::id()));
    told.recv_timeout(Duration::from_secs(5)).unwrap();
}
