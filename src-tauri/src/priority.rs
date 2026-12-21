//! Scheduling priority. A recording has to stop on time even when a game (many
//! run at High priority) or background work keeps every CPU thread busy.

use windows_sys::Win32::System::Threading::*;

/// Raises the current thread until dropped, then restores its old priority.
/// Only for threads that sleep nearly all the time: the level (15) is above a
/// High-priority game, whatever the priority class of this process.
pub struct Boost(i32);

impl Boost {
    pub fn new() -> Self {
        Boost::at(THREAD_PRIORITY_TIME_CRITICAL)
    }
}

impl Drop for Boost {
    fn drop(&mut self) {
        // GetThreadPriority reports a failure as i32::MAX.
        let old = if self.0 == i32::MAX {
            THREAD_PRIORITY_NORMAL
        } else {
            self.0
        };
        unsafe { SetThreadPriority(GetCurrentThread(), old) };
    }
}

impl Boost {
    /// Run `f` at the priority the thread had before the boost.
    pub fn without<T>(&self, f: impl FnOnce() -> T) -> T {
        let _back = Boost::at(self.0);
        f()
    }

    fn at(level: i32) -> Self {
        let level = if level == i32::MAX {
            THREAD_PRIORITY_NORMAL
        } else {
            level
        };
        unsafe {
            let t = GetCurrentThread();
            let old = GetThreadPriority(t);
            SetThreadPriority(t, level);
            Boost(old)
        }
    }
}

/// Undo a low priority inherited from the launcher (Task Scheduler starts
/// programs below normal). Called at startup, before the WebView is created,
/// because child processes inherit it.
pub fn at_least_normal() {
    unsafe {
        let p = GetCurrentProcess();
        if matches!(
            GetPriorityClass(p),
            IDLE_PRIORITY_CLASS | BELOW_NORMAL_PRIORITY_CLASS
        ) {
            SetPriorityClass(p, NORMAL_PRIORITY_CLASS);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn current() -> i32 {
        unsafe { GetThreadPriority(GetCurrentThread()) }
    }

    #[test]
    fn boost_is_undone_also_when_nested() {
        let before = current();
        {
            let _a = Boost::new();
            {
                let _b = Boost::new();
            }
            assert_eq!(current(), THREAD_PRIORITY_TIME_CRITICAL);
        }
        assert_eq!(current(), before);
        let b = Boost::new();
        assert_eq!(b.without(current), before);
        assert_eq!(current(), THREAD_PRIORITY_TIME_CRITICAL);
    }
}
