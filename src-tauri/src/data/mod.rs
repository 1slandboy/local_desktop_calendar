//! The data layer (BUILD_V1.md 4.14): SQLite storage, migrations, backups, repeat expansion, validation and the
//! data commands. The core owns all data; the page only calls the typed commands in `commands.rs`.
//!
//! Threading: the database is opened on its own thread at start (the window never waits for it), and every command
//! runs its database work on a blocking worker thread. The connection sits behind a mutex that is only held for the
//! duration of one operation, on that worker thread; nothing here waits for the main thread or calls window methods.

pub mod attach;
pub mod db;
pub mod error;
pub mod migrate;
pub mod model;
pub mod note;
pub mod open;
pub mod repeat;
pub mod store;
pub mod time;
pub mod validate;

#[cfg(target_os = "windows")]
pub mod commands;
#[cfg(target_os = "windows")]
pub mod file_dialog;
/// The real launch of an attachment; test builds launch nothing.
#[cfg(all(target_os = "windows", not(feature = "test-hooks")))]
pub mod launch;

#[cfg(test)]
mod test_util;

use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use rusqlite::Connection;

use error::{DataError, Result};
use model::DataStatus;
use store::Opened;

/// How long a command waits for the database to finish opening before it reports "unavailable".
const OPEN_WAIT: Duration = Duration::from_secs(20);

enum Slot {
    Opening,
    Ready { conn: Connection },
    Newer,
    Failed,
}

struct Shared {
    slot: Mutex<Slot>,
    opened: Condvar,
    /// A copy of the outcome under its own lock, so that asking for it never waits behind a database operation.
    status: Mutex<DataStatus>,
}

/// The managed state: the one connection and the outcome of opening it. Cheap to clone.
#[derive(Clone)]
pub struct Data {
    shared: Arc<Shared>,
}

impl Default for Data {
    fn default() -> Self {
        Self::opening()
    }
}

impl Data {
    /// Not opened yet (`finish` is called by the opening thread).
    pub fn opening() -> Self {
        Self {
            shared: Arc::new(Shared {
                slot: Mutex::new(Slot::Opening),
                opened: Condvar::new(),
                status: Mutex::new(DataStatus::Opening),
            }),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Slot> {
        self.shared
            .slot
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    pub fn finish(&self, opened: Opened) {
        let (slot, status) = match opened {
            Opened::Ready { conn, recovery } => {
                (Slot::Ready { conn }, DataStatus::Ready { recovery })
            }
            Opened::Newer { found, supported } => {
                (Slot::Newer, DataStatus::NewerVersion { found, supported })
            }
            Opened::Failed => (Slot::Failed, DataStatus::Failed),
        };
        *self.lock() = slot;
        *self
            .shared
            .status
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = status;
        self.shared.opened.notify_all();
    }

    /// Never waits for a database operation.
    pub fn status(&self) -> DataStatus {
        self.shared
            .status
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// Runs `f` with the connection. Blocking: call it from a worker thread only. Waits (without holding the lock)
    /// while the database is still opening.
    pub fn with<R>(&self, f: impl FnOnce(&mut Connection) -> Result<R>) -> Result<R> {
        let guard = self.lock();
        let (mut guard, _) = self
            .shared
            .opened
            .wait_timeout_while(guard, OPEN_WAIT, |slot| matches!(slot, Slot::Opening))
            .unwrap_or_else(PoisonError::into_inner);
        match &mut *guard {
            Slot::Ready { conn, .. } => f(conn),
            Slot::Opening => Err(DataError::unavailable("The calendar is still opening.")),
            Slot::Newer => Err(DataError::unavailable(
                "The calendar was saved by a newer version of the app.",
            )),
            Slot::Failed => Err(DataError::unavailable("The calendar could not be opened.")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commands_wait_for_the_open_and_report_each_outcome() {
        let data = Data::opening();
        assert_eq!(data.status(), DataStatus::Opening);
        let waiting = {
            let data = data.clone();
            std::thread::spawn(move || data.with(|conn| Ok(migrate::user_version(conn)?)))
        };
        std::thread::sleep(Duration::from_millis(50));
        data.finish(Opened::Ready {
            conn: Connection::open_in_memory().unwrap(),
            recovery: None,
        });
        assert_eq!(waiting.join().unwrap(), Ok(0));
        assert_eq!(data.status(), DataStatus::Ready { recovery: None });

        let newer = Data::opening();
        newer.finish(Opened::Newer {
            found: 9,
            supported: 1,
        });
        let e = newer.with(|_| Ok(())).unwrap_err();
        assert_eq!(e.kind, error::ErrorKind::Unavailable);
        assert_eq!(
            serde_json::to_value(newer.status()).unwrap(),
            serde_json::json!({ "state": "newerVersion", "found": 9, "supported": 1 })
        );
        let failed = Data::opening();
        failed.finish(Opened::Failed);
        assert_eq!(
            failed.with(|_| Ok(())).unwrap_err().kind,
            error::ErrorKind::Unavailable
        );
    }
}
