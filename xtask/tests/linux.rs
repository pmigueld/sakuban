use xtask::linux::{date, newest_glibc};

#[test]
fn the_newest_glibc_a_program_names_is_the_one_it_needs() {
    assert_eq!(newest_glibc(b"\0GLIBC_2.17\0x\0GLIBC_2.34\0GLIBC_2.4\0GLIBC_2.9"), Some((2, 34)));
    assert_eq!(newest_glibc(b"nothing"), None);
}

#[test]
fn a_date_is_written_as_the_software_centres_read_it() {
    for (seconds, expected) in [(0, "1970-01-01"), (951_782_400, "2000-02-29"), (1_798_243_200, "2026-12-26"), (1_798_761_599, "2026-12-31")] {
        assert_eq!(date(seconds), expected);
    }
}
