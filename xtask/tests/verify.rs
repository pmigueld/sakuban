use xtask::verify::{models, states, went_well};

#[test]
fn a_model_is_checked_with_every_configuration_named_after_it() {
    let names = ["A.cfg", "A.tla", "AShared.cfg", "B.tla", "notes.md"].map(String::from);
    let expected = vec![("A".to_owned(), vec!["A.cfg".to_owned(), "AShared.cfg".to_owned()]), ("B".to_owned(), Vec::new())];
    assert_eq!(models(&names), expected);
}

#[test]
fn the_last_count_of_states_is_told() {
    assert_eq!(states("9 states generated, 3 distinct states found\n12 states generated, 1,204 distinct states found, 0 left"), "1,204");
    assert_eq!(states(""), "?");
}

#[test]
fn an_error_in_the_output_is_a_failure_even_when_the_checker_ends_well() {
    assert!(went_well(true, "fine\n"));
    assert!(!went_well(true, "x\nError: Invariant broken\n"));
    assert!(!went_well(false, ""));
}
