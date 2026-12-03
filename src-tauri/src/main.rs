#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod desktop;
mod notes;

fn main() -> tauri::Result<()> {
    desktop::run()
}
