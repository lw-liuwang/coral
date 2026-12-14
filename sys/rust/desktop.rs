#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
mod desktop_profile;
#[cfg(windows)]
mod desktop_windows;

#[cfg(windows)]
fn main() {
    let options = desktop_profile::Options::parse(std::env::args().skip(1));
    let silent = options
        .as_ref()
        .is_ok_and(|options| options.configure || options.quit);
    if let Err(error) = options.and_then(run) {
        eprintln!("Coral: {error}");
        if !silent {
            desktop_windows::show_error(&error);
        }
        std::process::exit(1);
    }
}

#[cfg(windows)]
fn run(options: desktop_profile::Options) -> Result<(), String> {
    use coral::config::{Config, absolute};
    use desktop_profile::{configure, read_profile};
    use std::path::PathBuf;

    if options.version {
        println!("coral-desktop {} (Rust)", coral::VERSION);
        return Ok(());
    }
    let directory = match options.profile_dir {
        Some(directory) => directory,
        None => PathBuf::from(
            std::env::var_os("LOCALAPPDATA")
                .ok_or("Cannot find the current user's application data folder.")?,
        )
        .join("Coral"),
    };
    let directory = absolute(&directory).map_err(|error| error.to_string())?;
    if options.quit {
        let path = match options.config {
            Some(path) => path,
            None => match read_profile(&directory)? {
                Some(profile) => profile.config,
                None => return Ok(()),
            },
        };
        return desktop_windows::quit(&path);
    }
    let profile = configure(
        &directory,
        options.config.as_deref(),
        options.data_dir.as_deref(),
        desktop_windows::default_data_dir,
    )?;
    if options.configure {
        return Ok(());
    }
    let config = Config::load(Some(profile.config.clone())).map_err(|error| error.to_string())?;
    desktop_windows::run(config, &profile.config, &directory, !options.no_open)
}

#[cfg(not(windows))]
fn main() {
    eprintln!("The Coral desktop launcher requires Windows.");
    std::process::exit(1);
}
