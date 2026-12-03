#![cfg(any(windows, target_os = "macos"))]

use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
};

fn prepare(directory: &Path, contents: &[u8]) -> io::Result<PathBuf> {
    let staging = directory.join("pending.json");
    let mut file = File::create_new(&staging)?;
    file.write_all(contents)?;
    file.sync_all()?;
    drop(file);
    Ok(staging)
}

#[test]
fn create_replace_preserve_and_retry() -> io::Result<()> {
    let directory = if let Some(app_data) = std::env::var_os("MED_SCAFFOLD_APP_DATA") {
        fs::create_dir_all(&app_data)?;
        tempfile::tempdir_in(app_data)?
    } else {
        tempfile::tempdir()?
    };
    let target = directory.path().join("notes.json");
    let a = br#"["A"]"#;
    let b = br#"["B"]"#;
    let c = br#"["C"]"#;

    fs::rename(prepare(directory.path(), a)?, &target)?;
    assert_eq!(fs::read(&target)?, a);
    fs::rename(prepare(directory.path(), b)?, &target)?;
    assert_eq!(fs::read(&target)?, b);

    let pending = prepare(directory.path(), c)?;
    #[cfg(windows)]
    let protected = target.as_path();
    #[cfg(target_os = "macos")]
    let protected = directory.path();
    let original = fs::metadata(protected)?.permissions();
    let mut restricted = original.clone();
    #[cfg(windows)]
    restricted.set_readonly(true);
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::PermissionsExt;
        restricted.set_mode(original.mode() & !0o222);
    }
    fs::set_permissions(protected, restricted)?;
    let denied = fs::rename(&pending, &target);
    fs::set_permissions(protected, original)?;

    let error = denied.expect_err("the platform should refuse this replacement");
    eprintln!("Replacement refused as expected: {error}");
    assert_eq!(fs::read(&target)?, b);
    fs::rename(pending, &target)?;
    assert_eq!(fs::read(target)?, c);
    Ok(())
}
