#![cfg(windows)]

use std::{fs::File, os::windows::io::AsRawHandle, process::Command};
use windows_sys::Win32::{
    Foundation::WAIT_OBJECT_0,
    System::{Console::*, Threading::WaitForSingleObject},
};

#[test]
fn given_a_chinese_console_when_pasting_then_setup_masks_input_and_allows_retry_and_cancel() {
    // This integration test runs in its own process. Never send events to the caller's console.
    unsafe {
        FreeConsole();
        assert_ne!(AllocConsole(), 0);
        assert_ne!(SetConsoleOutputCP(936), 0);
    }
    let console = |name| File::options().read(true).write(true).open(name).unwrap();
    let input = console("CONIN$");
    let screen = console("CONOUT$");
    let events: Vec<_> = "dummy-paste\r\r"
        .encode_utf16()
        .map(|unit| INPUT_RECORD {
            EventType: KEY_EVENT as u16,
            Event: INPUT_RECORD_0 {
                KeyEvent: KEY_EVENT_RECORD {
                    bKeyDown: 1,
                    wRepeatCount: 1,
                    uChar: KEY_EVENT_RECORD_0 { UnicodeChar: unit },
                    ..Default::default()
                },
            },
        })
        .collect();
    let count = events.len() as u32;
    let mut written = 0;
    // SAFETY: the input handle and all count records stay live for the call.
    unsafe {
        assert_ne!(
            WriteConsoleInputW(input.as_raw_handle(), events.as_ptr(), count, &mut written),
            0
        );
    }
    assert_eq!(written, count);

    let home = tempfile::tempdir().unwrap();
    let mut setup = Command::new(env!("CARGO_BIN_EXE_modelport"))
        .args(["setup", "--local", "1"])
        .env("CODEX_HOME", home.path())
        .stdin(input)
        .stdout(screen.try_clone().unwrap())
        .stderr(screen.try_clone().unwrap())
        .spawn()
        .unwrap();
    // SAFETY: the process handle belongs to setup until it is dropped.
    if unsafe { WaitForSingleObject(setup.as_raw_handle(), 15000) } != WAIT_OBJECT_0 {
        let _ = setup.kill();
        let _ = setup.wait();
        panic!("setup did not finish");
    }
    assert!(!setup.wait().unwrap().success());

    let mut cells = [0u16; 2048];
    let mut read = 0;
    // SAFETY: the screen handle is open and the buffer holds exactly the requested units.
    unsafe {
        assert_eq!(GetConsoleOutputCP(), 936);
        assert_ne!(
            ReadConsoleOutputCharacterW(
                screen.as_raw_handle(),
                cells.as_mut_ptr(),
                cells.len() as u32,
                COORD::default(),
                &mut read,
            ),
            0
        );
    }
    let text = String::from_utf16_lossy(&cells[..read as usize]);
    assert!(text.contains("看到星号"));
    assert!(text.contains("***********"));
    assert!(!text.contains("dummy-paste"));
    assert_eq!(text.matches("ModelPort API Key").count(), 2);
    assert!(text.contains("[cancelled]"));
}
