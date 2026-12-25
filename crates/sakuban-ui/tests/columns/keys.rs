use std::collections::BTreeSet;

use sakuban_ui::columns::card_key;

#[test]
fn a_card_key_never_reads_as_a_path_and_no_two_sections_share_one() {
    let references = ["01-a#x", "sub/01-a#x", "sub%2F01-a#x", "sub%01-a#x", "a/b/c#x", "a/b%2Fc#x"];
    let keys: BTreeSet<String> = references.iter().map(|reference| card_key(reference)).collect();
    assert_eq!(keys.len(), references.len());
    assert!(keys.iter().all(|key| key.starts_with("card:") && !key.contains('/')), "{keys:?}");
}
