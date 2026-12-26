use sakuban_ui::margin::{Launch, LaunchEvent, Work, WorkEvent};

#[test]
fn a_launch_is_idle_or_starting_and_always_ends() {
    assert_eq!(Launch::Idle.on(LaunchEvent::Start), Launch::Starting);
    assert_eq!(Launch::Starting.on(LaunchEvent::Start), Launch::Starting);
    assert_eq!(Launch::Starting.on(LaunchEvent::Finished), Launch::Idle);
    assert_eq!(Launch::Idle.on(LaunchEvent::Finished), Launch::Idle);
}

#[test]
fn work_on_a_run_is_one_thing_at_a_time() {
    use Work::*;
    use WorkEvent::*;
    let phases = [Idle, BringingOut, BringOutFailed, Applying];
    for from in phases {
        assert_eq!(from.on(Reset), Idle);
        for event in [BringOut, Apply, Answered(true), Answered(false)] {
            let to = from.on(event);
            if to == BringOutFailed && from != BringOutFailed {
                assert_eq!((from, event), (BringingOut, Answered(false)));
            }
            if matches!(from, BringingOut | Applying) && matches!(event, BringOut | Apply) {
                assert_eq!(to, from);
            }
        }
    }
    assert_eq!(BringOutFailed.on(BringOut), BringingOut);
    assert_eq!(Applying.on(Answered(false)), Idle);
}
