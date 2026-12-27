#[cfg(unix)]
mod unix {
    #![allow(unsafe_code)]

    use std::io::Read;
    use std::os::fd::IntoRawFd;
    use std::os::unix::net::UnixStream;
    use std::sync::atomic::{AtomicI32, Ordering};
    use std::{io, mem, ptr, thread};

    static BELL: AtomicI32 = AtomicI32::new(-1);

    extern "C" fn ring(_: libc::c_int) {
        unsafe { libc::write(BELL.load(Ordering::Relaxed), [1_u8].as_ptr().cast(), 1) };
    }

    pub fn on_stop(then: impl FnOnce() + Send + 'static) -> io::Result<()> {
        let (mut ear, bell) = UnixStream::pair()?;
        BELL.store(bell.into_raw_fd(), Ordering::Relaxed);
        thread::Builder::new().name("signals".into()).spawn(move || {
            if ear.read_exact(&mut [0]).is_ok() {
                then();
            }
        })?;
        for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
            answer(signal);
        }
        Ok(())
    }

    fn answer(signal: libc::c_int) {
        let handler = ring as extern "C" fn(libc::c_int);
        unsafe {
            let mut before = mem::zeroed::<libc::sigaction>();
            if libc::sigaction(signal, ptr::null(), &raw mut before) != 0 || before.sa_sigaction == libc::SIG_IGN {
                return;
            }
            let mut action = mem::zeroed::<libc::sigaction>();
            action.sa_sigaction = handler as usize;
            action.sa_flags = libc::SA_RESTART | libc::SA_RESETHAND;
            libc::sigemptyset(&raw mut action.sa_mask);
            libc::sigaction(signal, &raw const action, ptr::null_mut());
        }
    }
}

#[cfg(unix)]
pub use unix::on_stop;

#[cfg(not(unix))]
pub fn on_stop(_then: impl FnOnce() + Send + 'static) -> std::io::Result<()> {
    Ok(())
}
